import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { connect, isIP, type AddressInfo, type Socket } from "node:net";
import { BlockedAddressError, isInternalHostname, resolvePublicAddress, type Resolver } from "@/lib/net/ssrf";

// Local forward proxy for the audit scripts (Python). The scripts get
// HTTP_PROXY/HTTPS_PROXY pointing here, so every request they make, including
// each redirect hop, is checked against the same private-address rules as the app.

export interface EgressProxyOptions {
  resolve?: Resolver;
  /** Test hook only. */
  isBlocked?: (ip: string) => boolean;
  /** Test hook only: map the requested port to the port actually dialled. */
  dialPort?: (port: number) => number;
  onBlocked?: (target: string, reason: string) => void;
}

const ALLOWED_PORTS = new Set([80, 443]);

function parseTarget(hostPort: string): { host: string; port: number } | null {
  const m = hostPort.match(/^\[?([^\]]+?)\]?:(\d+)$/);
  if (!m) return null;
  return { host: m[1].toLowerCase(), port: Number(m[2]) };
}

export function startEgressProxy(opts: EgressProxyOptions = {}): Promise<{ url: string; close: () => Promise<void>; server: Server }> {
  const check = async (host: string, port: number) => {
    if (!ALLOWED_PORTS.has(port)) throw new BlockedAddressError("port", "port not allowed");
    if (!isIP(host) && isInternalHostname(host)) throw new BlockedAddressError("hostname", "internal hostname");
    return resolvePublicAddress(host, { resolve: opts.resolve, isBlocked: opts.isBlocked });
  };
  const dial = (port: number) => (opts.dialPort ? opts.dialPort(port) : port);
  const refuse = (target: string, e: unknown) => {
    const reason = e instanceof BlockedAddressError ? e.code : "error";
    opts.onBlocked?.(target, reason);
    return reason;
  };

  const server = createServer(async (req: IncomingMessage, res) => {
    // Plain-HTTP proxying: the request line carries an absolute URL.
    let url: URL;
    try {
      url = new URL(req.url ?? "");
      if (url.protocol !== "http:") throw new Error("scheme");
    } catch {
      res.writeHead(400).end("absolute http URL required");
      return;
    }
    const port = Number(url.port || 80);
    let ip: string;
    try {
      ip = await check(url.hostname.replace(/^\[|\]$/g, ""), port);
    } catch (e) {
      res.writeHead(403, { "x-audit-proxy": refuse(url.host, e) }).end("blocked by audit proxy");
      return;
    }
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: url.host };
    delete headers["proxy-connection"];
    const upstream = httpRequest(
      { host: ip, port: dial(port), method: req.method, path: url.pathname + url.search, headers },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.setTimeout(15_000, () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });

  // HTTPS: CONNECT host:443, then a raw tunnel to the checked IP (TLS stays end to end).
  server.on("connect", async (req: IncomingMessage, client: Socket, head: Buffer) => {
    const t = parseTarget(req.url ?? "");
    if (!t) { client.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
    let ip: string;
    try {
      ip = await check(t.host, t.port);
    } catch (e) {
      refuse(`${t.host}:${t.port}`, e);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(dial(t.port), ip, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.setTimeout(30_000, () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        server,
        close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
      });
    });
  });
}

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isBlockedAddress } from "@/lib/net/ssrf";
import { startEgressProxy } from "@/worker/egress-proxy";

// T-02 (worker side): the audit scripts' traffic goes through this proxy, so it must
// refuse private targets for both plain HTTP and HTTPS (CONNECT) requests.

const run = promisify(execFile);

let web: Server;
let echo: TcpServer;
let webPort = 0;
let echoPort = 0;
let proxy: Awaited<ReturnType<typeof startEgressProxy>>;
const blocked: string[] = [];

beforeAll(async () => {
  web = createServer((req, res) => {
    if (req.url === "/hop") { res.writeHead(302, { location: "http://evil.test/secret" }).end(); return; }
    res.writeHead(200, { "content-type": "text/plain" }).end(`ok ${req.headers.host} ${req.url}`);
  });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  webPort = (web.address() as AddressInfo).port;

  echo = createTcpServer((s) => s.pipe(s));
  await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
  echoPort = (echo.address() as AddressInfo).port;

  proxy = await startEgressProxy({
    // public.test stands in for a public site; the test servers live on 127.0.0.1,
    // so only that one address is let through, and only for this test.
    resolve: async (h) => (h === "public.test" ? ["127.0.0.1"] : h === "evil.test" ? ["10.0.0.9"] : h === "mixed.test" ? ["127.0.0.1", "192.168.1.4"] : ["203.0.113.5"]),
    isBlocked: (ip) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
    dialPort: (p) => (p === 80 ? webPort : echoPort),
    onBlocked: (t, reason) => blocked.push(`${t}:${reason}`),
  });
});

afterAll(async () => {
  await proxy.close();
  web.close();
  echo.close();
});

/** Sends a raw proxy request and returns the first response line, plus the socket. */
function rawRequest(payload: string): Promise<{ line: string; socket: import("node:net").Socket }> {
  const { port } = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), "127.0.0.1", () => socket.write(payload));
    socket.once("data", (d) => resolve({ line: d.toString().split("\r\n")[0], socket }));
    socket.once("error", reject);
  });
}

describe("plain HTTP through the proxy", () => {
  it("forwards a request for a public host to the checked address", async () => {
    const { line, socket } = await rawRequest("GET http://public.test/page?x=1 HTTP/1.1\r\nHost: public.test\r\nConnection: close\r\n\r\n");
    socket.destroy();
    expect(line).toContain("200");
  });

  it.each([
    ["http://evil.test/", "private_address"],
    ["http://mixed.test/", "private_address"],
    ["http://169.254.169.254/latest/meta-data/", "private_address"],
    ["http://localhost/", "hostname"],
    ["http://db.internal/", "hostname"],
    ["http://intranet/", "hostname"],
    ["http://public.test:8080/", "port"],
  ])("refuses %s", async (url, reason) => {
    const { line, socket } = await rawRequest(`GET ${url} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    socket.destroy();
    expect(line).toContain("403");
    expect(blocked.some((b) => b.endsWith(reason))).toBe(true);
  });

  it("refuses requests that are not absolute http URLs", async () => {
    const { line, socket } = await rawRequest("GET /relative HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    socket.destroy();
    expect(line).toContain("400");
  });
});

describe("HTTPS (CONNECT) through the proxy", () => {
  it("opens a tunnel to a public host on 443", async () => {
    const { line, socket } = await rawRequest("CONNECT public.test:443 HTTP/1.1\r\nHost: public.test:443\r\n\r\n");
    expect(line).toContain("200");
    const echoed = await new Promise<string>((r) => { socket.once("data", (d) => r(d.toString())); socket.write("ping"); });
    socket.destroy();
    expect(echoed).toBe("ping");
  });

  it.each([
    "evil.test:443", "10.0.0.1:443", "[::1]:443", "127.0.0.2:443", "localhost:443", "public.test:22", "public.test:8443",
  ])("refuses CONNECT %s", async (target) => {
    const { line, socket } = await rawRequest(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    socket.destroy();
    expect(line).toContain("403");
  });
});

describe("the Python audit scripts honour the proxy", () => {
  const py = `
import json, sys, urllib.request, urllib.error
out = {}
for name, url in [("public", "http://public.test/hello"), ("private", "http://evil.test/"), ("redirect", "http://public.test/hop")]:
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            out[name] = [r.status, r.read().decode()[:60]]
    except urllib.error.HTTPError as e:
        out[name] = [e.code, ""]
    except Exception as e:
        out[name] = ["error", str(e)[:60]]
print(json.dumps(out))
`;

  it("blocks private targets and private redirect hops from urllib", async () => {
    const env = { PATH: process.env.PATH ?? "", HTTP_PROXY: proxy.url, http_proxy: proxy.url, HTTPS_PROXY: proxy.url, https_proxy: proxy.url, NO_PROXY: "", no_proxy: "" } as unknown as NodeJS.ProcessEnv;
    const { stdout } = await run("python3", ["-I", "-c", py], { env, timeout: 20_000 });
    const out = JSON.parse(stdout);
    expect(out.public[0]).toBe(200);
    expect(out.public[1]).toContain("public.test /hello");
    expect(out.private[0]).toBe(403);
    expect(out.redirect[0]).toBe(403); // the hop to evil.test is refused, not followed
  });
});

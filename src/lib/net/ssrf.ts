import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { Agent, buildConnector, type Dispatcher } from "undici";

// SSRF protection: one guarded fetcher for everything that touches a
// customer-supplied address (site check, crawler, tools). See build plan, Security.

export class BlockedAddressError extends Error {
  constructor(public code: "invalid_url" | "scheme" | "port" | "credentials" | "hostname" | "private_address" | "dns_failed" | "too_many_redirects", message: string) {
    super(message);
  }
}

const blocked = new BlockList();
// IPv4: unspecified, private, CGNAT, loopback, link-local (cloud metadata), test nets,
// benchmarking, multicast, reserved and broadcast.
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, prefix, "ipv4");
// IPv6: unspecified, loopback, unique-local, link-local, site-local, multicast, documentation,
// NAT64 and 6to4 (both can wrap an internal IPv4 address), discard.
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
for (const [net, prefix] of [
  ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8], ["2001:db8::", 32],
  ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2002::", 16], ["100::", 64],
] as const) blocked.addSubnet(net, prefix, "ipv6");

/** True when the address must never be fetched. Handles IPv4-mapped IPv6 (::ffff:10.0.0.1). */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return true;
  if (family === 6) {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedAddress(mapped[1]);
    const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const n = (parseInt(mappedHex[1], 16) << 16) | parseInt(mappedHex[2], 16);
      return isBlockedAddress([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."));
    }
    if (/^::ffff:0:/.test(lower) || /^::(\d+\.){3}\d+$/.test(lower)) return true; // translated / IPv4-compatible
    return blocked.check(ip, "ipv6");
  }
  return blocked.check(ip, "ipv4");
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".intranet", ".lan", ".home.arpa", ".corp", ".private"];

/** True for names that only make sense inside a private network (localhost, single labels, .local, ...). */
export function isInternalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" || !host.includes(".") || BLOCKED_SUFFIXES.some((s) => host.endsWith(s));
}

/**
 * Parses what a customer typed into a site URL, adding https:// when missing.
 * Rejects anything that is not a public http(s) address on port 80 or 443.
 * WHATWG URL parsing already turns decimal, octal and hex IPv4 forms into dotted form.
 */
export function normalizeSiteUrl(input: string): URL {
  const raw = input.trim();
  if (!raw) throw new BlockedAddressError("invalid_url", "Enter your website address.");
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new BlockedAddressError("invalid_url", "That doesn't look like a website address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedAddressError("scheme", "Only web addresses starting with http:// or https:// can be audited.");
  }
  if (url.username || url.password) {
    throw new BlockedAddressError("credentials", "Remove the username or password from the address.");
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new BlockedAddressError("port", "Only standard web ports can be audited.");
  }
  let host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new BlockedAddressError("private_address", PRIVATE_MESSAGE);
  } else if (isInternalHostname(host)) {
    throw new BlockedAddressError("hostname", PRIVATE_MESSAGE);
  }
  url.hash = "";
  return url;
}

export const PRIVATE_MESSAGE = "This address isn't publicly reachable. Check it is a public website and try again.";

export type Resolver = (host: string) => Promise<string[]>;

const systemResolver: Resolver = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Resolves a hostname and refuses it if ANY of its addresses is private. Returns the address to connect to. */
export async function resolvePublicAddress(
  host: string,
  opts: { resolve?: Resolver; isBlocked?: (ip: string) => boolean } = {},
): Promise<string> {
  const check = opts.isBlocked ?? isBlockedAddress;
  const bare = host.startsWith("[") ? host.slice(1, -1) : host;
  if (isIP(bare)) {
    if (check(bare)) throw new BlockedAddressError("private_address", PRIVATE_MESSAGE);
    return bare;
  }
  let addrs: string[];
  try {
    addrs = await (opts.resolve ?? systemResolver)(bare);
  } catch {
    throw new BlockedAddressError("dns_failed", "We couldn't find that website. Check the address is spelled correctly.");
  }
  if (addrs.length === 0) throw new BlockedAddressError("dns_failed", "We couldn't find that website. Check the address is spelled correctly.");
  if (addrs.some(check)) throw new BlockedAddressError("private_address", PRIVATE_MESSAGE);
  return addrs[0];
}

export interface SafeFetchOptions {
  resolve?: Resolver;
  /** Test hook only; production uses isBlockedAddress. */
  isBlocked?: (ip: string) => boolean;
  maxRedirects?: number;
  timeoutMs?: number;
  maxBytes?: number;
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  /** Test hook only: connect to this port instead of 80/443 (the URL check still requires 80/443). */
  testConnectPort?: number;
}

export interface SafeResponse {
  url: string; // final URL after redirects
  status: number;
  headers: Headers;
  body: string;
  truncated: boolean;
  redirects: string[];
}

/**
 * A dispatcher whose sockets always go to the already-checked IP, so DNS cannot
 * change between the check and the connection. TLS still verifies the hostname (SNI).
 */
function pinnedAgent(ip: string, testPort?: number): Dispatcher {
  const connect = buildConnector({});
  return new Agent({
    connect: (opts, cb) =>
      connect({ ...opts, hostname: ip, servername: opts.servername ?? opts.hostname, port: testPort ? String(testPort) : opts.port }, cb),
  });
}

/**
 * Fetches a public URL with SSRF protection: every hop is re-validated and
 * re-resolved, connections are pinned to the checked IP, and size and time are capped.
 */
export async function safeFetch(input: string, opts: SafeFetchOptions = {}): Promise<SafeResponse> {
  const maxRedirects = opts.maxRedirects ?? 5;
  const redirects: string[] = [];
  let current = normalizeSiteUrl(input);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const ip = await resolvePublicAddress(current.hostname, opts);
    const agent = pinnedAgent(ip, opts.testConnectPort);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
    try {
      const res = await fetch(current, {
        method: opts.method ?? "GET",
        redirect: "manual",
        signal: ctrl.signal,
        headers: { "user-agent": "SiteAuditBot/1.0 (+site audit)", accept: "text/html,*/*;q=0.5", ...opts.headers },
        // @ts-expect-error undici dispatcher is accepted by Node's fetch
        dispatcher: agent,
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel();
        const next = new URL(res.headers.get("location")!, current);
        redirects.push(next.toString());
        current = normalizeSiteUrl(next.toString()); // re-validates scheme, port, host
        continue;
      }
      const { text, truncated } = await readCapped(res, opts.maxBytes ?? 5 * 1024 * 1024);
      return { url: current.toString(), status: res.status, headers: res.headers, body: text, truncated, redirects };
    } finally {
      clearTimeout(timer);
      await agent.close().catch(() => {});
    }
  }
  throw new BlockedAddressError("too_many_redirects", "The site redirected too many times. Check the address and try again.");
}

async function readCapped(res: Response, maxBytes: number) {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      chunks.push(value.subarray(0, value.byteLength - (size - maxBytes)));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated };
}

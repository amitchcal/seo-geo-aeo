import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BlockedAddressError, isBlockedAddress, normalizeSiteUrl, resolvePublicAddress, safeFetch } from "@/lib/net/ssrf";

// T-02: SSRF blocking.

describe("blocked address ranges", () => {
  const blocked = [
    "0.0.0.0", "10.0.0.1", "10.255.255.255", "100.64.0.1", "127.0.0.1", "127.1.2.3", "169.254.169.254",
    "172.16.0.1", "172.31.255.255", "192.0.0.8", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.51.100.7",
    "203.0.113.9", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "::ffff:10.1.2.3", "::ffff:a9fe:a9fe", "::ffff:7f00:1", "64:ff9b::a00:1", "2002:a00:1::1", "::127.0.0.1",
    "not-an-ip",
  ];
  const allowed = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e"];

  it.each(blocked)("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(allowed)("allows %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe("site URL checks", () => {
  const refused: [string, string][] = [
    ["http://localhost/", "hostname"], ["http://LOCALHOST./", "hostname"], ["http://app.localhost/", "hostname"],
    ["http://printer.local/", "hostname"], ["http://db.internal/", "hostname"], ["http://router.home.arpa/", "hostname"],
    ["http://intranet/", "hostname"],
    ["http://127.0.0.1/", "private_address"], ["http://2130706433/", "private_address"], // decimal 127.0.0.1
    ["http://0x7f000001/", "private_address"], ["http://0177.0.0.1/", "private_address"], // hex, octal
    ["http://127.1/", "private_address"], ["http://[::1]/", "private_address"], ["http://[::ffff:169.254.169.254]/", "private_address"],
    ["http://169.254.169.254/latest/meta-data/", "private_address"], ["http://10.0.0.5/", "private_address"],
    ["file:///etc/passwd", "scheme"], ["gopher://example.com/", "scheme"], ["ftp://example.com/", "scheme"],
    ["javascript:alert(1)", "scheme"], ["https://example.com:8443/", "port"], ["http://example.com:22/", "port"],
    ["https://user:pass@example.com/", "credentials"], ["", "invalid_url"], ["http://exa mple.com", "invalid_url"],
  ];
  it.each(refused)("refuses %s (%s)", (input, code) => {
    try {
      normalizeSiteUrl(input);
      throw new Error("expected refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(BlockedAddressError);
      expect((e as BlockedAddressError).code).toBe(code);
    }
  });

  it("accepts a normal public site, adding https:// when missing", () => {
    expect(normalizeSiteUrl("example.com").toString()).toBe("https://example.com/");
    expect(normalizeSiteUrl("HTTP://Example.COM:80/path#x").toString()).toBe("http://example.com/path");
    expect(normalizeSiteUrl("https://www.example.co.in:443").toString()).toBe("https://www.example.co.in/");
  });

  it("gives the customer a plain message with a next step", () => {
    try { normalizeSiteUrl("http://192.168.0.1"); } catch (e) {
      expect((e as Error).message).toBe("This address isn't publicly reachable. Check it is a public website and try again.");
    }
  });
});

describe("DNS checks", () => {
  it("refuses a public-looking name that resolves to a private address", async () => {
    await expect(resolvePublicAddress("evil.example", { resolve: async () => ["10.0.0.7"] }))
      .rejects.toMatchObject({ code: "private_address" });
  });
  it("refuses when any one of several addresses is private", async () => {
    await expect(resolvePublicAddress("mixed.example", { resolve: async () => ["93.184.216.34", "127.0.0.1"] }))
      .rejects.toMatchObject({ code: "private_address" });
  });
  it("refuses IPv4-mapped IPv6 answers", async () => {
    await expect(resolvePublicAddress("mapped.example", { resolve: async () => ["::ffff:192.168.0.10"] }))
      .rejects.toMatchObject({ code: "private_address" });
  });
  it("reports a name that does not resolve", async () => {
    await expect(resolvePublicAddress("nope.example", { resolve: async () => { throw new Error("ENOTFOUND"); } }))
      .rejects.toMatchObject({ code: "dns_failed" });
  });
});

describe("guarded fetch", () => {
  // A local server stands in for a public site. The test treats 127.0.0.1 as public
  // ONLY for the name "public.test"; every other private address stays blocked.
  let server: Server;
  let port = 0;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/to-metadata") { res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }); return res.end(); }
      if (req.url === "/to-internal-name") { res.writeHead(301, { location: "http://evil.test/" }); return res.end(); }
      if (req.url === "/to-file") { res.writeHead(302, { location: "file:///etc/passwd" }); return res.end(); }
      if (req.url === "/loop") { res.writeHead(302, { location: "/loop" }); return res.end(); }
      if (req.url === "/big") { res.writeHead(200, { "content-type": "text/html" }); return res.end("x".repeat(50_000)); }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>ok</title> host=${req.headers.host}`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const opts = () => ({
    resolve: async (h: string) => (h === "public.test" ? ["127.0.0.1"] : h === "evil.test" ? ["10.0.0.9"] : ["203.0.113.1"]),
    isBlocked: (ip: string) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
  });

  // The URL check only allows ports 80/443, so the test connects to the local server's
  // port through the testConnectPort hook while the URL keeps port 80.
  const fetchTest = (path: string, extra: Record<string, unknown> = {}) =>
    safeFetch(`http://public.test${path}`, { ...opts(), ...extra, testConnectPort: port });

  it("connects to the checked address, not a fresh DNS lookup (pinning)", async () => {
    const res = await fetchTest("/");
    expect(res.status).toBe(200);
    expect(res.body).toContain("host=public.test");
  });

  it("refuses a redirect to the cloud metadata address before connecting", async () => {
    await expect(fetchTest("/to-metadata")).rejects.toMatchObject({ code: "private_address" });
  });

  it("refuses a redirect to a name that resolves privately", async () => {
    await expect(fetchTest("/to-internal-name")).rejects.toMatchObject({ code: "private_address" });
  });

  it("refuses a redirect to a non-web scheme", async () => {
    await expect(fetchTest("/to-file")).rejects.toMatchObject({ code: "scheme" });
  });

  it("stops redirect loops", async () => {
    await expect(fetchTest("/loop")).rejects.toMatchObject({ code: "too_many_redirects" });
  });

  it("caps the response size", async () => {
    const res = await fetchTest("/big", { maxBytes: 1000 });
    expect(res.truncated).toBe(true);
    expect(res.body.length).toBe(1000);
  });

  it("never fetches a private address given directly", async () => {
    await expect(safeFetch("http://127.0.0.1/")).rejects.toMatchObject({ code: "private_address" });
    await expect(safeFetch("http://[::1]/")).rejects.toMatchObject({ code: "private_address" });
  });
});

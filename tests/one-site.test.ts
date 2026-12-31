import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";

// False alarms seen on real sites: www and bare domain counted as two sites, about.html and
// contact.html not recognised, and page topics in titles read as different brand names.

const run = promisify(execFile);
const scripts = path.resolve("skills/shared/scripts");
const pages: Record<string, string> = { "/": "Acme | Automation consulting", "/about.html": "About us | Acme", "/contact.html": "Talk to us | Acme" };
let server: Server;
let redirects = true;

beforeAll(async () => {
  server = createServer((req, res) => {
    const p = new URL(req.url!, "http://acme.test").pathname; // proxy requests carry the full address
    if (p === "/robots.txt") return void res.end("User-agent: *\nAllow: /\nSitemap: http://www.acme.test/sitemap.xml\n");
    if (redirects && !req.headers.host!.startsWith("www.")) return void res.writeHead(301, { location: `http://www.acme.test${p}` }).end();
    if (p === "/sitemap.xml") return void res.writeHead(200, { "content-type": "application/xml" }).end(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.keys(pages).map((x) => `<url><loc>http://www.acme.test${x}</loc></url>`).join("")}</urlset>`);
    if (!pages[p]) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" }).end(`<html lang="en"><head><title>${pages[p]}</title><link rel="canonical" href="http://www.acme.test${p}"><script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Acme Private Limited","parentOrganization":{"@type":"Organization","name":"Holding Group"}}</script></head><body><a href="http://acme.test/about.html">About</a><a href="/contact.html">Contact</a><a href="/">Home</a><main><h1>${pages[p]}</h1><p>Text for ${p} only.</p></main></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});
afterAll(() => { server.close(); });

async function audit(redirect: boolean) {
  redirects = redirect;
  const env = { PATH: process.env.PATH!, http_proxy: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } as unknown as NodeJS.ProcessEnv;
  const py = async (s: string, ...a: string[]) => (await run("python3", [path.join(scripts, s), ...a], { env })).stdout;
  const dir = JSON.parse(await py("run_audit.py", "--url", "http://acme.test/", "--skills", "seo", "geo", "--delay", "0.5", "--out-root", await mkdtemp(path.join(tmpdir(), "one-")), "--skip-network-extras")).run_dir;
  const status: Record<string, string> = {};
  for (const k of ["seo", "geo"]) {
    await py("draft_result.py", "--run-dir", dir, "--skill", k);
    for (const f of JSON.parse(await readFile(path.join(dir, k, "result.json"), "utf8")).findings) status[f.id] = f.status;
  }
  const crawled = (await readFile(path.join(dir, "crawl/pages.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l).url);
  return { status, crawled };
}

it("reads www and the bare domain as one site", async () => {
  const { status, crawled } = await audit(true);
  expect(crawled.sort()).toEqual(Object.keys(pages).map((p) => `http://www.acme.test${p}`).sort());
  for (const id of ["SEO-CRAWL-CANONICAL", "SEO-CRAWL-DUPLICATES", "SEO-CRAWL-ORPHANS", "SEO-CRAWL-SITEMAP-COVERAGE", "GEO-CITE-TRUST-PAGES", "GEO-ENTITY-NAME"]) expect(status[id], id).toBe("pass");
  expect(status["SEO-CRAWL-LINKS-TO-REDIRECTS"]).toBe("warn"); // the real, small problem is still reported
}, 60_000);

it("reports a second copy of the site once", async () => {
  const { status } = await audit(false);
  expect(status["SEO-CRAWL-DUPLICATES"]).toBe("warn");
  expect(status["SEO-CRAWL-CANONICAL"]).toBe("pass");
}, 60_000);

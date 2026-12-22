import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// A small local website for pipeline tests. It is reached as http://public.test/
// through the egress proxy, which maps that name to this server.

const page = (title: string, body: string, extra = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title><meta name="description" content="${title} - a sample page for audit tests.">
<meta name="viewport" content="width=device-width, initial-scale=1">${extra}</head>
<body><header><a href="/">Home</a> <a href="/services">Services</a> <a href="/about">About</a> <a href="/faq">FAQ</a></header>
<main>${body}</main></body></html>`;

const words = (n: number) => Array.from({ length: n }, (_, i) => ["audit", "site", "plain", "answer", "search", "owner"][i % 6]).join(" ");

export const FIXTURE_PAGES: Record<string, string> = {
  "/": page("Sample Studio | Web design in Kolkata", `<h1>Sample Studio</h1><p>Sample Studio is a web design studio in Kolkata. ${words(200)}</p>`,
    `<link rel="canonical" href="http://public.test/"><script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Sample Studio","url":"http://public.test/"}</script>`),
  "/services": page("Services", `<h1>Services</h1><h3>Skipped level</h3><p>${words(120)}</p>`),
  "/about": page("About", `<h1>About us</h1><p>${words(60)}</p><img src="/logo.png">`),
  "/faq": page("FAQ", `<h1>Questions</h1><h2>What does a website audit check?</h2><p>It checks crawlability, tags and content. ${words(80)}</p>`),
  "/old": "",
};

export async function startFixtureSite(): Promise<{ port: number; server: Server }> {
  const server = createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    if (url === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\nSitemap: http://public.test/sitemap.xml\n");
      return;
    }
    if (url === "/sitemap.xml") {
      const locs = ["/", "/services", "/about", "/faq"].map((p) => `<url><loc>http://public.test${p}</loc></url>`).join("");
      res.writeHead(200, { "content-type": "application/xml" }).end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs}</urlset>`);
      return;
    }
    if (url === "/old") { res.writeHead(301, { location: "/about" }).end(); return; }
    const html = FIXTURE_PAGES[url];
    if (html) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html); return; }
    res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as AddressInfo).port, server };
}

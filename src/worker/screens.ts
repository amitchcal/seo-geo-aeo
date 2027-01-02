import { chromium } from "playwright-core";
import { tmpdir } from "node:os";
import type { Rpc } from "@/lib/db/rpc";
import { startEgressProxy, type EgressProxyOptions } from "./egress-proxy";

// Photographs what a visitor sees first on a few pages, on a computer and on a phone.
// The browser reaches the internet only through the egress proxy, so a page cannot make it
// open a private address, and it gets none of the app's environment variables.

export const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
} as const;
export type Device = keyof typeof DEVICES;
export interface Screen { position: number; device: Device; url: string; image: string; page_text: string }
export interface ScreenDeps { proxyOptions?: EgressProxyOptions; executablePath?: string; settleMs?: number; onSkip?: (url: string, device: Device, reason: string) => void }

// The browser says who it is, with the same name the audit crawler uses, so a site's host can
// recognise, allow or block it. We never disguise it or work around a block.
const BOT = "SiteAuditBot/1.0 (+polite site audit; respects robots.txt)";
const userAgent = (device: Device, version: string) =>
  `Mozilla/5.0 (${device === "phone" ? "Linux; Android 10; K" : "X11; Linux x86_64"}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split(".")[0]}.0.0.0 ${device === "phone" ? "Mobile " : ""}Safari/537.36 ${BOT}`;

const MAX_PAGES = 3;
const MAX_IMAGE = 1_400_000;

const key = (u: string) => { const x = new URL(u); return x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/$/, ""); };

/** The home page, then the pages with the most issues on the same website. */
export function pagesToShoot(siteUrl: string, urls: string[]): string[] {
  const host = new URL(siteUrl).hostname.replace(/^www\./, "");
  const out = new Map([[key(siteUrl), siteUrl]]);
  for (const u of urls) {
    if (out.size >= MAX_PAGES) break;
    try {
      const x = new URL(u);
      if (/^https?:$/.test(x.protocol) && x.hostname.replace(/^www\./, "") === host && !/\.(pdf|zip|xml|txt|jpe?g|png|webp|svg)$/i.test(x.pathname) && !out.has(key(u))) out.set(key(u), u);
    } catch { /* not an address */ }
  }
  return [...out.values()];
}

export async function takeScreens(pages: string[], deps: ScreenDeps = {}): Promise<Screen[]> {
  const proxy = await startEgressProxy(deps.proxyOptions);
  const browser = await chromium.launch({
    executablePath: deps.executablePath ?? process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
    // "<-loopback>" sends even localhost addresses to the proxy, which refuses them.
    proxy: { server: proxy.url, bypass: "<-loopback>" },
    args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-dev-shm-usage"],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: tmpdir(), LANG: "C.UTF-8" },
  }).catch(async (e) => { await proxy.close(); throw e; });
  const out: Screen[] = [];
  try {
    for (const device of Object.keys(DEVICES) as Device[]) {
      const context = await browser.newContext({ ...DEVICES[device], userAgent: userAgent(device, browser.version()), deviceScaleFactor: 1, acceptDownloads: false, serviceWorkers: "block", reducedMotion: "reduce" });
      context.setDefaultTimeout(15_000);
      for (const [i, url] of pages.entries()) {
        const page = await context.newPage();
        page.on("dialog", (d) => void d.dismiss().catch(() => {}));
        try {
          const res = await page.goto(url, { waitUntil: "load", timeout: 30_000 }).catch(async (e) => {
            // A slow advert or video must not lose a page that is already showing.
            if (!/Timeout/i.test(String(e)) || !(await page.evaluate(() => !!document.body?.innerText.trim()).catch(() => false))) throw e;
            return null;
          });
          if (res && !res.ok()) { deps.onSkip?.(url, device, `status ${res.status()}`); continue; }
          await page.waitForTimeout(deps.settleMs ?? 1500);
          const image = (await page.screenshot({ type: "jpeg", quality: 70, animations: "disabled" }));
          if (image.length > MAX_IMAGE) continue;
          const page_text = (await page.evaluate(() => document.body?.innerText ?? "")).replace(/\u0000/g, "").replace(/\s*\n\s*/g, "\n").slice(0, 6000);
          out.push({ position: i + 1, device, url, image: image.toString("base64"), page_text });
        } catch (e) {
          // One page that won't open must not lose the others.
          deps.onSkip?.(url, device, (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200));
        } finally {
          await page.close().catch(() => {});
        }
      }
      await context.close();
    }
  } finally {
    await browser.close().catch(() => {});
    await proxy.close();
  }
  return out;
}

/** Background step after an audit. Never affects the audit itself: no screenshots is not a failed audit. */
export async function saveScreens(db: Rpc, runId: string, deps: ScreenDeps = {}): Promise<number> {
  const [plan] = await db.call<{ site_url: string; urls: string[]; has_screens: boolean }>("run_screen_plan", { p_run: runId });
  if (!plan || plan.has_screens) return 0;
  const screens = await takeScreens(pagesToShoot(plan.site_url, plan.urls), deps);
  if (screens.length) await db.call("save_run_screens", { p_run: runId, p_screens: screens });
  return screens.length;
}

import type { Rpc } from "@/lib/db/rpc";
import { BlockedAddressError, normalizeSiteUrl, resolvePublicAddress, safeFetch, type Resolver } from "@/lib/net/ssrf";

// Adding a site: normalize, block private addresses, check the site answers,
// then add it within the plan's site limit (LE-01).

export type AddSiteResult =
  | { ok: true; siteId: string }
  | { ok: false; reason: string; message: string; sitesUsed?: number; sitesLimit?: number };

export async function addSite(
  db: Rpc,
  opts: { orgId: string; userId: string; url: string; label?: string; checkReachable?: boolean; resolve?: Resolver },
): Promise<AddSiteResult> {
  let url: URL;
  try {
    url = normalizeSiteUrl(opts.url);
    await resolvePublicAddress(url.hostname, { resolve: opts.resolve });
  } catch (e) {
    if (e instanceof BlockedAddressError) return { ok: false, reason: e.code, message: e.message };
    throw e;
  }

  if (opts.checkReachable !== false) {
    try {
      const res = await safeFetch(url.toString(), { resolve: opts.resolve, maxBytes: 256 * 1024, timeoutMs: 8000 });
      if (res.status >= 500) {
        return { ok: false, reason: "unreachable", message: `Your site answered with an error (${res.status}). Check it is working and try again.` };
      }
      url = new URL(res.url); // keep the final address after redirects, e.g. http -> https://www.
    } catch (e) {
      if (e instanceof BlockedAddressError) return { ok: false, reason: e.code, message: e.message };
      return { ok: false, reason: "unreachable", message: "We couldn't reach your site. Check it is public and try again." };
    }
  }

  const origin = `${url.protocol}//${url.host}/`;
  const [row] = await db.call<{ ok: boolean; reason: string; site_id: string | null; sites_used: number; sites_limit: number }>(
    "add_site",
    { p_org: opts.orgId, p_user: opts.userId, p_url: origin, p_host: url.hostname, p_label: opts.label?.trim() || url.hostname.replace(/^www\./, "") },
  );
  if (row.ok) return { ok: true, siteId: row.site_id! };
  const message =
    row.reason === "duplicate_site" ? "This site is already in your workspace."
    : row.reason === "site_limit" ? `Your plan includes ${row.sites_limit} site${row.sites_limit === 1 ? "" : "s"}, and all are in use.`
    : "Your plan doesn't allow adding sites right now.";
  return { ok: false, reason: row.reason, message, sitesUsed: row.sites_used, sitesLimit: row.sites_limit };
}

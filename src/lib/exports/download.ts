import type { Report, SkillName } from "@/lib/results";
import { fixPlanMarkdown, reportMarkdown, type ExportContext } from "./markdown";

export type DownloadKind = "fixplan" | "report" | "pdf";
export const DOWNLOAD_KINDS: DownloadKind[] = ["fixplan", "report", "pdf"];
const SCOPES = ["seo-audit", "aeo-audit", "geo-audit", "quality-audit", "all"] as const;
export type Scope = (typeof SCOPES)[number];

/** Report exports (Markdown, PDF) follow the plan's exports flag; fix plans are part of every plan. */
export const needsExportsFlag = (kind: DownloadKind) => kind !== "fixplan";

export function parseDownload(kind: string | null, scope: string | null): { kind: DownloadKind; scope: Scope } | null {
  const k = (kind ?? "fixplan") as DownloadKind;
  const s = (scope ?? "all") as Scope;
  if (!DOWNLOAD_KINDS.includes(k) || !(SCOPES as readonly string[]).includes(s)) return null;
  return { kind: k, scope: s };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "site";

export interface Download { filename: string; contentType: string; body: string | Buffer }

/** Builds a file for one run. Returns null when the requested audit is not part of the run. */
export async function buildDownload(reports: Report[], kind: DownloadKind, scope: Scope, ctx: ExportContext & { runLabel: string }): Promise<Download | null> {
  const chosen = scope === "all" ? reports : reports.filter((r) => r.audit.skill === (scope as SkillName));
  if (!chosen.length) return null;
  const host = slug(new URL(ctx.siteUrl).hostname.replace(/^www\./, ""));
  const tag = scope === "all" ? "all" : scope.replace("-audit", "");
  const base = `${host}-${ctx.runLabel}-${tag}`;
  if (kind === "fixplan") {
    return { filename: `FIXPLAN-${base}.md`, contentType: "text/markdown; charset=utf-8", body: fixPlanMarkdown(chosen, ctx) };
  }
  if (kind === "report") {
    const body = chosen.map((r) => reportMarkdown(r, ctx)).join("\n\n---\n\n");
    return { filename: `report-${base}.md`, contentType: "text/markdown; charset=utf-8", body };
  }
  const { runPdf } = await import("./pdf");
  return { filename: `report-${base}.pdf`, contentType: "application/pdf", body: await runPdf(chosen, ctx) };
}

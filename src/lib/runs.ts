import type { Rpc } from "@/lib/db/rpc";

export const SKILLS = ["seo-audit", "aeo-audit", "geo-audit", "quality-audit"] as const;
export type Skill = (typeof SKILLS)[number];

export const SKILL_INFO: Record<Skill, { short: string; name: string; line: string }> = {
  "seo-audit": { short: "SEO", name: "Search engine optimization", line: "How easily search engines like Google can find, read and rank your pages." },
  "aeo-audit": { short: "AEO", name: "Answer engine optimization", line: "How well your pages answer questions, so AI answers and ChatGPT can quote them." },
  "geo-audit": { short: "GEO", name: "Generative engine optimization", line: "How likely AI assistants are to trust, cite and recommend your business." },
  "quality-audit": { short: "Quality", name: "Website quality", line: "Whether visitors can use, trust and safely act on your site." },
};

export type StartRunResult =
  | { ok: true; runId: string; runLabel: string }
  | { ok: false; reason: string; runsUsed: number; runsLimit: number; resetsAt: string | null };

/**
 * Starts an audit run. Skills come from a fixed list; limits come only from the
 * plan inside start_run. Rate limit: 10 requests per user per hour.
 */
export async function startRun(
  db: Rpc,
  opts: { orgId: string; userId: string; siteId: string; skills: string[]; trigger?: "manual" | "schedule" | "reaudit" },
): Promise<StartRunResult> {
  const skills = [...new Set(opts.skills)].filter((s): s is Skill => (SKILLS as readonly string[]).includes(s));
  if (skills.length === 0) return { ok: false, reason: "invalid_skills", runsUsed: 0, runsLimit: 0, resetsAt: null };
  if (opts.trigger !== "schedule") {
    const [rl] = await db.call<{ hit_rate_limit: boolean }>("hit_rate_limit", { p_key: `run:${opts.userId}`, p_limit: 10, p_window_seconds: 3600 });
    if (!(rl?.hit_rate_limit ?? rl)) return { ok: false, reason: "rate_limited", runsUsed: 0, runsLimit: 0, resetsAt: null };
  }
  const [row] = await db.call<{ ok: boolean; reason: string; run_id: string; run_label: string; runs_used: number; runs_limit: number; resets_at: string | null }>(
    "start_run",
    { p_org: opts.orgId, p_user: opts.userId, p_site: opts.siteId, p_skills: skills, p_trigger: opts.trigger ?? "manual" },
  );
  if (row.ok) return { ok: true, runId: row.run_id, runLabel: row.run_label };
  return { ok: false, reason: row.reason, runsUsed: row.runs_used, runsLimit: row.runs_limit, resetsAt: row.resets_at };
}

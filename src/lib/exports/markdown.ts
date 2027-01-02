import { categoryLabel, coverageNote, isOpen, NOT_ASSESSED_LABEL, SEVERITY_LABEL, SKILL_ORDER, type Finding, type Report, type SkillName } from "@/lib/results";
import { MARK_LABEL } from "@/lib/marks";

// report.md and FIXPLAN.md, built from stored results with the layout of the skills'
// shared/report-template.md and shared/fix-plan-template.md. Text comes only from the
// stored report (no model call), so a download is instant and always matches the screen.

const LABEL: Record<SkillName, string> = { "seo-audit": "SEO", "aeo-audit": "AEO", "geo-audit": "GEO", "quality-audit": "Website quality" };
const SEV_ORDER = ["critical", "high", "medium", "low", "info", "none"];
export const DISCLAIMER =
  "These findings improve eligibility and signals for search engines, answer engines and AI assistants. No audit can guarantee rankings, rich results, answer selection or AI citations; those depend on factors outside the site owner's control.";

export interface ExportContext {
  siteUrl: string;
  siteLabel: string;
  generatedAt?: Date;
}

/** One line, safe inside a Markdown table cell or heading. */
function cell(s: unknown): string {
  return String(s ?? "").replace(/\r?\n+/g, " ").replace(/\|/g, "\\|").trim();
}
const bySeverity = (a: Finding, b: Finding) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity);
const day = (d: Date) => d.toISOString().slice(0, 10);
const domainOf = (r: Report & { audit: Report["audit"] & { target?: { domain?: string } } }, ctx: ExportContext) =>
  r.audit.target?.domain ?? new URL(ctx.siteUrl).hostname;

type FullReport = Report & {
  audit: Report["audit"] & {
    target?: { domain?: string; repo?: string | null };
    crawl: Report["audit"]["crawl"] & { max_pages?: number; delay_s?: number; user_agent?: string };
  };
  score: Report["score"] & { categories: { category: string; score: number | null; assessed_checks?: number; not_assessed_checks?: number }[] };
  cross_references?: { finding_id: string; owner_skill: string; why_relevant: string }[];
  disclaimer?: string;
};

export function reportMarkdown(report: Report, ctx: ExportContext): string {
  const r = report as FullReport;
  const date = ctx.generatedAt ?? new Date();
  const total = r.findings.length;
  const notAssessed = r.findings.filter((f) => f.status === "not_assessed");
  const assessed = total - notAssessed.length;
  const c = r.summary.counts;
  const cmp = r.comparison;
  const change = cmp && typeof cmp.score_change === "number" ? ` (${cmp.score_change >= 0 ? "+" : ""}${cmp.score_change.toFixed(1)} since ${cmp.previous_run_id})` : "";
  const open = r.findings.filter(isOpen).sort(bySeverity);
  const passed = r.findings.filter((f) => f.status === "pass");

  const out: string[] = [];
  out.push(`# ${LABEL[r.audit.skill]} audit: ${cell(domainOf(r, ctx))}`, "");
  out.push("| | |", "|---|---|");
  out.push(`| Site | ${cell(ctx.siteUrl)} |`);
  out.push(`| Run | ${r.audit.run_id} · ${day(date)} |`);
  out.push(`| Score | **${r.score.overall === null ? "Not enough data" : r.score.overall.toFixed(1)} / 100**${change} |`);
  out.push(`| Checks assessed | ${assessed} of ${total} (${total ? Math.round((assessed / total) * 100) : 0}%)${coverageNote(r) ? `. ${coverageNote(r)}` : ""} |`);
  out.push(`| Pages crawled | ${r.audit.crawl.pages_fetched} (cap ${r.audit.crawl.max_pages ?? "–"}, ${r.audit.crawl.delay_s ?? 1} s delay, robots.txt respected) |`);
  out.push(`| Repo reviewed | ${cell(r.audit.target?.repo) || "Not supplied"} |`, "");

  out.push("## Summary", "", cell(r.summary.headline), "", "This score measures readiness: how well the pages are prepared. It does not show whether AI assistants name or cite the business.", "");
  out.push("| Severity | Count |", "|---|---|");
  out.push(`| Critical | ${c.critical} |`, `| High | ${c.high} |`, `| Medium | ${c.medium} |`, `| Low | ${c.low} |`, `| Info | ${c.info} |`, `| Passed | ${c.pass} |`, `| Not assessed | ${c.not_assessed} |`, "");

  if (r.score.categories.length) {
    out.push("### Category scores", "", "| Category | Score | Checks assessed |", "|---|---|---|");
    for (const k of r.score.categories) {
      const a = k.assessed_checks ?? 0;
      out.push(`| ${categoryLabel(k.category)} | ${k.score === null ? "Not assessed" : k.score.toFixed(1)} | ${a} / ${a + (k.not_assessed_checks ?? 0)} |`);
    }
    out.push("");
  }

  if (cmp) {
    out.push(`### Change since ${cmp.previous_run_id ?? "the previous run"}`, "");
    out.push(`Fixed: ${cmp.fixed?.length ?? 0} · Still open: ${cmp.still_open?.length ?? 0} · Regressed: ${cmp.regressed?.length ?? 0} · New: ${cmp.new?.length ?? 0} · Not comparable: ${cmp.not_comparable?.length ?? 0}`, "");
  }

  out.push("## Findings", "");
  if (!open.length) out.push("No open issues in this run.", "");
  for (const f of open) {
    const ev = (f as Finding & { evidence?: { url?: string | null; detail: string; value?: unknown }[]; evidence_method?: string }).evidence ?? [];
    out.push(`### ${f.id} · ${cell(f.title)}`, "");
    out.push(`**Severity:** ${SEVERITY_LABEL[f.severity]} · **Status:** ${f.status} · **Confidence:** ${f.confidence} · **Pages affected:** ${f.affected_count}`, "");
    if (f.impact) out.push(`**Why it matters:** ${cell(f.impact)}`, "");
    out.push(`**Evidence** (${(f as { evidence_method?: string }).evidence_method ?? "audit"}):`);
    for (const e of ev.slice(0, 5)) out.push(`- ${e.url ? `\`${cell(e.url)}\`: ` : ""}${cell(e.detail)}${e.value !== undefined && e.value !== null ? ` (${cell(e.value)})` : ""}`);
    if (ev.length > 5) out.push(`- and ${ev.length - 5} more in the full results`);
    out.push("");
    if (f.recommendation) out.push(`**Recommended fix:** ${cell(f.recommendation)}${f.fix?.task_id ? ` → see FIXPLAN task ${f.fix.task_id}` : ""}`, "");
  }

  const marked = r.findings.filter((f) => f.mark);
  if (marked.length) {
    out.push("## Accepted or marked as a false alarm", "", "The owner made these decisions. They do not change the score.", "", "| Check | Decision | Note |", "|---|---|---|");
    for (const f of marked) out.push(`| ${f.id} ${cell(f.title)} | ${MARK_LABEL[f.mark!.kind]} | ${cell(f.mark!.note)} |`);
    out.push("");
  }

  out.push("## Passed checks", "");
  out.push(passed.length ? passed.map((f) => `- ${f.id} ${cell(f.title)}`).join("\n") : "None in this run.", "");

  if (notAssessed.length) {
    out.push("## Not assessed", "", "| Check | Reason | What would let us assess it |", "|---|---|---|");
    for (const f of notAssessed) {
      const code = f.not_assessed_reason?.code ?? "tool_unavailable";
      out.push(`| ${f.id} ${cell(f.title)} | ${code}: ${cell(f.not_assessed_reason?.detail)} | ${cell(NOT_ASSESSED_LABEL[code] ?? "Run the audit again")} |`);
    }
    out.push("");
  }

  if (r.cross_references?.length) {
    out.push("## Related checks owned by other audits", "", "| Finding id | Owned by | Why it matters here |", "|---|---|---|");
    for (const x of r.cross_references) out.push(`| ${x.finding_id} | ${x.owner_skill} | ${cell(x.why_relevant)} |`);
    out.push("");
  }

  out.push("## Method and limits", "");
  out.push(`- Crawled with user agent \`${cell(r.audit.crawl.user_agent) || "SiteAuditBot"}\`, obeying robots.txt, at most ${r.audit.crawl.max_pages ?? "–"} pages, ${r.audit.crawl.delay_s ?? 1} s between requests. Pages behind logins were not accessed.`);
  out.push("- Raw HTML only unless stated.");
  out.push("- Structured data checked against a fixed rule table, not Google's live Rich Results Test.", "");
  out.push("---", `*${DISCLAIMER}*`, "");
  return out.join("\n");
}

interface Task {
  id: string;
  findings: (Finding & { skill: SkillName })[];
}

function tasksFor(reports: Report[], combined: boolean): Task[] {
  const tasks = new Map<string, Task>();
  for (const r of reports) {
    for (const f of r.findings.filter(isOpen)) {
      const base = f.fix?.task_id ?? `T-${f.id}`;
      const id = combined ? `${r.audit.skill.split("-")[0].toUpperCase()}-${base}` : base;
      const t = tasks.get(id) ?? { id, findings: [] };
      t.findings.push({ ...f, skill: r.audit.skill });
      tasks.set(id, t);
    }
  }
  const sevOf = (t: Task) => Math.min(...t.findings.map((f) => SEV_ORDER.indexOf(f.severity)));
  return [...tasks.values()].sort((a, b) => sevOf(a) - sevOf(b) || a.id.localeCompare(b.id));
}

/** FIXPLAN.md for one audit or for all audits of a run ("Combined"). */
export function fixPlanMarkdown(reports: Report[], ctx: ExportContext): string {
  const sorted = [...reports].sort((a, b) => SKILL_ORDER.indexOf(a.audit.skill) - SKILL_ORDER.indexOf(b.audit.skill));
  const combined = sorted.length > 1;
  const first = sorted[0] as FullReport;
  const date = day(ctx.generatedAt ?? new Date());
  const tasks = tasksFor(sorted, combined);
  const files = new Set(tasks.flatMap((t) => t.findings.flatMap((f) => f.fix?.files ?? [])));
  const risky = tasks.filter((t) => t.findings.some((f) => f.fix?.risky)).length;
  const human = tasks.filter((t) => t.findings.some((f) => (f.fix as { needs_human_decision?: boolean } | undefined)?.needs_human_decision)).length;

  const out: string[] = [];
  out.push(`# FIXPLAN: ${combined ? "Combined" : LABEL[first.audit.skill]} · ${cell(domainOf(first, ctx))} · ${first.audit.run_id}`, "");
  out.push(`Generated ${date} from the ${combined ? sorted.map((r) => LABEL[r.audit.skill]).join(", ") : LABEL[first.audit.skill]} audit results for ${cell(ctx.siteUrl)}.`, "");
  out.push("> **How to use this file.** Open your website's code in Claude Code, Codex or Cursor and ask:");
  out.push("> \"Follow FIXPLAN.md: do the tasks in order on a new branch, one commit per task.\"");
  out.push("> Review the changes before you merge them. Then run the audit again in the app to confirm what is fixed.", "");
  out.push("## Instructions for the coding agent", "");
  out.push(`1. Work on a new branch \`seo-geo-aeo-fixes-${date}\`. Never commit to \`main\`.`);
  out.push("2. Do the tasks in order. One commit per task, message: `fix(<TASK_ID>): <short title> [<finding ids>]`.");
  out.push("3. Skip tasks marked **Needs human decision** unless the approval note below says otherwise.");
  out.push("4. After each task run the project's build and tests. If either fails, revert that commit, mark the task `blocked` in this file with the error, and continue.");
  out.push("5. Do not invent facts, statistics, authors, dates, reviews or credentials. Where content is needed, add a clearly marked `TODO(owner):` placeholder.");
  out.push("6. Do not change wording on pages beyond what the task specifies.", "");
  out.push("## Summary", "", "| Tasks | Risky | Needs human decision | Files touched |", "|---|---|---|---|");
  out.push(`| ${tasks.length} | ${risky} | ${human} | ${files.size} |`, "");
  out.push("Approval: Pending", "");
  out.push("## Tasks", "");
  if (!tasks.length) out.push("No open issues: nothing to fix in this run.", "");

  for (const t of tasks) {
    const lead = [...t.findings].sort(bySeverity)[0];
    const fileList = [...new Set(t.findings.flatMap((f) => f.fix?.files ?? []))];
    const urls = [...new Set(t.findings.flatMap((f) => f.affected_urls))];
    const count = Math.max(...t.findings.map((f) => f.affected_count), urls.length);
    const isRisky = t.findings.some((f) => f.fix?.risky);
    const needsHuman = t.findings.some((f) => (f.fix as { needs_human_decision?: boolean } | undefined)?.needs_human_decision);
    const effort = t.findings.map((f) => f.fix?.effort).find(Boolean) ?? "M";
    out.push(`### ${t.id} · ${cell(lead.title)}`, "");
    out.push(`- **Findings:** ${t.findings.map((f) => f.id).join(", ")}`);
    out.push(`- **Priority:** ${lead.severity} · **Effort:** ${effort} · **Risky:** ${isRisky ? "yes (changes URLs, redirects, robots.txt or visible copy)" : "no"} · **Needs human decision:** ${needsHuman ? "yes (confirm before changing)" : "no"}`);
    out.push(`- **Files:** ${fileList.length ? fileList.map((p) => `\`${cell(p)}\``).join(", ") : "Location unknown (no repo access): look in the site's page templates, head/meta settings or CMS SEO settings"}`);
    if (urls.length) out.push(`- **Affected URLs:** ${urls.slice(0, 5).map(cell).join(", ")}${count > 5 ? `, and ${count - 5} more (see the results in the app)` : ""}`);
    out.push("", "**Change:**");
    t.findings.forEach((f, i) => out.push(`${i + 1}. ${cell(f.recommendation) || `Resolve ${f.id}: ${cell(f.title)}`}`));
    out.push("", "**Acceptance criteria:**");
    for (const f of t.findings) out.push(`- [ ] ${f.id} shows as Passed when the audit is run again`);
    out.push("- [ ] Build and tests pass.", "");
    out.push(`**Verify with:** run the ${[...new Set(t.findings.map((f) => LABEL[f.skill]))].join(" and ")} audit again in the app; ${t.findings.map((f) => f.id).join(", ")} pass under the same check.`, "");
    out.push("**Status:** todo", "");
  }

  const notPlanned = sorted.flatMap((r) => r.findings.filter((f) => f.status === "not_assessed"));
  const marked = sorted.flatMap((r) => r.findings.filter((f) => f.mark));
  if (notPlanned.length || marked.length) {
    out.push("## Not planned", "", "| Finding | Why not planned |", "|---|---|");
    for (const f of marked) out.push(`| ${f.id} | ${MARK_LABEL[f.mark!.kind]} by the owner${f.mark!.note ? `: ${cell(f.mark!.note)}` : ""}. Do not change. |`);
    for (const f of notPlanned) out.push(`| ${f.id} | Not assessed: ${cell(NOT_ASSESSED_LABEL[f.not_assessed_reason?.code ?? ""] ?? f.not_assessed_reason?.detail ?? "not checked in this run")} |`);
    out.push("");
  }
  return out.join("\n");
}

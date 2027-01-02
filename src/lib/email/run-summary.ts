import { SKILL_INFO } from "@/lib/runs";
import { comparisonDetail, coverageOf, isPartial, overallScore, scoreBand, SKILL_ORDER, topPriorities, type Report } from "@/lib/results";
import { runFailureMessage } from "@/lib/run-messages";

// The summary email after a scheduled audit. Plain layout that survives every mail client:
// one column, inline styles, no images, and a text version with the same content.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const signed = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n)}`;

export interface SummaryContext {
  appName: string;
  appUrl: string;
  siteLabel: string;
  siteUrl: string;
  siteId: string;
  runId: string;
  runLabel: string;
  cadence: "weekly" | "monthly";
}

const C = { paper: "#f7f5f0", surface: "#ffffff", ink: "#1c2733", muted: "#556372", rule: "#e2dfd7", accent: "#0f4c5c", critical: "#b6461a" };
const FOOT = "[PLACEHOLDER: legal text to be supplied by counsel]";

function shell(ctx: SummaryContext, preheader: string, body: string) {
  return `<!doctype html><html><body style="margin:0;background:${C.paper};font-family:Helvetica,Arial,sans-serif;color:${C.ink}">
<span style="display:none;max-height:0;overflow:hidden">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${C.surface};border:1px solid ${C.rule};border-radius:8px">
<tr><td style="padding:28px 28px 8px"><div style="font-size:13px;color:${C.muted}">${esc(ctx.appName)} · ${ctx.cadence === "weekly" ? "Weekly" : "Monthly"} audit</div>
<div style="font-family:Georgia,'Times New Roman',serif;font-size:24px;margin-top:6px">${esc(ctx.siteLabel)}</div>
<div style="font-size:13px;color:${C.muted}">${esc(ctx.siteUrl)}</div></td></tr>
${body}
<tr><td style="padding:20px 28px 28px;border-top:1px solid ${C.rule};font-size:12px;color:${C.muted};line-height:1.5">
You get this because you turned on summaries for this site. <a href="${esc(`${ctx.appUrl}/sites/${ctx.siteId}`)}" style="color:${C.muted}">Change the schedule or stop these emails</a>.<br>${esc(FOOT)}</td></tr>
</table></td></tr></table></body></html>`;
}

const button = (href: string, label: string) =>
  `<tr><td style="padding:8px 28px 24px"><a href="${esc(href)}" style="display:inline-block;background:${C.accent};color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:6px;font-size:14px">${esc(label)}</a></td></tr>`;

export function runSummaryEmail(reports: Report[], previous: Report[], ctx: SummaryContext) {
  const ordered = SKILL_ORDER.map((s) => reports.find((r) => r.audit.skill === s)).filter((r): r is Report => !!r);
  const prev = new Map(previous.map((r) => [r.audit.skill, r]));
  const overall = overallScore(ordered);
  const details = ordered.map((r) => comparisonDetail(r, prev.get(r.audit.skill))).filter((d) => d !== null);
  const fixed = details.reduce((n, d) => n + d.fixed.length, 0);
  const added = details.reduce((n, d) => n + d.added.length, 0);
  const prevOverall = previous.length ? overallScore(previous) : null;
  // Scores from different scoring methods are not a change in the site.
  const sameMethod = ordered.every((r) => !prev.has(r.audit.skill) || prev.get(r.audit.skill)!.score.method === r.score.method);
  const change = sameMethod && overall !== null && prevOverall !== null ? overall - prevOverall : null;
  const top = topPriorities(ordered, 3);
  const link = `${ctx.appUrl}/runs/${ctx.runId}`;

  const scoreText = overall === null ? "not enough data" : `${Math.round(overall)}/100${isPartial(ordered) ? " (partial)" : ""}`;
  const subject = `${ctx.siteLabel}: score ${overall === null ? "n/a" : Math.round(overall)}${change !== null && Math.round(change) !== 0 ? ` (${signed(change)})` : ""}${details.length ? `, ${fixed} fixed, ${added} new` : ""}`;
  const preheader = details.length ? `Since your last audit: ${fixed} fixed, ${added} new.` : "Your first scheduled audit is ready.";

  const rows = ordered.map((r) => {
    const d = details.find((x) => x.skill === r.audit.skill);
    const sc = r.score.overall;
    return `<tr><td style="padding:6px 0;border-top:1px solid ${C.rule};font-size:14px">${esc(SKILL_INFO[r.audit.skill].short)} <span style="color:${C.muted}">· ${esc(SKILL_INFO[r.audit.skill].name)}</span></td>
<td align="right" style="padding:6px 0;border-top:1px solid ${C.rule};font-size:14px">${sc === null ? "–" : Math.round(sc)}${d && d.scoreChange ? ` <span style="color:${C.muted}">(${signed(d.scoreChange)})</span>` : ""}</td></tr>`;
  }).join("");

  const pri = top.length
    ? `<tr><td style="padding:16px 28px 4px"><div style="font-size:15px;font-weight:bold">Fix these first</div><ol style="margin:8px 0 0;padding-left:20px;font-size:14px;line-height:1.5">${top
        .map((p) => `<li style="${p.severity === "critical" ? `color:${C.critical}` : ""}">${esc(p.title)}</li>`).join("")}</ol></td></tr>`
    : "";

  const html = shell(ctx, preheader, `
<tr><td style="padding:16px 28px 4px"><div style="font-size:13px;color:${C.muted}">Readiness score</div>
<div style="font-family:Georgia,'Times New Roman',serif;font-size:40px;line-height:1.1">${overall === null ? "–" : Math.round(overall)}<span style="font-family:Helvetica,Arial,sans-serif;font-size:15px;color:${C.muted}"> / 100 · ${esc(scoreBand(overall).label)}${isPartial(ordered) ? " · Partial" : ""}</span></div>
${details.length ? `<div style="font-size:14px;margin-top:6px">Since your last audit: <strong>${fixed}</strong> fixed, <strong style="${added ? `color:${C.critical}` : ""}">${added}</strong> new${change !== null ? `, score ${signed(change)}` : ""}.</div>` : ""}</td></tr>
<tr><td style="padding:12px 28px 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table></td></tr>
${pri}
${button(link, "See full results")}`);

  const text = [
    `${ctx.cadence === "weekly" ? "Weekly" : "Monthly"} audit for ${ctx.siteLabel} (${ctx.siteUrl})`,
    "",
    `Readiness score: ${scoreText}`,
    details.length ? `Since your last audit: ${fixed} fixed, ${added} new${change !== null ? `, score ${signed(change)}` : ""}.` : "",
    "",
    ...ordered.map((r) => `${SKILL_INFO[r.audit.skill].short}: ${r.score.overall === null ? "not enough data" : Math.round(r.score.overall)}${coverageOf(r).partial ? " (partial)" : ""}`),
    ...(top.length ? ["", "Fix these first:", ...top.map((p, i) => `${i + 1}. ${p.title}`)] : []),
    "",
    `See full results: ${link}`,
    "",
    `Change the schedule or stop these emails: ${ctx.appUrl}/sites/${ctx.siteId}`,
    FOOT,
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");

  return { subject, html, text };
}

export function runFailedEmail(errorCode: string | null, ctx: SummaryContext) {
  const msg = runFailureMessage(errorCode);
  const subject = `${ctx.siteLabel}: this ${ctx.cadence === "weekly" ? "week's" : "month's"} audit didn't finish`;
  const html = shell(ctx, msg, `<tr><td style="padding:16px 28px 4px;font-size:14px;line-height:1.5">${esc(msg)}</td></tr>${button(`${ctx.appUrl}/sites/${ctx.siteId}`, "Open the site")}`);
  const text = `${subject}\n\n${msg}\n\nOpen the site: ${ctx.appUrl}/sites/${ctx.siteId}\n\n${FOOT}`;
  return { subject, html, text };
}

import PDFDocument from "pdfkit";
import { categoryLabel, coverageNote, isOpen, isPartial, overallScore, scoreBand, SEVERITY_LABEL, SKILL_ORDER, topPriorities, type Finding, type Report } from "@/lib/results";
import { DISCLAIMER, type ExportContext } from "./markdown";

// A printable PDF of a run's results, drawn directly from the stored reports.
// Built-in PDF fonts only (Times for headings, Helvetica for body), so no font files ship.

const INK = "#1c2733";
const MUTED = "#556372";
const ACCENT = "#0f4c5c";
const CRITICAL = "#c2410c";
const RULE = "#e2dfd7";
const NAME = { "seo-audit": "SEO · Search engine optimization", "aeo-audit": "AEO · Answer engine optimization", "geo-audit": "GEO · Generative engine optimization", "quality-audit": "Website quality" } as const;

/** The built-in fonts cover Latin-1 only: map common typography to plain characters. */
export function pdfSafe(s: unknown): string {
  return String(s ?? "")
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...").replace(/\u20B9/g, "Rs ").replace(/[\u2192]/g, "->").replace(/\u00B7/g, "-")
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");
}

export function runPdf(reports: Report[], ctx: ExportContext & { runLabel: string }): Promise<Buffer> {
  const sorted = [...reports].sort((a, b) => SKILL_ORDER.indexOf(a.audit.skill) - SKILL_ORDER.indexOf(b.audit.skill));
  const doc = new PDFDocument({ size: "A4", margin: 56, info: { Title: pdfSafe(`Audit of ${ctx.siteLabel}`), Author: "Site audit" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - 112;
  const t = (s: unknown) => pdfSafe(s);
  const rule = () => { doc.moveDown(0.6); doc.strokeColor(RULE).lineWidth(1).moveTo(56, doc.y).lineTo(56 + width, doc.y).stroke(); doc.moveDown(0.6); };
  const heading = (s: string, size = 16) => { doc.font("Times-Bold").fontSize(size).fillColor(INK).text(t(s), { width }); doc.moveDown(0.3); };
  const body = (s: string, color = INK, size = 10) => doc.font("Helvetica").fontSize(size).fillColor(color).text(t(s), { width });

  // Cover
  doc.font("Times-Bold").fontSize(24).fillColor(INK).text(t(`Audit of ${ctx.siteLabel}`), { width });
  body(`${ctx.siteUrl} - ${ctx.runLabel} - ${(ctx.generatedAt ?? new Date()).toISOString().slice(0, 10)}`, MUTED);
  rule();
  const overall = overallScore(sorted);
  // Score and its label side by side, then continue below both.
  const top = doc.y;
  const num = overall === null ? "-" : String(Math.round(overall));
  doc.font("Times-Bold").fontSize(40).fillColor(scoreBand(overall).tone === "poor" ? CRITICAL : ACCENT).text(num, 56, top, { lineBreak: false });
  const numWidth = doc.widthOfString(num);
  doc.font("Helvetica").fontSize(12).fillColor(MUTED).text(`/ 100 readiness - ${scoreBand(overall).label}${isPartial(sorted) ? " - Partial" : ""}`, 56 + numWidth + 8, top + 22, { lineBreak: false });
  doc.x = 56;
  doc.y = top + 56;
  body("Readiness shows how well the pages are prepared. It does not show whether AI assistants name or cite the business.", MUTED);
  doc.moveDown(0.5);
  for (const r of sorted) {
    doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text(t(`${NAME[r.audit.skill]}: ${r.score.overall === null ? "-" : Math.round(r.score.overall)} / 100`), { width });
    body(r.summary.headline, INK);
    const note = coverageNote(r);
    if (note) body(`${note}.`, MUTED, 9);
    doc.moveDown(0.4);
  }

  // Priorities
  rule();
  heading("Fix these first");
  const priorities = topPriorities(sorted);
  if (!priorities.length) body("Nothing urgent. Every check that ran passed.", MUTED);
  priorities.forEach((p, i) => {
    doc.font("Helvetica-Bold").fontSize(11).fillColor(p.severity === "critical" ? CRITICAL : INK).text(t(`${i + 1}. ${p.title}`), { width });
    body(`${NAME[p.skill].split(" · ")[0]} - ${SEVERITY_LABEL[p.severity]}${p.affected_count ? ` - ${p.affected_count} pages` : ""}`, MUTED, 9);
    if (p.impact) body(p.impact);
    if (p.recommendation) body(`What to do: ${p.recommendation}`);
    doc.moveDown(0.5);
  });

  // Every open issue per audit
  for (const r of sorted) {
    doc.addPage();
    heading(NAME[r.audit.skill], 18);
    body(`Score ${r.score.overall === null ? "-" : r.score.overall.toFixed(1)} / 100. ${r.summary.headline}`, MUTED);
    const open = r.findings.filter(isOpen);
    const byCat = new Map<string, Finding[]>();
    for (const f of open) byCat.set(f.category, [...(byCat.get(f.category) ?? []), f]);
    if (!open.length) { doc.moveDown(); body("No open issues in this audit."); }
    for (const [cat, list] of byCat) {
      doc.moveDown(0.8);
      heading(categoryLabel(cat), 13);
      for (const f of list) {
        doc.font("Helvetica-Bold").fontSize(10).fillColor(f.severity === "critical" ? CRITICAL : INK).text(t(`${f.title} (${SEVERITY_LABEL[f.severity]})`), { width });
        if (f.impact) body(f.impact);
        if (f.recommendation) body(`What to do: ${f.recommendation}`);
        if (f.affected_urls.length) body(`Pages: ${f.affected_urls.slice(0, 5).join(", ")}${f.affected_count > 5 ? ` and ${f.affected_count - 5} more` : ""}`, MUTED, 8);
        doc.moveDown(0.4);
      }
    }
    const passed = r.findings.filter((f) => f.status === "pass").length;
    const na = r.findings.filter((f) => f.status === "not_assessed").length;
    const marked = r.findings.filter((f) => f.mark);
    if (marked.length) { doc.moveDown(0.6); body(`Accepted or marked as a false alarm by the owner: ${marked.map((f) => f.title).join("; ")}.`, MUTED, 9); }
    doc.moveDown(0.6);
    body(`${passed} checks passed${na ? `; ${na} could not be checked in this run` : ""}.`, MUTED, 9);
  }

  doc.moveDown(1.5);
  body(DISCLAIMER, MUTED, 8);
  doc.end();
  return done;
}

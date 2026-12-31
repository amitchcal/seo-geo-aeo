import { SKILL_INFO } from "@/lib/runs";
import { SKILL_ORDER, type SkillName, type TrendPoint } from "@/lib/results";

const W = 260;
const H = 96;
const PAD = { l: 26, r: 34, t: 10, b: 20 };
const short = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** One small chart per audit, all on the same 0-100 scale, one colour, value named at the end. */
function Spark({ skill, points }: { skill: SkillName; points: TrendPoint[] }) {
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (points.length === 1 ? iw : (i / (points.length - 1)) * iw);
  const y = (v: number) => PAD.t + ih - (Math.max(0, Math.min(100, v)) / 100) * ih;
  const last = points[points.length - 1];
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.score).toFixed(1)}`).join(" ");
  const label = `${SKILL_INFO[skill].short} score over ${points.length} audits: ${points.map((p) => `${short(p.date)} ${Math.round(p.score)}`).join(", ")}`;
  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-medium">{SKILL_INFO[skill].short} <span className="font-normal text-ink-muted">· {SKILL_INFO[skill].name}</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 h-auto w-full" role="img" aria-label={label}>
        {[0, 50, 100].map((g) => (
          <g key={g}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(g)} y2={y(g)} stroke="var(--rule)" strokeWidth={1} />
            <text x={PAD.l - 6} y={y(g) + 3} textAnchor="end" fontSize={9} fill="var(--ink-muted)">{g}</text>
          </g>
        ))}
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {points.map((p, i) => (
          <g key={p.runLabel}>
            <circle cx={x(i)} cy={y(p.score)} r={i === points.length - 1 ? 4 : 3} fill="var(--accent)" stroke="var(--surface)" strokeWidth={2} />
            {/* larger invisible target so the hover tooltip is easy to hit */}
            <circle cx={x(i)} cy={y(p.score)} r={10} fill="transparent"><title>{`${p.runLabel} · ${short(p.date)}: ${Math.round(p.score)} / 100`}</title></circle>
          </g>
        ))}
        <text x={x(points.length - 1) + 8} y={y(last.score) + 4} fontSize={11} fontWeight={600} fill="var(--ink)">{Math.round(last.score)}</text>
        <text x={PAD.l} y={H - 4} fontSize={9} fill="var(--ink-muted)">{short(points[0].date)}</text>
        {points.length > 1 && <text x={W - PAD.r} y={H - 4} textAnchor="end" fontSize={9} fill="var(--ink-muted)">{short(last.date)}</text>}
      </svg>
    </figure>
  );
}

/** Score trend per audit. Shown once a site has two finished audits; the history table below is the data view. */
export function ScoreTrend({ trend }: { trend: Record<SkillName, TrendPoint[]> }) {
  const shown = SKILL_ORDER.filter((s) => trend[s].length >= 2);
  if (!shown.length) return null;
  return (
    <section className="mt-8 rounded-lg border border-rule bg-surface p-5">
      <h2 className="text-sm font-medium text-ink-muted">Readiness trend</h2>
      <p className="mt-1 text-sm text-ink-muted">40% of the AEO score is now the share of buyers’ questions your site answers. Older AEO scores did not count this, so do not compare them.</p>
      <div className="mt-3 grid gap-6 sm:grid-cols-3">
        {shown.map((s) => <Spark key={s} skill={s} points={trend[s]} />)}
      </div>
    </section>
  );
}

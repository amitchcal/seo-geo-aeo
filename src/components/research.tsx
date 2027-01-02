import type { ReactNode } from "react";
import { RUNS, visibility, type ResearchReport } from "@/lib/research";
import { CopyButton } from "@/components/results/copy-button";

const INTENT = { learn: "Learning", compare: "Comparing", buy: "Ready to buy" } as const;
const PRIORITY = { high: "High", medium: "Medium", low: "Low" } as const;

const Section = ({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) => (
  <section className="mt-12">
    <h2 className="text-2xl font-semibold">{title}</h2>
    {intro && <p className="mt-1 max-w-2xl text-sm text-ink-muted">{intro}</p>}
    <div className="mt-4">{children}</div>
  </section>
);

/** Only http(s) addresses become links; everything here came from public websites. */
const Out = ({ url, children }: { url: string; children: ReactNode }) =>
  /^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noreferrer nofollow" className="break-words text-accent underline underline-offset-4">{children}</a> : <>{children}</>;

export function briefText(r: ResearchReport): string {
  const b = r.brief;
  const list = (t: string, xs: string[]) => (xs.length ? `\n${t}:\n${xs.map((x) => `- ${x}`).join("\n")}` : "");
  return [
    `Write this page for ${r.inputs.brand} (${r.own.domain}).`, `\nTitle: ${b.title}`, `Meta description: ${b.meta_description}`, `Reader: ${b.audience}`,
    `\nOpen with this direct answer: ${b.direct_answer}`, `\nOutline:\n${b.outline.map((o) => `- ${o.heading}: ${o.covers}`).join("\n")}`,
    list("Questions to answer", b.questions), list("Facts the owner must supply (leave a TODO, never invent them)", b.facts_needed), list("Link to these pages", b.internal_links),
  ].join("\n");
}

export function ResearchView({ report: r, date }: { report: ResearchReport; date: string }) {
  const v = visibility(r);
  const unread = r.rivals.filter((x) => x.error);
  return (
    <>
      <Section title="In short" intro={`${date}. Assistant asked: ${r.assistant}. Market: ${r.inputs.market}.`}>
        <p className="max-w-3xl">{r.summary}</p>
      </Section>

      <Section title="Does the AI assistant name you?" intro={`${v.questions} buyer questions, each asked up to ${RUNS} times, to one assistant on one day. Your business is never named in the question. Answers vary, so compare over time rather than reading it as an exact score.`}>
        <p className="font-serif text-xl">Named in {v.named} of {v.answers} answers. {v.cited === null ? "Sources were not recorded in this test." : `Your website used as a source in ${v.cited}.`}</p>
        <div className="mt-4 rounded-lg border border-rule bg-surface">
          {r.prompts.map((p) => (
            <details key={p.question} className="border-t border-rule first:border-t-0">
              <summary className="flex cursor-pointer items-baseline justify-between gap-4 px-5 py-3 hover:bg-paper">
                <span className="font-medium">{p.question}</span>
                <span className="shrink-0 text-sm text-ink-muted">{p.runs ? `Named ${p.runs.named} of ${p.runs.answered}` : p.brandMentioned ? "Named" : "Not named"}</span>
              </summary>
              <div className="px-5 pb-5 text-sm">
                <p className="whitespace-pre-wrap">{p.answer}</p>
                {p.sources.length > 0 && <ul className="mt-3 space-y-1">{p.sources.map((s) => <li key={s.url}><Out url={s.url}>{s.title}</Out></li>)}</ul>}
              </div>
            </details>
          ))}
        </div>
        {r.domains.length > 0 && (
          <p className="mt-4 text-sm"><span className="font-medium">Websites it relied on: </span>{r.domains.map((d) => `${d.domain}${d.own ? " (you)" : ""} (${d.answers})`).join(", ")}</p>
        )}
      </Section>

      <Section title="Topics rivals cover and you don't">
        {unread.length > 0 && <p className="mb-3 text-sm text-ink-muted">Not compared: {unread.map((x) => `${x.domain} (${x.error})`).join(", ")}.</p>}
        {r.gaps.length === 0 ? <p className="text-ink-muted">{r.rivals.some((x) => x.pages.length) ? "No clear gaps on the pages we read." : "Add rival websites and run the research again to compare."}</p> : (
          <ul className="space-y-4">
            {r.gaps.map((g) => (
              <li key={g.topic} className="rounded-lg border border-rule bg-surface p-5 text-sm">
                <h3 className="text-base font-medium">{g.topic}</h3>
                <p className="mt-2">{g.why}</p>
                <p className="mt-2"><span className="font-medium">What to do: </span>{g.action}</p>
                <p className="mt-2">{g.rival_urls.map((u, i) => <span key={u}>{i > 0 && ", "}<Out url={u}>{u.replace(/^https?:\/\/(www\.)?/, "")}</Out></span>)}</p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="What to write next" intro="Ordered by usefulness, from the answers and gaps above. These are judgements, not search volumes.">
        <div className="overflow-x-auto rounded-lg border border-rule bg-surface">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-paper text-left text-ink-muted"><tr>{["Idea", "Answers", "Customer is", "Priority"].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-rule">
              {r.ideas.map((i) => (
                <tr key={i.title} className="align-top">
                  <td className="px-4 py-3"><span className="font-medium">{i.title}</span><br /><span className="text-ink-muted">{i.format}. {i.why}</span></td>
                  <td className="px-4 py-3">{i.question}</td>
                  <td className="px-4 py-3">{INTENT[i.intent]}</td>
                  <td className="px-4 py-3">{PRIORITY[i.priority]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Brief for the first page">
        <div className="space-y-4 rounded-lg border border-rule bg-surface p-6 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-4"><h3 className="text-xl font-semibold">{r.brief.title}</h3><CopyButton text={briefText(r)} label="Copy brief" /></div>
          <p className="text-ink-muted">{r.brief.meta_description}</p>
          <p><span className="font-medium">Reader: </span>{r.brief.audience}</p>
          <p><span className="font-medium">Open with: </span>{r.brief.direct_answer}</p>
          <ol className="list-decimal space-y-1 pl-5">{r.brief.outline.map((o) => <li key={o.heading}><span className="font-medium">{o.heading}</span>: {o.covers}</li>)}</ol>
          {r.brief.facts_needed.length > 0 && <div><p className="font-medium">Facts you need to supply</p><ul className="mt-1 list-disc pl-5">{r.brief.facts_needed.map((x) => <li key={x}>{x}</li>)}</ul></div>}
        </div>
      </Section>
    </>
  );
}

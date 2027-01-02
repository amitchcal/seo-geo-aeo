import { z } from "zod";
import type { Rpc } from "@/lib/db/rpc";
import { normalizeSiteUrl } from "@/lib/net/ssrf";

// Market research for one site: how often an AI assistant names it, what rivals cover
// that it doesn't, and what to write next. Types and pure functions; the work itself
// runs in src/worker/research.ts.

export const MAX_RIVALS = 3;

/** The standard visibility test: this many buyer questions, each asked this many times. */
export const QUESTIONS = 15;
export const RUNS = 3;

/** `questions` repeats an earlier test's questions, so two tests can be compared. */
export interface ResearchInputs { brand: string; offer: string; market: string; rivals: string[]; questions?: string[] }

export interface PromptResult {
  question: string;
  answer: string;
  brandMentioned: boolean;
  siteCited: boolean;
  sources: { url: string; title: string }[];
  /** Out of the times the question was answered. Missing in reports that asked once. */
  runs?: { answered: number; named: number; cited: number };
}
export interface SitePages { domain: string; pages: { url: string; title: string; h1: string; words: number }[]; error?: string }

export const ResearchPlan = z.object({
  /** Exactly what a buyer would ask an assistant; never names the brand. */
  questions: z.array(z.string()),
});

export const ResearchFindings = z.object({
  summary: z.string(),
  gaps: z.array(z.object({ topic: z.string(), rival_urls: z.array(z.string()), why: z.string(), action: z.string() })),
  ideas: z.array(z.object({
    title: z.string(), question: z.string(),
    intent: z.enum(["learn", "compare", "buy"]), format: z.string(), why: z.string(), priority: z.enum(["high", "medium", "low"]),
  })),
  brief: z.object({
    title: z.string(), meta_description: z.string(), audience: z.string(), direct_answer: z.string(),
    outline: z.array(z.object({ heading: z.string(), covers: z.string() })),
    questions: z.array(z.string()), facts_needed: z.array(z.string()), internal_links: z.array(z.string()),
  }),
});
export type ResearchFindings = z.infer<typeof ResearchFindings>;

export interface ResearchReport extends ResearchFindings {
  version: 1;
  inputs: ResearchInputs;
  assistant: string;
  prompts: PromptResult[];
  domains: { domain: string; answers: number; own: boolean }[];
  own: SitePages;
  rivals: SitePages[];
  /** Asked about the business by name: how often its own website was used as a source. */
  byName?: { answered: number; found: number };
}

/** Links written in an answer: [title](https://...). */
export const linksIn = (answer: string): { url: string; title: string }[] =>
  [...answer.matchAll(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g)].map((m) => ({ title: m[1], url: m[2] }));

/** Counts behind the Visibility panel. Shares of answers, never ranks and never part of a score.
 *  "cited" and "byName" are null when no answer came with any source: that is unmeasured, not zero. */
export function visibility(r: ResearchReport) {
  const runs = r.prompts.map((p) => p.runs ?? { answered: 1, named: p.brandMentioned ? 1 : 0, cited: p.siteCited ? 1 : 0 });
  const sum = (k: "answered" | "named" | "cited") => runs.reduce((n, x) => n + x[k], 0);
  const sourced = r.prompts.some((p) => p.sources.length > 0);
  return { questions: runs.length, answers: sum("answered"), named: sum("named"), cited: sourced ? sum("cited") : null, byName: (sourced && r.byName) || null };
}

export const domainOf = (url: string): string => {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
};

const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whole-word match, so "Acme" is not found inside "Acmeville". "Accel Pro" and "AccelPro" count as the same name. */
export function mentionsBrand(answer: string, brand: string, domain: string): boolean {
  if (answer.toLowerCase().includes(domain)) return true;
  const words = plain(brand).split(" ").filter(Boolean);
  if (!words.length) return false;
  return new RegExp(`(?:^| )${words.join(" ?")}(?: |$)`, "u").test(plain(answer));
}

/** Sites the assistant used as sources, by the number of answers that used them. */
export function citedDomains(prompts: PromptResult[], ownDomain: string): ResearchReport["domains"] {
  const n = new Map<string, number>();
  for (const p of prompts) for (const d of new Set(p.sources.map((s) => domainOf(s.url)).filter(Boolean))) n.set(d, (n.get(d) ?? 0) + 1);
  return [...n].map(([domain, answers]) => ({ domain, answers, own: domain === ownDomain }))
    .sort((a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain)).slice(0, 12);
}

export function parseResearchInputs(raw: { brand?: string; offer?: string; market?: string; rivals?: string }, ownHost: string):
  { ok: true; inputs: ResearchInputs } | { ok: false; message: string } {
  const text = (s: string | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const inputs = { brand: text(raw.brand, 80), offer: text(raw.offer, 300), market: text(raw.market, 80) };
  if (!inputs.brand) return { ok: false, message: "Enter the business name as customers write it." };
  if (!inputs.offer) return { ok: false, message: "Say in a few words what the business sells." };
  if (!inputs.market) return { ok: false, message: "Enter the country or city the customers are in." };
  const rivals: string[] = [];
  for (const r of (raw.rivals ?? "").split(/[\s,]+/).filter(Boolean)) {
    let u: URL;
    try { u = normalizeSiteUrl(r); } catch { return { ok: false, message: `"${r.slice(0, 80)}" doesn't look like a website address.` }; }
    if (domainOf(u.href) === ownHost.replace(/^www\./, "")) continue;
    if (!rivals.some((x) => domainOf(x) === domainOf(u.href))) rivals.push(u.href);
  }
  if (rivals.length > MAX_RIVALS) return { ok: false, message: `Enter up to ${MAX_RIVALS} rival websites.` };
  return { ok: true, inputs: { ...inputs, rivals } };
}

/** Reuses the last test's questions when the business, its offer and its market are unchanged. */
export function withEarlierQuestions(inputs: ResearchInputs, last?: ResearchReport): ResearchInputs {
  const same = last && (["brand", "offer", "market"] as const).every((k) => plain(last.inputs[k]) === plain(inputs[k]));
  return same && last.prompts.length >= QUESTIONS ? { ...inputs, questions: last.prompts.map((p) => p.question) } : inputs;
}

export async function startResearch(db: Rpc, o: { orgId: string; userId: string; siteId: string; inputs: ResearchInputs }) {
  const [r] = await db.call<{ ok: boolean; reason: string; research_id: string | null }>("start_research",
    { p_org: o.orgId, p_user: o.userId, p_site: o.siteId, p_inputs: o.inputs });
  return r.ok ? { ok: true as const, id: r.research_id! } : { ok: false as const, reason: r.reason };
}

export const RESEARCH_MESSAGES: Record<string, string> = {
  site_busy: "Research for this site is already running.",
  research_limit: "Ten reports were made in the last day. Please try again tomorrow.",
  enqueue_failed: "The research couldn't be queued. Please try again in a minute.",
  site_unreachable: "We couldn't read any page of this website.",
  assistant_failed: "The AI assistant couldn't complete the research. Please try again.",
  timed_out: "The research took too long and was stopped.",
};

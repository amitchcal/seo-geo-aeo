import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Rpc } from "@/lib/db/rpc";
import { citedDomains, domainOf, mentionsBrand, QUESTIONS, RUNS, type PromptResult, type ResearchFindings, type ResearchInputs, type ResearchReport, type SitePages } from "@/lib/research";
import { startEgressProxy, type EgressProxyOptions } from "./egress-proxy";
import { runPython, scriptEnvironment } from "./pipeline";

// One research report: read the site and its rivals, ask an assistant the questions buyers
// ask, then turn both into gaps, ideas and a brief. Whether the brand was named or cited is
// decided by code from the assistant's own answer, never by asking a model to judge it.

const PARALLEL = 5; // answers fetched side by side, to stay inside the assistant's rate limit
/** No new question is asked once this much is spent. The written findings cost a little more on top. */
const MAX_USD = 2;
const OWN_PAGES = 25;
const RIVAL_PAGES = 15;

export interface Assistant {
  name: string;
  plan(o: { inputs: ResearchInputs; own: SitePages; count: number }): Promise<string[]>;
  ask(question: string, market: string): Promise<{ answer: string; sources: { url: string; title: string }[] }>;
  findings(o: { inputs: ResearchInputs; own: SitePages; rivals: SitePages[]; prompts: PromptResult[] }): Promise<ResearchFindings>;
  /** USD spent so far, including failed calls. */
  cost(): number;
}

export class ResearchError extends Error {
  constructor(public code: "site_unreachable" | "assistant_failed", message: string) { super(message); }
}

export interface ResearchDeps { assistant: Assistant; proxyOptions?: EgressProxyOptions; skillsDir?: string; python?: string; delaySeconds?: number; maxUsd?: number }

async function readSite(url: string, max: number, proxyUrl: string, deps: ResearchDeps): Promise<SitePages> {
  const domain = domainOf(url);
  const dir = await mkdtemp(path.join(tmpdir(), "research-"));
  try {
    const script = path.join(deps.skillsDir ?? process.env.SKILLS_DIR ?? path.resolve(process.cwd(), "skills"), "shared", "scripts", "crawl.py");
    const r = await runPython(deps.python ?? process.env.AUDIT_PYTHON ?? "python3", script,
      ["--url", url, "--out", dir, "--max-pages", String(max), "--delay", String(deps.delaySeconds ?? 1)], scriptEnvironment(proxyUrl), 10 * 60_000);
    if (r.code !== 0) return { domain, pages: [], error: "could not be read" };
    const rows = (await readFile(path.join(dir, "pages.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const seen = new Set<string>();
    const pages = rows
      .filter((p) => p.status === 200 && p.title !== undefined && !p.wall && !seen.has(p.final_url) && seen.add(p.final_url))
      .map((p) => ({ url: p.final_url as string, title: String(p.title ?? "").slice(0, 200), h1: String(p.h1?.[0] ?? "").slice(0, 200), words: Number(p.word_count ?? 0) }));
    return pages.length ? { domain, pages } : { domain, pages: [], error: "blocked our reader or returned no pages" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs `fn` over the list, at most `size` at a time, keeping the order. */
async function pooled<T, R>(list: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i]); }
  }));
  return out;
}

export async function runResearch(siteUrl: string, inputs: ResearchInputs, deps: ResearchDeps): Promise<ResearchReport> {
  const proxy = await startEgressProxy(deps.proxyOptions);
  let own: SitePages, rivals: SitePages[];
  try {
    // Different sites, so reading them side by side stays polite to each one.
    [own, ...rivals] = await Promise.all([readSite(siteUrl, OWN_PAGES, proxy.url, deps), ...inputs.rivals.map((r) => readSite(r, RIVAL_PAGES, proxy.url, deps))]);
  } finally {
    await proxy.close();
  }
  if (!own.pages.length) throw new ResearchError("site_unreachable", "no readable page");

  const planned = inputs.questions?.length ? inputs.questions : await deps.assistant.plan({ inputs, own, count: QUESTIONS });
  // A question that names the brand would always "find" it, so it can't measure visibility.
  const questions = [...new Set(planned.map((q) => q.trim()).filter((q) => q && !mentionsBrand(q, inputs.brand, own.domain)))].slice(0, QUESTIONS);
  if (!questions.length) throw new ResearchError("assistant_failed", "no usable questions");

  // Answers change from one time to the next, so each question is asked several times.
  const nameQuestion = `What is ${inputs.brand} and what does it offer?`;
  // Round by round, so reaching the spending limit costs repeats rather than whole questions.
  const asks = Array.from({ length: RUNS }, () => [...questions, nameQuestion]).flat();
  let limited = false;
  const answers = await pooled(asks, PARALLEL, async (question) => {
    if (deps.assistant.cost() >= (deps.maxUsd ?? MAX_USD)) { limited = true; return null; }
    try {
      const { answer, sources } = await deps.assistant.ask(question, inputs.market);
      return { question, answer, sources, named: mentionsBrand(answer, inputs.brand, own.domain), cited: sources.some((s) => domainOf(s.url) === own.domain) };
    } catch (e) {
      if (e instanceof ResearchError) return null; // one lost answer is left out, not counted as "not named"
      throw e;
    }
  });
  const got = answers.filter((x) => x !== null);
  const prompts = questions.flatMap((question): PromptResult[] => {
    const mine = got.filter((x) => x.question === question);
    if (!mine.length) return [];
    const shown = mine.find((x) => x.named) ?? mine.find((x) => x.cited) ?? mine[0];
    const named = mine.filter((x) => x.named).length, cited = mine.filter((x) => x.cited).length;
    const sources = [...new Map(mine.flatMap((x) => x.sources).map((x) => [x.url, x])).values()];
    return [{ question, answer: shown.answer, sources, brandMentioned: named > 0, siteCited: cited > 0, runs: { answered: mine.length, named, cited } }];
  });
  // Too few answers would give a share that means nothing.
  if (prompts.reduce((n, p) => n + p.runs!.answered, 0) < (questions.length * (limited ? 1 : RUNS) * 2) / 3) throw new ResearchError("assistant_failed", "too many questions went unanswered");
  const about = got.filter((x) => x.question === nameQuestion);

  const found = await deps.assistant.findings({ inputs, own, rivals, prompts });
  // Links in the report may only point at pages we actually read.
  const rivalUrls = new Set(rivals.flatMap((r) => r.pages.map((p) => p.url)));
  const ownUrls = new Set(own.pages.map((p) => p.url));
  return {
    ...found,
    gaps: found.gaps.map((g) => ({ ...g, rival_urls: g.rival_urls.filter((u) => rivalUrls.has(u)) })).filter((g) => g.rival_urls.length),
    brief: { ...found.brief, internal_links: found.brief.internal_links.filter((u) => ownUrls.has(u)) },
    version: 1, inputs, assistant: deps.assistant.name, prompts, domains: citedDomains(prompts, own.domain), own, rivals,
    ...(about.length && { byName: { answered: about.length, found: about.filter((x) => x.cited).length } }),
  };
}

/** The background job: claim, run, save. A report is never retried, because each try spends model credit. */
export async function processResearch(db: Rpc, id: string, deps: ResearchDeps): Promise<{ status: "skipped" | "done" | "failed"; code?: string; detail?: string }> {
  const [row] = await db.call<{ site_url: string; inputs: ResearchInputs }>("claim_research", { p_id: id });
  if (!row) return { status: "skipped" };
  try {
    const report = await runResearch(row.site_url, row.inputs, deps);
    await db.call("finish_research", { p_id: id, p_report: report, p_error_code: null, p_cost: deps.assistant.cost() });
    return { status: "done" };
  } catch (e) {
    const code = e instanceof ResearchError ? e.code : "internal";
    await db.call("finish_research", { p_id: id, p_report: null, p_error_code: code, p_cost: deps.assistant.cost() });
    return { status: "failed", code, detail: e instanceof Error ? e.message.slice(0, 500) : String(e) };
  }
}

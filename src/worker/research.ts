import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Rpc } from "@/lib/db/rpc";
import { citedDomains, domainOf, mentionsBrand, type PromptResult, type ResearchFindings, type ResearchInputs, type ResearchReport, type SitePages } from "@/lib/research";
import { startEgressProxy, type EgressProxyOptions } from "./egress-proxy";
import { runPython, scriptEnvironment } from "./pipeline";

// One research report: read the site and its rivals, ask an assistant the questions buyers
// ask, then turn both into gaps, ideas and a brief. Whether the brand was named or cited is
// decided by code from the assistant's own answer, never by asking a model to judge it.

export const QUESTIONS = 5;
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

export interface ResearchDeps { assistant: Assistant; proxyOptions?: EgressProxyOptions; skillsDir?: string; python?: string; delaySeconds?: number }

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

  const planned = await deps.assistant.plan({ inputs, own, count: QUESTIONS });
  // A question that names the brand would always "find" it, so it can't measure visibility.
  const questions = [...new Set(planned.map((q) => q.trim()).filter((q) => q && !mentionsBrand(q, inputs.brand, own.domain)))].slice(0, QUESTIONS);
  if (!questions.length) throw new ResearchError("assistant_failed", "no usable questions");

  const prompts = await Promise.all(questions.map(async (question): Promise<PromptResult> => {
    const { answer, sources } = await deps.assistant.ask(question, inputs.market);
    return { question, answer, sources, brandMentioned: mentionsBrand(answer, inputs.brand, own.domain), siteCited: sources.some((s) => domainOf(s.url) === own.domain) };
  }));

  const found = await deps.assistant.findings({ inputs, own, rivals, prompts });
  // Links in the report may only point at pages we actually read.
  const rivalUrls = new Set(rivals.flatMap((r) => r.pages.map((p) => p.url)));
  const ownUrls = new Set(own.pages.map((p) => p.url));
  return {
    ...found,
    gaps: found.gaps.map((g) => ({ ...g, rival_urls: g.rival_urls.filter((u) => rivalUrls.has(u)) })).filter((g) => g.rival_urls.length),
    brief: { ...found.brief, internal_links: found.brief.internal_links.filter((u) => ownUrls.has(u)) },
    version: 1, inputs, assistant: deps.assistant.name, prompts, domains: citedDomains(prompts, own.domain), own, rivals,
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

import type Anthropic from "@anthropic-ai/sdk";
import { claudeAssistant } from "@/worker/claude-assistant";
import { costOfRequest } from "@/worker/pricing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { days, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { startFixtureSite } from "./helpers/fixture-site";
import { addSite } from "@/lib/sites";
import { isBlockedAddress } from "@/lib/net/ssrf";
import { citedDomains, linksIn, mentionsBrand, parseResearchInputs, startResearch, visibility, withEarlierQuestions, type ResearchInputs, type ResearchReport } from "@/lib/research";
import { processResearch, ResearchError, type Assistant } from "@/worker/research";
import { searchTeam } from "@/lib/team";

let site: Awaited<ReturnType<typeof startFixtureSite>>;
beforeAll(async () => { site = await startFixtureSite(); });
afterAll(async () => { site.server.close(); await pool.end(); });

const proxyOptions = () => ({
  resolve: async (h: string) => (h.endsWith(".test") ? ["127.0.0.1"] : ["10.0.0.8"]),
  isBlocked: (ip: string) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
  dialPort: () => site.port,
});
const inputs: ResearchInputs = { brand: "Sample Studio", offer: "web design", market: "Kolkata", rivals: ["http://rival.test/", "http://hidden.example/"] };

const assistant = (tweak: Partial<Assistant> = {}): Assistant => ({
  name: "Test assistant",
  cost: () => 0.42,
  plan: async () => ["Who designs websites in Kolkata?", "Is Sample Studio good?", "How do I choose a web designer?"],
  ask: async (q) => q.startsWith("Who")
    ? { answer: "Try Sample  Studio or others.", sources: [{ url: "https://www.public.test/services", title: "S" }, { url: "https://list.example/a", title: "L" }] }
    : { answer: "Look at past work.", sources: [{ url: "https://list.example/b", title: "L" }] },
  findings: async ({ own, rivals }) => ({
    summary: "Named once.",
    gaps: [{ topic: "FAQ", rival_urls: [rivals[0].pages[0].url, "https://made-up.example/x"], why: "w", action: "a" }, { topic: "Invented", rival_urls: ["https://made-up.example/y"], why: "w", action: "a" }],
    ideas: [{ title: "T", question: "Q", intent: "buy", format: "Guide", why: "w", priority: "high" }],
    brief: { title: "T", meta_description: "m", audience: "a", direct_answer: "d", outline: [], questions: [], facts_needed: [], internal_links: [own.pages[0].url, "https://made-up.example/z"] },
  }),
  ...tweak,
});

async function newResearch() {
  const w = await newWorkspace();
  await setPlan(w.org, "growth", "active", days(-1), null);
  const s = await addSite(rpc, { orgId: w.org, userId: w.user, url: "http://public.test/", checkReachable: false, resolve: async () => ["93.184.216.34"] });
  if (!s.ok) throw new Error(s.message);
  const start = () => startResearch(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, inputs });
  const r = await start();
  if (!r.ok) throw new Error(r.reason);
  return { ...w, start, id: r.id };
}
const row = async (id: string) => (await pool.query("select * from research_reports where id = $1", [id])).rows[0];
const deps = (a: Assistant) => ({ assistant: a, proxyOptions: proxyOptions(), delaySeconds: 0.5 });

describe("sources behind an answer", () => {
  const client = (reply: object, seen: object[]) => ({ beta: { messages: { stream: (p: object) => { seen.push(p); return { finalMessage: async () => reply }; } } } }) as unknown as Anthropic;
  const usage = { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 2 } };

  it("keeps cited pages and links written in the answer, and searches directly so citations come back", async () => {
    const seen: { model?: string; fallbacks?: string; tools?: { allowed_callers?: string[]; max_uses?: number }[] }[] = [];
    const a = claudeAssistant({ client: client({ stop_reason: "end_turn", usage, content: [
      { type: "text", text: "Try [Us](https://www.public.test/a) ", citations: [{ type: "web_search_result_location", url: "https://list.example/a", title: "L" }] },
      { type: "text", text: "or [L again](https://list.example/a).", citations: null },
    ] }, seen) });
    expect((await a.ask("Who?", "India")).sources).toEqual([{ url: "https://list.example/a", title: "L" }, { url: "https://www.public.test/a", title: "Us" }]);
    expect(seen[0]).toMatchObject({ model: "claude-haiku-5-5", tools: [{ allowed_callers: ["direct"], max_uses: 2 }] });
    expect(seen[0].fallbacks).toBeUndefined(); // not offered for Haiku
    expect(a.name).toBe("Claude Haiku 5.5 with web search");
    expect(a.usage()).toMatchObject({ input_tokens: 1000, output_tokens: 100, searches: 2 });
    expect(a.cost()).toBeCloseTo(0.0202, 6) // two searches at US$0.01, then 1,100 cheap tokens;
  });

  it("charges the higher Haiku price only for prompts over 100,000 tokens", () => {
    const u = { input_tokens: 100_000, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
    expect(costOfRequest("claude-haiku-5-5", u)).toBeCloseTo(0.01, 6);
    expect(costOfRequest("claude-haiku-5-5", { ...u, input_tokens: 200_000 })).toBeCloseTo(0.1, 6);
    expect(costOfRequest("claude-opus-5-6", u)).toBeCloseTo(0.4, 6);
  });

  it("reports sources as not measured, never as zero, when no answer came with any", () => {
    const p = { question: "Q", answer: "A", brandMentioned: false, siteCited: false, sources: [], runs: { answered: 3, named: 0, cited: 0 } };
    const r = { prompts: [p], byName: { answered: 3, found: 0 } } as unknown as ResearchReport;
    expect(visibility(r)).toMatchObject({ answers: 3, named: 0, cited: null, byName: null });
    expect(linksIn("none (https://x.example)")).toEqual([]);
  });
});

describe("market research", () => {
  it("reads the sites, measures the answers in code and keeps only addresses it read", async () => {
    const { id } = await newResearch();
    expect(await processResearch(rpc, id, deps(assistant()))).toEqual({ status: "done" });
    const saved = await row(id);
    const r = saved.report as ResearchReport;
    expect(Number(saved.usd_cost)).toBe(0.42);
    expect(r.prompts.map((p) => p.question)).toEqual(["Who designs websites in Kolkata?", "How do I choose a web designer?"]); // brand question dropped
    expect(r.prompts[0]).toMatchObject({ brandMentioned: true, siteCited: true });
    expect(r.prompts[1]).toMatchObject({ brandMentioned: false, siteCited: false });
    expect(r.prompts[0].runs).toEqual({ answered: 3, named: 3, cited: 3 });
    expect(visibility(r)).toEqual({ questions: 2, answers: 6, named: 3, cited: 3, byName: { answered: 3, found: 0 } });
    expect(r.domains[0]).toEqual({ domain: "list.example", answers: 2, own: false });
    expect(r.gaps).toHaveLength(1);
    expect(r.gaps[0].rival_urls).toHaveLength(1);
    expect(r.brief.internal_links).toHaveLength(1);
    expect(r.rivals[1]).toMatchObject({ domain: "hidden.example", pages: [], error: expect.any(String) }); // private address refused
    expect(await processResearch(rpc, id, deps(assistant()))).toEqual({ status: "skipped" });
    expect(searchTeam(null, r).find((m) => m.name === "AI watcher")!.note).toContain("Named in 3 of 6");
  }, 60_000);

  it("allows one report at a time, and records a failure with what it cost", async () => {
    const { id, start } = await newResearch();
    expect(await start()).toEqual({ ok: false, reason: "site_busy" });
    const res = await processResearch(rpc, id, deps(assistant({ ask: async () => { throw new ResearchError("assistant_failed", "x"); } })));
    expect(res).toMatchObject({ status: "failed", code: "assistant_failed" });
    expect(await row(id)).toMatchObject({ status: "failed", error_code: "assistant_failed", usd_cost: "0.4200" });
    expect(await start()).toMatchObject({ ok: true });
  }, 60_000);

  it("stops asking at the spending limit, keeping every question with fewer repeats", async () => {
    const { id } = await newResearch();
    let asked = 0;
    const a = assistant({ cost: () => asked, ask: async () => { asked++; return { answer: "None.", sources: [] }; } });
    // Two buyer questions and the by-name one: one full round, plus at most the few already started.
    expect(await processResearch(rpc, id, { ...deps(a), maxUsd: 3 })).toEqual({ status: "done" });
    expect(asked).toBeLessThan(9);
    const r = (await row(id)).report as ResearchReport;
    expect(r.prompts).toHaveLength(2);
    expect(r.prompts.every((p) => p.runs!.answered >= 1 && p.runs!.answered < 3)).toBe(true);
  }, 60_000);

  it("repeats earlier questions, leaves lost answers out of the count and fails when too many are lost", async () => {
    const { id } = await newResearch();
    await pool.query("update research_reports set inputs = inputs || $2 where id = $1", [id, { questions: ["Kept question?"] }]);
    let n = 0;
    const flaky = assistant({ plan: async () => { throw new Error("must not plan again"); }, ask: async (q) => { if (q.startsWith("Kept") && n++ === 0) throw new ResearchError("assistant_failed", "x"); return { answer: "None.", sources: [] }; } });
    expect(await processResearch(rpc, id, deps(flaky))).toEqual({ status: "done" });
    const r = (await row(id)).report as ResearchReport;
    expect(r.prompts.map((p) => [p.question, p.runs])).toEqual([["Kept question?", { answered: 2, named: 0, cited: 0 }]]);
    const full = { ...r, prompts: Array.from({ length: 15 }, (_, i) => ({ ...r.prompts[0], question: `Q${i}` })) };
    expect(withEarlierQuestions(inputs, full).questions).toHaveLength(15);
    expect(withEarlierQuestions({ ...inputs, market: "Delhi" }, full).questions).toBeUndefined();
  }, 60_000);

  it("stops at ten reports a day", async () => {
    const { id, org, start } = await newResearch();
    await pool.query("update research_reports set status = 'done' where id = $1", [id]);
    await pool.query("insert into research_reports(org_id, site_id, status, inputs) select org_id, site_id, 'done', inputs from research_reports, generate_series(1, 9) where org_id = $1", [org]);
    expect(await start()).toEqual({ ok: false, reason: "research_limit" });
  });

  it("only the service role can start or save research", async () => {
    const c = await pool.connect();
    try {
      await c.query("set role authenticated");
      await expect(c.query("select * from audit.claim_research(gen_random_uuid())")).rejects.toThrow(/permission denied/);
      await expect(c.query("insert into audit.research_reports(org_id, site_id, inputs) values (gen_random_uuid(), gen_random_uuid(), '{}')")).rejects.toThrow(/permission denied/);
    } finally { await c.query("reset role"); c.release(); }
  });
});

describe("research helpers", () => {
  it("matches the brand as a whole name", () => {
    expect(mentionsBrand("I'd pick **AccelPro** first", "Accel Pro", "accelpro.academy")).toBe(true);
    expect(mentionsBrand("Acmeville is nice", "Acme", "acme.com")).toBe(false);
    expect(mentionsBrand("See acme.com.", "The Acme Company", "acme.com")).toBe(true);
    expect(mentionsBrand("ভিভিধা এন্টারপ্রাইজ ভালো", "ভিভিধা এন্টারপ্রাইজ", "x.com")).toBe(true);
  });
  it("cleans the form and refuses private addresses", () => {
    const base = { brand: "A", offer: "b", market: "India" };
    expect(parseResearchInputs({ ...base, rivals: "one.com, https://www.one.com two.com me.com" }, "www.me.com")).toMatchObject({ ok: true, inputs: { rivals: ["https://one.com/", "https://two.com/"] } });
    expect(parseResearchInputs({ ...base, rivals: "http://127.0.0.1" }, "me.com").ok).toBe(false);
    expect(parseResearchInputs({ ...base, rivals: "a.com b.com c.com d.com" }, "me.com").ok).toBe(false);
  });
  it("counts each website once per answer", () => {
    const p = (urls: string[]) => ({ question: "", answer: "", brandMentioned: false, siteCited: false, sources: urls.map((url) => ({ url, title: "" })) });
    expect(citedDomains([p(["https://a.com/1", "https://www.a.com/2"]), p(["https://me.com"])], "me.com")).toEqual([{ domain: "a.com", answers: 1, own: false }, { domain: "me.com", answers: 1, own: true }]);
  });
});

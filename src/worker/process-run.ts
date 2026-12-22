import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Rpc } from "@/lib/db/rpc";
import { startEgressProxy, type EgressProxyOptions } from "./egress-proxy";
import { PipelineError, runPipeline, SKILL_KEY, type PipelineDeps, type SkillKey } from "./pipeline";
import type { Reviewer } from "./reviewer";

// One background job = one audit run. Called by the queue task with the run id only;
// everything else (site, skills, page cap) is read from the database row that
// start_run wrote, so nothing in the job payload can raise a limit.

export interface ProcessRunDeps {
  reviewer: Reviewer;
  /** True on the queue's last retry: failures are then recorded and the credit returned. */
  finalAttempt: boolean;
  /** Tests pass resolver hooks; production uses system DNS. */
  proxyOptions?: EgressProxyOptions;
  pipeline?: Partial<Pick<PipelineDeps, "skillsDir" | "python" | "signal">>;
  /** Extra env for the audit scripts (PSI_API_KEY only). */
  scriptEnv?: Record<string, string>;
  delaySeconds?: number;
  skipNetworkExtras?: boolean;
}

export type ProcessRunResult =
  | { status: "skipped" }
  | { status: "done"; usdCost: number }
  | { status: "failed"; code: string; detail?: string }
  | { status: "retry"; code: string; detail?: string };

async function skillVersions(skillsDir: string): Promise<Record<string, string>> {
  try {
    const txt = await readFile(path.join(skillsDir, "VERSIONS"), "utf8");
    return Object.fromEntries(txt.split("\n").filter(Boolean).map((l) => l.trim().split(/\s+/) as [string, string]));
  } catch {
    return {};
  }
}

export async function processRun(db: Rpc, runId: string, deps: ProcessRunDeps): Promise<ProcessRunResult> {
  const [run] = await db.call<{ run_id: string; site_url: string; run_label: string; skills: string[]; plan_snapshot: { pages_per_run?: number } }>(
    "claim_run", { p_run: runId },
  );
  if (!run) return { status: "skipped" };

  const skillsDir = deps.pipeline?.skillsDir ?? process.env.SKILLS_DIR ?? path.resolve(process.cwd(), "skills");
  const skills = run.skills.map((s) => SKILL_KEY[s]).filter(Boolean) as SkillKey[];
  const previous: Partial<Record<SkillKey, unknown>> = {};
  for (const b of await db.call<{ skill: string; report: unknown }>("run_baseline_reports", { p_run: runId })) {
    const k = SKILL_KEY[b.skill];
    if (k) previous[k] = b.report;
  }

  const proxy = await startEgressProxy(deps.proxyOptions);
  try {
    const out = await runPipeline(
      {
        url: run.site_url,
        skills,
        runLabel: run.run_label,
        maxPages: Math.max(1, Math.min(run.plan_snapshot.pages_per_run ?? 25, 1000)),
        previous,
        delaySeconds: deps.delaySeconds,
        skipNetworkExtras: deps.skipNetworkExtras,
      },
      {
        ...deps.pipeline,
        scriptEnv: deps.scriptEnv,
        reviewer: deps.reviewer,
        proxyUrl: proxy.url,
        skillsDir,
        onStage: async (stage, message, pct) => { await db.call("set_run_stage", { p_run: runId, p_stage: stage, p_message: message, p_pct: pct }); },
      },
    );
    await db.call("set_run_stage", { p_run: runId, p_stage: "saving", p_message: "Saving your results", p_pct: 95 });
    await db.call("save_run_results", {
      p_run: runId,
      p_reports: out.reports,
      p_pages: out.pagesCrawled,
      p_usage: { ...out.usage, crawl_ms: out.crawlMs },
      p_skill_versions: await skillVersions(skillsDir),
    });
    await db.call("finish_run", { p_run: runId, p_ok: true, p_error_code: null });
    return { status: "done", usdCost: out.usage.usd_cost };
  } catch (e) {
    const code = e instanceof PipelineError ? e.code : "internal";
    const retryable = e instanceof PipelineError ? e.retryable : true;
    // detail is for logs only; customers see RUN_FAILURE_MESSAGES[code].
    const detail = e instanceof Error ? e.message.slice(0, 500) : String(e);
    if (retryable && !deps.finalAttempt) return { status: "retry", code, detail };
    await db.call("finish_run", { p_run: runId, p_ok: false, p_error_code: code });
    return { status: "failed", code, detail };
  } finally {
    await proxy.close();
  }
}

export { RUN_FAILURE_MESSAGES } from "@/lib/run-messages";

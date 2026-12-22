import path from "node:path";
import { startFixtureSite } from "./fixture-site";
import { isBlockedAddress } from "@/lib/net/ssrf";
import { startEgressProxy } from "@/worker/egress-proxy";
import { runPipeline, type SkillKey } from "@/worker/pipeline";
import type { Reviewer } from "@/worker/reviewer";
import type { Report } from "@/lib/results";

export const SKILLS_DIR = path.resolve(__dirname, "..", "..", "skills");

/** Simulated reviewer that writes plain texts and fix details for every open finding. */
export const plainReviewer: Reviewer = {
  async review(req) {
    return {
      model: "claude-opus-5-6",
      usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
      output: {
        headline: "Search engines can read most pages; a few page details need attention.",
        edits: req.mustReview.map((m) => {
          const f = (req.findings as { id: string; status: "fail" | "warn" | "pass" | "not_assessed"; severity: "low" }[]).find((x) => x.id === m.id)!;
          const open = f.status === "fail" || f.status === "warn";
          return {
            id: m.id, status: f.status, severity: open && (f.severity as string) === "none" ? "low" : f.severity, confidence: "medium",
            impact: open ? "This weakens how clearly the page can be read and described." : null,
            recommendation: open ? "Add the missing element to the shared page template." : null,
            fix: open ? { files: ["app/layout.tsx"], effort: "S", risky: false, needs_human_decision: false } : null,
          };
        }),
      },
    };
  },
};

/** Real reports for the local sample site (crawled through the egress proxy). */
export async function sampleReports(skills: SkillKey[] = ["seo", "aeo", "geo"]): Promise<Report[]> {
  const site = await startFixtureSite();
  const proxy = await startEgressProxy({
    resolve: async (h) => (h === "public.test" ? ["127.0.0.1"] : ["10.0.0.1"]),
    isBlocked: (ip) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
    dialPort: () => site.port,
  });
  try {
    const out = await runPipeline(
      { url: "http://public.test/", skills, runLabel: "run-001", maxPages: 10, delaySeconds: 0.5, skipNetworkExtras: true },
      { reviewer: plainReviewer, proxyUrl: proxy.url, skillsDir: SKILLS_DIR },
    );
    return out.reports as unknown as Report[];
  } finally {
    await proxy.close();
    site.server.close();
  }
}

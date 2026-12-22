import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { ReviewError, ReviewOutput, type ReviewRequest, type ReviewResponse, type Reviewer } from "./reviewer";

// Claude Messages API reviewer. The skill's own SKILL.md (plus scoring.md) is the system
// prompt, cached so the second and third skill of a run and any repair round read it cheaply.
// Model: AUDIT_REVIEW_MODEL, default claude-opus-5-6 (needs 30-day data retention on the
// Anthropic account; set claude-opus-5-5 under zero data retention).

const FRAMING = `You are reviewing a draft website audit inside a web app. The crawl and the mechanical checks are already done by fixed scripts.
Your job, for ONLY the finding ids listed under "must_review":
- Decide status, severity and confidence from the evidence given. Change a mechanical status only when its evidence is clearly wrong.
- A not_assessed finding stays not_assessed: no new evidence exists. Never mark anything pass without evidence.
- For fail/warn: write "impact" (why it matters, in eligibility-and-signals language, no ranking or citation promises) and "recommendation" (a concrete fix a developer can act on). Replace every DRAFT text.
- For fail/warn set "fix": files (from the repo facts when given, otherwise an empty list), effort S/M/L, risky (deletes pages, changes URLs, adds redirects, edits robots.txt or changes visible copy), needs_human_decision.
- For pass/not_assessed set impact, recommendation and fix to null.
- Write "headline": one or two plain sentences a non-technical business owner understands. No jargon, no guarantees.
Return one edit per must_review id. Readers are business owners, so write plainly.`;

export interface ClaudeReviewerOptions {
  client?: Anthropic;
  model?: string;
  effort?: "low" | "medium" | "high";
}

export function claudeReviewer(opts: ClaudeReviewerOptions = {}): Reviewer {
  const client = opts.client ?? new Anthropic(); // reads ANTHROPIC_API_KEY
  const model = opts.model ?? process.env.AUDIT_REVIEW_MODEL ?? "claude-opus-5-6";
  const format = zodOutputFormat(ReviewOutput);

  return {
    async review(req: ReviewRequest): Promise<ReviewResponse> {
      const user = [
        `Skill: ${req.skill}`,
        `must_review:\n${JSON.stringify(req.mustReview, null, 1)}`,
        `Draft findings to review (with evidence):\n${JSON.stringify(req.findings)}`,
        `Run facts and signals:\n${req.context}`,
        req.errors?.length ? `Your previous answer was rejected by the validator. Fix these:\n- ${req.errors.join("\n- ")}` : "",
      ].filter(Boolean).join("\n\n");

      let msg;
      try {
        msg = await client.beta.messages
          .stream({
            model,
            max_tokens: 32000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            thinking: { type: "adaptive" },
            output_config: { effort: opts.effort ?? "medium", format },
            system: [
              { type: "text", text: FRAMING },
              { type: "text", text: req.instructions, cache_control: { type: "ephemeral" } },
            ],
            messages: [{ role: "user", content: user }],
          })
          .finalMessage();
      } catch (e) {
        if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError || e instanceof Anthropic.APIConnectionError) {
          throw new ReviewError("api_error", e.message, true);
        }
        if (e instanceof Anthropic.APIError) throw new ReviewError("api_error", e.message, false);
        throw e;
      }

      const usage = {
        input_tokens: msg.usage.input_tokens ?? 0,
        output_tokens: msg.usage.output_tokens ?? 0,
        cache_read_tokens: msg.usage.cache_read_input_tokens ?? 0,
        cache_write_tokens: msg.usage.cache_creation_input_tokens ?? 0,
      };
      if (msg.stop_reason === "refusal") throw new ReviewError("refused", "The reviewer declined this request.");
      if (msg.stop_reason !== "end_turn") {
        throw Object.assign(new ReviewError("invalid_output", `review stopped: ${msg.stop_reason}`, true), { usage });
      }
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      let parsed;
      try {
        parsed = ReviewOutput.safeParse(JSON.parse(text));
      } catch {
        parsed = null;
      }
      if (!parsed?.success) throw Object.assign(new ReviewError("invalid_output", "review output did not match the schema", true), { usage });
      return { output: parsed.data, usage, model: msg.model ?? model };
    },
  };
}

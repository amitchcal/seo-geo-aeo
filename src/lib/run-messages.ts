/** Plain explanations for a failed run, each with a next step. Credits are always returned on failure. */
export const RUN_FAILURE_MESSAGES: Record<string, string> = {
  site_unreachable: "We couldn't load any pages from your site. Check it opens in a browser and isn't behind a login, then run the audit again. This run didn't use an audit from your plan.",
  crawl_failed: "Reading your site stopped unexpectedly. Please run the audit again. This run didn't use an audit from your plan.",
  draft_failed: "We hit a problem while checking your pages. Please run the audit again; if it happens twice, contact us. This run didn't use an audit from your plan.",
  review_failed: "The analysis step couldn't finish. Please try again in a few minutes. This run didn't use an audit from your plan.",
  invalid_result: "The results didn't pass our quality checks, so we didn't save them. Please run the audit again. This run didn't use an audit from your plan.",
  enqueue_failed: "We couldn't start the audit just now. Please try again in a minute. This run didn't use an audit from your plan.",
  cancelled: "This audit was stopped before it finished. This run didn't use an audit from your plan.",
  internal: "Something went wrong on our side. Please try again; if it keeps happening, contact us. This run didn't use an audit from your plan.",
};

export function runFailureMessage(code: string | null | undefined): string {
  return RUN_FAILURE_MESSAGES[code ?? "internal"] ?? RUN_FAILURE_MESSAGES.internal;
}

import { z } from "zod";

// Reviews from different visitor types: Claude looks at the screenshots and page text as each
// of four visitors. Opinions from one AI reader, never presented as real visitors.

export const VISITORS = {
  new_here: { name: "First-time visitor", who: "Has never heard of the business, arrived from a search result, and gives the page ten seconds to explain itself." },
  ready_to_buy: { name: "Ready to buy, on a phone", who: "Already wants this kind of service, is on a phone with one hand free, and wants the price and the next step quickly." },
  careful: { name: "Careful comparer", who: "Has three other tabs open, distrusts big claims, and looks for proof, prices, terms and who is behind the business." },
  hard_to_read: { name: "Finds screens hard to read", who: "Older eyes and low confidence with websites. Needs large clear text, strong contrast and plain words." },
} as const;
export type VisitorKey = keyof typeof VISITORS;
const KEYS = Object.keys(VISITORS) as [VisitorKey, ...VisitorKey[]];

export const VisitorReport = z.object({
  summary: z.string(),
  reviews: z.array(z.object({
    visitor: z.enum(KEYS),
    outcome: z.enum(["stays", "unsure", "leaves"]),
    impression: z.string(),
    works: z.array(z.string()),
    /** page: the number of the page it was seen on, as given in the prompt. */
    problems: z.array(z.object({ page: z.number().int(), issue: z.string(), change: z.string() })),
  })),
});
export type VisitorReport = z.infer<typeof VisitorReport>;
/** As saved: page numbers replaced by the addresses that were shown. */
export interface SavedVisitorReport extends Omit<VisitorReport, "reviews"> {
  pages: string[];
  reviews: (Omit<VisitorReport["reviews"][number], "problems"> & { problems: { url: string; issue: string; change: string }[] })[];
}

export const OUTCOME_LABEL = { stays: "Would stay", unsure: "Not sure", leaves: "Would leave" } as const;

/** Every visitor exactly once, in our order, and only pages that were shown. Null when one is missing. */
export function tidyReport(r: VisitorReport, pages: string[]): SavedVisitorReport | null {
  const reviews = KEYS.map((k) => r.reviews.find((x) => x.visitor === k));
  if (reviews.some((x) => !x)) return null;
  return {
    summary: r.summary, pages,
    reviews: reviews.map((x) => ({ ...x!, problems: x!.problems.flatMap((p) => (pages[p.page - 1] ? [{ url: pages[p.page - 1], issue: p.issue, change: p.change }] : [])) })),
  };
}

export const VISITOR_MESSAGES: Record<string, string> = {
  busy: "A visitor review of this audit is already running.",
  daily_limit: "Ten visitor reviews were made in the last day. Please try again tomorrow.",
  unknown_run: "We couldn't find finished results for this audit.",
  enqueue_failed: "The review couldn't be started. Please try again in a minute.",
  no_screens: "We couldn't take screenshots of this website, so there was nothing to review and no Claude credit was used. Its host may be blocking automated browsers.",
  assistant_failed: "The AI reviewer couldn't finish. Please try again.",
  timed_out: "The review took too long and was stopped.",
};

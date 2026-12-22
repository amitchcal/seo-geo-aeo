import { SUPPORT_EMAIL } from "@/lib/config";

// Customer-facing copy for every entitlement outcome. Each message names what
// happened and the next step, so a limit is never a dead end (LE-01..LE-08).
// There is no checkout in this module: "more" means a license key, or a request
// to the account owner / parent product.

export interface LimitMessage {
  title: string;
  body: string;
  action: { label: string; href: string };
}

const fmtDate = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : "the start of next month";

const more = { label: "Get more audits", href: "/settings/plan" };
const contact = { label: "Contact us", href: `mailto:${SUPPORT_EMAIL}` };

export function messageFor(
  reason: string,
  ctx: { planName?: string; used?: number; limit?: number; resetsAt?: string | null } = {},
): LimitMessage {
  const plan = ctx.planName ?? "current";
  switch (reason) {
    case "limit_reached":
      return {
        title: "You've used all your audits for this month",
        body: `You've run ${ctx.used ?? ctx.limit} of ${ctx.limit} audits on your ${plan} plan. They reset on ${fmtDate(ctx.resetsAt ?? null)}, or you can add more now.`,
        action: more,
      };
    case "site_limit":
      return {
        title: "Your plan's site limit is reached",
        body: `Your ${plan} plan includes ${ctx.limit} site${ctx.limit === 1 ? "" : "s"}. Move to a larger plan, or remove a site you no longer need.`,
        action: more,
      };
    case "seat_limit":
      return {
        title: "All seats are in use",
        body: `Your ${plan} plan includes ${ctx.limit} seat${ctx.limit === 1 ? "" : "s"}. Move to a larger plan to invite more people.`,
        action: more,
      };
    case "concurrency":
      return {
        title: "An audit is already running",
        body: "You can start the next one as soon as it finishes. We'll keep its progress on screen.",
        action: { label: "View running audit", href: "/sites" },
      };
    case "trial_ended":
      return {
        title: "Your free trial has ended",
        body: "Your reports are still here to read. Apply a license key or ask us for a plan to run new audits.",
        action: more,
      };
    case "suspended":
      return {
        title: "This workspace is paused",
        body: "Your reports are still here to read. New audits are paused on your account; contact us to resume.",
        action: contact,
      };
    case "expired":
      return {
        title: "Your plan has ended",
        body: "Your reports are still here to read. Apply a new license key or contact us to continue.",
        action: more,
      };
    case "rate_limited":
      return {
        title: "Too many requests in a short time",
        body: "Please wait a few minutes and try again.",
        action: { label: "Back to your sites", href: "/sites" },
      };
    case "enqueue_failed":
      return {
        title: "We couldn't start the audit just now",
        body: "Please try again in a minute. This didn't use an audit from your plan.",
        action: { label: "Back to your sites", href: "/sites" },
      };
    case "no_plan":
    default:
      return {
        title: "No active plan on this workspace",
        body: "Apply a license key, or contact us, to start running audits.",
        action: more,
      };
  }
}

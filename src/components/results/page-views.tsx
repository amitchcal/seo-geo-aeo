import { AutoRefresh } from "./auto-refresh";
import { VisitorForm } from "./visitor-form";
import { Notice } from "@/components/ui";
import { OUTCOME_LABEL, VISITOR_MESSAGES, VISITORS, type SavedVisitorReport } from "@/lib/visitors";

interface Shot { position: number; device: string; url: string }
interface Review { status: string; error_code: string | null; report: unknown }

const short = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

/** Screenshots of the first screen, and how four kinds of visitor would react to them. */
export function PageViews({ runId, screens, reviews, date }: { runId: string; screens: Shot[]; reviews: Review[]; date: string | null }) {
  const pages = [...new Set(screens.map((s) => s.url))];
  const busy = ["queued", "running"].includes(reviews[0]?.status);
  const done = reviews.find((r) => r.status === "done")?.report as SavedVisitorReport | undefined;
  const src = (s: Shot) => `/api/runs/${runId}/screens/${s.position}-${s.device}`;
  return (
    <section className="mt-12">
      <h2 className="text-2xl font-semibold">What visitors see first</h2>
      {pages.length === 0 ? (
        <p className="mt-1 max-w-2xl text-sm text-ink-muted">No screenshots for this audit yet. They appear a minute or two after an audit finishes, and are kept for the last three audits of a site. If they never appear, the website’s host is probably blocking automated browsers. We don’t work around such blocks.</p>
      ) : (
        <>
          <p className="mt-1 max-w-2xl text-sm text-ink-muted">The first screen of your home page and the pages with the most issues, taken {date}.</p>
          <ul className="mt-5 space-y-8">
            {pages.map((url) => (
              <li key={url}>
                <h3 className="break-words text-sm font-medium">{short(url)}</h3>
                <div className="mt-2 flex items-start gap-4">
                  {(["desktop", "phone"] as const).map((device) => {
                    const s = screens.find((x) => x.url === url && x.device === device);
                    return s && (
                      <a key={device} href={src(s)} target="_blank" rel="noreferrer" className={device === "desktop" ? "min-w-0 flex-[3]" : "min-w-0 max-w-52 flex-1"}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- private image behind sign-in, already small */}
                        <img src={src(s)} loading="lazy" width={device === "desktop" ? 1280 : 390} height={device === "desktop" ? 800 : 844}
                          alt={`${short(url)} on a ${device === "desktop" ? "computer" : "phone"}`} className="h-auto w-full rounded-md border border-rule" />
                      </a>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="mt-8 rounded-lg border border-rule bg-surface p-6">
        <h3 className="text-xl font-semibold">How different visitors would react</h3>
        <p className="mt-1 max-w-2xl text-sm text-ink-muted">Claude looks at these pages as four kinds of visitor. These are one AI’s opinions, not real visitors, and they don’t change your score.</p>
        {done && (
          <>
            <p className="mt-5 max-w-3xl">{done.summary}</p>
            <ul className="mt-5 grid gap-x-8 gap-y-6 md:grid-cols-2">
              {done.reviews.map((r) => (
                <li key={r.visitor} className="border-t border-rule pt-4 text-sm">
                  <p className="flex items-baseline justify-between gap-4"><span className="text-base font-medium">{VISITORS[r.visitor].name}</span><span className={r.outcome === "leaves" ? "shrink-0 text-critical" : "shrink-0 text-ink-muted"}>{OUTCOME_LABEL[r.outcome]}</span></p>
                  <p className="mt-2 italic">“{r.impression}”</p>
                  {r.works.length > 0 && <><p className="mt-3 font-medium">What helps</p><ul className="mt-1 list-disc space-y-1 pl-5">{r.works.map((w) => <li key={w}>{w}</li>)}</ul></>}
                  {r.problems.length > 0 && <><p className="mt-3 font-medium">What puts them off</p><ul className="mt-1 list-disc space-y-2 pl-5">{r.problems.map((p) => <li key={p.issue}>{p.issue} <span className="text-ink-muted">({short(p.url)})</span><br /><span className="font-medium">Change: </span>{p.change}</li>)}</ul></>}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="mt-5">
          {busy ? <><AutoRefresh /><Notice title="The review is running">This page updates by itself, and you can leave it.</Notice></> : (
            <>
              {reviews[0]?.status === "failed" && <div className="mb-4"><Notice tone="critical" title="The last review didn't finish">{VISITOR_MESSAGES[reviews[0].error_code ?? ""] ?? "Something went wrong. Please try again."}</Notice></div>}
              <VisitorForm runId={runId} again={!!done} />
            </>
          )}
        </div>
      </div>
    </section>
  );
}

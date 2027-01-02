import Link from "next/link";
import { STATE_LABEL, type Member } from "@/lib/team";

/** Every job in search marketing, who does it here, and what still needs a connection. */
export function SearchTeam({ members, siteId, runId }: { members: Member[]; siteId: string; runId?: string }) {
  const href = (m: Member) => (m.link === "research" ? `/sites/${siteId}/research` : m.link === "audit" ? (runId ? `/runs/${runId}` : `/sites/${siteId}/audit`) : null);
  return (
    <section className="mt-10">
      <h2 className="text-2xl font-semibold">Your search team</h2>
      <p className="mt-1 text-sm text-ink-muted">One job each. Jobs marked “Not connected” need an outside account first.</p>
      <div className="mt-5 grid gap-6 md:grid-cols-3">
        {(["Research", "Visibility", "Website"] as const).map((g) => (
          <div key={g}>
            <h3 className="text-lg font-semibold">{g}</h3>
            <ul className="mt-2 divide-y divide-rule rounded-lg border border-rule bg-surface">
              {members.filter((m) => m.group === g).map((m) => {
                const to = href(m);
                return (
                  <li key={m.name} className="p-4 text-sm">
                    <p className="font-medium">{to ? <Link href={to} className="text-accent underline underline-offset-4">{m.name}</Link> : m.name}</p>
                    <p className="text-ink-muted">{m.job}</p>
                    <p className="mt-2"><span className={m.state === "working" ? "font-medium text-accent" : "font-medium"}>{STATE_LABEL[m.state]}.</span> {m.note}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

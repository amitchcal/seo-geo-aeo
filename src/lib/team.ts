import type { Report } from "@/lib/results";
import type { ResearchReport } from "@/lib/research";

// The app shown as a team: one member per job, with what each has actually done for this
// site. A job that needs an account we aren't connected to says so; nothing is implied.

export type MemberState = "working" | "partly" | "ready" | "not_connected";
export interface Member { group: "Research" | "Visibility" | "Website"; name: string; job: string; state: MemberState; note: string; link?: "research" | "audit" }

export const STATE_LABEL: Record<MemberState, string> = { working: "Working", partly: "Partly working", ready: "Ready to run", not_connected: "Not connected" };

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

export function searchTeam(reports: Report[] | null, research: ResearchReport | null): Member[] {
  const finding = (id: string) => reports?.flatMap((r) => r.findings).find((f) => f.id === id);
  const open = (prefix: string) => reports?.flatMap((r) => r.findings).filter((f) => f.id.startsWith(prefix) && (f.status === "fail" || f.status === "warn")).length ?? 0;
  const has = (skill: string) => !!reports?.some((r) => r.audit.skill === skill);
  const issues = (n: number, what: string) => (n ? `${n} ${what} issue${n === 1 ? "" : "s"} open in the last audit.` : `No ${what} issues in the last audit.`);
  const speed = finding("SEO-TECH-CWV");
  const rivals = research?.rivals.filter((r) => r.pages.length).length ?? 0;
  const named = research?.prompts.filter((p) => p.brandMentioned).length ?? 0;

  return [
    { group: "Research", name: "Trend spotter", job: "Finds rising topics", state: "not_connected", note: "Google gives Trends access by application only." },
    { group: "Research", name: "Keyword finder", job: "Finds what customers ask", state: research ? "partly" : "ready", link: "research",
      note: research ? `${count(research.ideas.length, "idea")} from customer questions. Search volumes need Google Keyword Planner.` : "Run market research to get ideas." },
    { group: "Research", name: "Rival watcher", job: "Compares rival websites", state: rivals ? "partly" : "ready", link: "research",
      note: rivals ? `${count(research!.gaps.length, "topic")} rivals cover and you don't. Their search rankings need a paid database.` : "Add rival websites in market research." },
    { group: "Visibility", name: "Rank tracker", job: "Shows clicks and positions", state: "not_connected", note: "Needs Google Search Console." },
    { group: "Visibility", name: "AI watcher", job: "Checks if AI assistants name you", state: research ? "partly" : "ready", link: "research",
      note: research ? `Named in ${named} of ${research.prompts.length} answers from ${research.assistant}. Copilot data needs Bing Webmaster Tools.` : "Run market research to check." },
    { group: "Visibility", name: "Local rep", job: "Checks local business details", state: has("aeo-audit") ? "partly" : "ready", link: "audit",
      note: has("aeo-audit") ? `${issues(open("AEO-LOCAL"), "local detail")} The Maps listing itself needs Google Business Profile.` : "Runs with the next audit." },
    { group: "Website", name: "Speed tester", job: "Finds what slows you down", state: !speed ? "ready" : speed.status === "not_assessed" ? "not_connected" : "working", link: "audit",
      note: !speed ? "Runs with the next audit." : speed.status === "not_assessed" ? "Google's speed service refused the last request. A free PageSpeed key fixes this." : speed.status === "pass" ? "Speed was good in the last audit." : "Speed needs work: see the last audit." },
    { group: "Website", name: "Code checker", job: "Checks your page markup", state: has("seo-audit") ? "working" : "ready", link: "audit",
      note: has("seo-audit") ? issues(open("SEO-SD") + open("AEO-SCHEMA"), "markup") : "Runs with the next audit." },
    { group: "Website", name: "Quality checker", job: "Checks access, security and ease of use", state: has("quality-audit") ? "working" : "ready", link: "audit",
      note: has("quality-audit") ? issues(open("QLT-"), "quality") : "Runs with the next audit." },
    { group: "Website", name: "Visitor watcher", job: "Shows how visitors behave", state: "not_connected", note: "Needs Microsoft Clarity on the website." },
    { group: "Website", name: "Results analyst", job: "Shows which pages bring leads", state: "not_connected", note: "Needs Google Analytics." },
  ];
}

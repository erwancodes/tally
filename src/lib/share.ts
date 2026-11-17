import { sum, type Period } from "./api";
import { agentName } from "./agents";
import { compact } from "./format";

export type ShareRange = "today" | "week";

export const RANGE_LABEL: Record<ShareRange, string> = {
  today: "aujourd'hui",
  week: "ces 7 derniers jours",
};

export type ShareSlice = { agent: string; name: string; value: number; share: number };

/** `Claude Code` → `Claude`, `Grok CLI` → `Grok`: short enough for a one-liner. */
export const shortAgent = (id: string) => agentName(id).split(" ")[0];

/** `compact` without trailing zeros: `12.40M` → `12.4M`, `3.00M` → `3M`. */
export const shareNumber = (n: number) => compact(n).replace(/\.0+(?=[kMB])|(\.\d*?)0+(?=[kMB])/, "$1");

/** Agents of a period, biggest first, with their share of the total. */
export function slices(period: Period, cache: boolean): ShareSlice[] {
  const rows = period.by_agent
    .map((a) => ({ agent: a.agent, name: shortAgent(a.agent), value: sum(a.totals, cache) }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = rows.reduce((s, r) => s + r.value, 0) || 1;
  return rows.map((r) => ({ ...r, share: r.value / total }));
}

/** `🔥 12.4M tokens aujourd'hui · Claude 68% · Codex 22%` (top 3 agents, at least 1%). */
export function shareText(period: Period, cache: boolean, range: ShareRange): string {
  const total = sum(period.totals, cache);
  const parts = slices(period, cache)
    .filter((s) => Math.round(s.share * 100) >= 1)
    .slice(0, 3)
    .map((s) => `${s.name} ${Math.round(s.share * 100)}%`);
  return [`🔥 ${shareNumber(total)} tokens ${RANGE_LABEL[range]}`, ...parts].join(" · ");
}

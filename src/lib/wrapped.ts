import { sum, type Wrapped } from "./api";
import { parseDay } from "./format";
import { dayTotals, recordDay, streaks } from "./stats";

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

const maxIndex = (xs: number[]) => xs.indexOf(Math.max(...xs));

/** Everything the Wrapped page and its story image show, computed once from the raw year. */
export function summarize(w: Wrapped) {
  const cache = w.include_cache;
  const days = dayTotals(w.daily, cache);
  const total = days.reduce((s, d) => s + d.total, 0);
  const cost = w.models.reduce((s, m) => s + (m.cost ?? 0), 0);
  const models = [...w.models].filter((m) => m.model).sort((a, b) => sum(b.totals, cache) - sum(a.totals, cache));

  const byAgent = new Map<string, number>();
  for (const m of w.models) byAgent.set(m.agent, (byAgent.get(m.agent) ?? 0) + sum(m.totals, cache));
  const agentTotal = [...byAgent.values()].reduce((s, v) => s + v, 0) || 1;
  const agents = [...byAgent]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([agent, value]) => ({ agent, value, share: value / agentTotal }));

  const weekdays = Array(7).fill(0);
  const months = Array(12).fill(0);
  for (const d of days) {
    weekdays[parseDay(d.day).getDay()] += d.total;
    months[parseDay(d.day).getMonth()] += d.total;
  }

  return {
    year: w.year,
    cache,
    days,
    total,
    cost,
    sessions: w.sessions,
    models,
    agents,
    streaks: streaks(days),
    record: recordDay(days),
    hourly: w.hourly,
    weekdays,
    months,
    topWeekday: maxIndex(weekdays),
    topMonth: maxIndex(months),
    topHour: maxIndex(w.hourly),
  };
}

export type WrappedSummary = ReturnType<typeof summarize>;

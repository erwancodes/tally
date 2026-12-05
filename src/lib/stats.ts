import { sum, type AgentTotals, type DayStat, type Totals } from "./api";

/** `top` is the agent with the most tokens that day. */
export type DayTotal = { day: string; total: number; top?: string };

export const dayTotals = (rows: DayStat[], cache: boolean): DayTotal[] =>
  rows.map((d) => {
    let total = 0;
    let top: string | undefined;
    let best = 0;
    for (const a of d.by_agent) {
      const v = sum(a.totals, cache);
      total += v;
      if (v > best) [best, top] = [v, a.agent];
    }
    return { day: d.day, total, top };
  });

/** Active days, longest run of active days, and the current run. A quiet today does not break it yet. */
export function streaks(rows: DayTotal[]) {
  let longest = 0;
  let run = 0;
  let active = 0;
  for (const r of rows) {
    if (r.total > 0) {
      active++;
      run++;
      longest = Math.max(longest, run);
    } else run = 0;
  }
  let current = 0;
  let i = rows.length - 1;
  if (i >= 0 && rows[i].total === 0) i--;
  for (; i >= 0 && rows[i].total > 0; i--) current++;
  return { active, longest, current };
}

/** The day with the most tokens, or null when nothing happened. */
export function recordDay(rows: DayTotal[]): DayTotal | null {
  return rows.reduce<DayTotal | null>((best, r) => (r.total > 0 && (!best || r.total > best.total) ? r : best), null);
}

/** Heat level 0–4 of a day: 0 is idle, then the quartiles of the active days. */
export function heatLevels(rows: DayTotal[]): (total: number) => 0 | 1 | 2 | 3 | 4 {
  const active = rows.map((r) => r.total).filter((t) => t > 0).sort((a, b) => a - b);
  const q = (p: number) => active[Math.min(active.length - 1, Math.floor(active.length * p))] ?? 0;
  const [a, b, c] = [q(0.25), q(0.5), q(0.75)];
  return (t) => (t <= 0 ? 0 : t <= a ? 1 : t <= b ? 2 : t <= c ? 3 : 4);
}

const zero: Totals = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
const add = (a: Totals, b: Totals): Totals => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cache_read: a.cache_read + b.cache_read,
  cache_write: a.cache_write + b.cache_write,
});

export type Side = { days: DayStat[]; totals: Totals; byAgent: Map<string, Totals>; active: number; peak: DayTotal | null };

function side(days: DayStat[], cache: boolean): Side {
  const byAgent = new Map<string, Totals>();
  let totals = zero;
  for (const d of days)
    for (const a of d.by_agent as AgentTotals[]) {
      byAgent.set(a.agent, add(byAgent.get(a.agent) ?? zero, a.totals));
      totals = add(totals, a.totals);
    }
  const t = dayTotals(days, cache);
  return { days, totals, byAgent, active: t.filter((d) => d.total > 0).length, peak: recordDay(t) };
}

/** Splits `2n` days (oldest first) into the previous `n` and the current `n`. */
export function compare(rows: DayStat[], n: number, cache: boolean) {
  const current = rows.slice(-n);
  const previous = rows.slice(Math.max(0, rows.length - 2 * n), rows.length - n);
  return { current: side(current, cache), previous: side(previous, cache) };
}

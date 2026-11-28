import { useMemo } from "react";
import { agentColor, agentName } from "../lib/agents";
import { compact, formatDay, parseDay } from "../lib/format";
import type { DayTotal } from "../lib/stats";

/** GitHub-style grid: one column per week (Monday first), one cell per day, tinted by that day's main agent. */
export function Heatmap({ rows, color = "var(--ink-2)" }: { rows: DayTotal[]; color?: string }) {
  const { cells, levels, months, agents } = useMemo(() => {
    const active = rows.map((r) => r.total).filter((t) => t > 0).sort((a, b) => a - b);
    const q = (p: number) => active[Math.min(active.length - 1, Math.floor(active.length * p))] ?? 0;
    const levels = [q(0.25), q(0.5), q(0.75)];
    // Pad the first week so rows line up with weekdays.
    const lead = rows.length ? (parseDay(rows[0].day).getDay() + 6) % 7 : 0;
    const cells: (DayTotal | null)[] = [...Array(lead).fill(null), ...rows];
    const months: { col: number; label: string }[] = [];
    let last = -1;
    cells.forEach((c, i) => {
      if (!c) return;
      const m = parseDay(c.day).getMonth();
      if (m !== last && parseDay(c.day).getDate() <= 7) {
        months.push({ col: Math.floor(i / 7), label: parseDay(c.day).toLocaleString("en-US", { month: "short" }) });
      }
      last = m;
    });
    const agents = [...new Set(rows.filter((r) => r.total > 0 && r.top).map((r) => r.top!))];
    return { cells, levels, months, agents };
  }, [rows]);
  const tint = (c: DayTotal) => (c.top ? agentColor(c.top) : color);
  const weeks = Math.ceil(cells.length / 7) || 1;
  const level = (t: number) => (t <= 0 ? 0 : t <= levels[0] ? 1 : t <= levels[1] ? 2 : t <= levels[2] ? 3 : 4);
  const alpha = [0, 0.28, 0.5, 0.75, 1];

  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative h-4 text-[11px] text-ink-3">
        {months.map((m) => (
          <span key={`${m.col}-${m.label}`} className="absolute" style={{ left: `${(m.col / weeks) * 100}%` }}>
            {m.label}
          </span>
        ))}
      </div>
      <div className="grid gap-[3px]" style={{ gridTemplateRows: "repeat(7, auto)", gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))`, gridAutoFlow: "column" }}>
        {cells.map((c, i) =>
          c ? (
            <div
              key={c.day}
              title={`${formatDay(c.day)} · ${c.total ? `${compact(c.total)} tokens${c.top ? ` · mostly ${agentName(c.top)}` : ""}` : "no activity"}`}
              className="aspect-square rounded-[3px]"
              style={{ background: level(c.total) ? `color-mix(in srgb, ${tint(c)} ${alpha[level(c.total)] * 100}%, transparent)` : "var(--panel-2)" }}
            />
          ) : (
            <div key={`pad-${i}`} />
          ),
        )}
      </div>
      <div className="flex items-center justify-end gap-1 text-[11px] text-ink-3">
        {agents.length > 1 &&
          agents.map((a) => (
            <span key={a} className="mr-2 flex items-center gap-1">
              <span className="size-2.5 rounded-[3px]" style={{ background: agentColor(a) }} />
              {agentName(a)}
            </span>
          ))}
        Less
        {alpha.map((a, i) => (
          <span key={i} className="size-2.5 rounded-[3px]" style={{ background: i ? `color-mix(in srgb, ${color} ${a * 100}%, transparent)` : "var(--panel-2)" }} />
        ))}
        More
      </div>
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[12.5px] text-ink-2">{label}</span>
      <span className="num text-[22px] leading-none font-semibold tracking-tight">{value}</span>
      {sub && <span className="text-[12px] text-ink-3">{sub}</span>}
    </div>
  );
}

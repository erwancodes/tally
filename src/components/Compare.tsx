import { useEffect, useState } from "react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, sum, type DayStat } from "../lib/api";
import { agentColor, agentName } from "../lib/agents";
import { compact, formatShortDay, percent, variation } from "../lib/format";
import { compare, dayTotals } from "../lib/stats";
import type { OverviewState } from "../lib/useOverview";
import { Segmented } from "./History";

const RANGES = [
  { id: 7, label: "Week" },
  { id: 30, label: "30 days" },
  { id: 90, label: "Quarter" },
];

export function Compare({ data }: { data: OverviewState }) {
  const [n, setN] = useState(7);
  const [rows, setRows] = useState<DayStat[]>([]);
  const cache = data.overview?.include_cache ?? true;

  useEffect(() => {
    api.daily(n * 2).then(setRows);
  }, [n, data.updatedAt]);

  const { current, previous } = compare(rows, n, cache);
  const cur = sum(current.totals, cache);
  const prev = sum(previous.totals, cache);
  const agents = [...new Set([...current.byAgent.keys(), ...previous.byAgent.keys()])].sort(
    (a, b) => sum(current.byAgent.get(b) ?? zero, cache) - sum(current.byAgent.get(a) ?? zero, cache),
  );
  const curDays = dayTotals(current.days, cache);
  const prevDays = dayTotals(previous.days, cache);
  const chart = curDays.map((d, i) => ({ day: d.day, current: d.total, previous: prevDays[i]?.total ?? 0 }));

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between">
        <h1 className="text-[22px] font-semibold tracking-tight">Compare</h1>
        <Segmented options={RANGES} value={n} onChange={setN} />
      </div>

      <div className="grid grid-cols-4 gap-3">
        <Metric label="Tokens" cur={cur} prev={prev} format={compact} />
        <Metric label="Per active day" cur={current.active ? cur / current.active : 0} prev={previous.active ? prev / previous.active : 0} format={compact} />
        <Metric label="Active days" cur={current.active} prev={previous.active} format={(v) => `${v}/${n}`} />
        <Metric label="Peak day" cur={current.peak?.total ?? 0} prev={previous.peak?.total ?? 0} format={compact} />
      </div>

      <section className="rise rounded-2xl bg-panel p-5">
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="text-[15px] font-medium">Day by day</h2>
          <div className="flex gap-4 text-[12.5px] text-ink-2">
            <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded bg-ink" />This period</span>
            <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded bg-ink-3" />Previous</span>
          </div>
        </div>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chart} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
              <XAxis dataKey="day" tickFormatter={formatShortDay} interval={Math.max(0, Math.floor(n / 7) - 1)} tick={{ fill: "var(--ink-3)", fontSize: 11.5 }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={compact} width={48} tick={{ fill: "var(--ink-3)", fontSize: 11.5 }} axisLine={false} tickLine={false} />
              <Tooltip
                isAnimationActive={false}
                cursor={{ stroke: "var(--panel-3)" }}
                content={({ active, payload }) =>
                  active && payload?.length ? (
                    <div className="num rounded-lg bg-panel-3 px-3 py-2 text-[12.5px]">
                      <div>This period · {compact(Number(payload[0]?.value ?? 0))}</div>
                      <div className="text-ink-2">Previous · {compact(Number(payload[1]?.value ?? 0))}</div>
                    </div>
                  ) : null
                }
              />
              <Line dataKey="current" stroke="var(--ink)" strokeWidth={2} dot={false} animationDuration={600} />
              <Line dataKey="previous" stroke="var(--ink-3)" strokeWidth={1.5} strokeDasharray="4 4" dot={false} animationDuration={600} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="rise rounded-2xl bg-panel p-2">
        {agents.length === 0 && <p className="p-4 text-ink-2">No activity in these periods.</p>}
        {agents.length > 0 && (
          <table className="w-full text-[13px]">
            <thead className="text-left text-ink-3">
              <tr>
                <th className="px-3 py-2 font-normal">Agent</th>
                <th className="py-2 text-right font-normal">Previous</th>
                <th className="py-2 text-right font-normal">This period</th>
                <th className="px-3 py-2 text-right font-normal">Change</th>
              </tr>
            </thead>
            <tbody className="num">
              {agents.map((a) => {
                const c = sum(current.byAgent.get(a) ?? zero, cache);
                const p = sum(previous.byAgent.get(a) ?? zero, cache);
                return (
                  <tr key={a} className="odd:bg-panel-2/50">
                    <td className="rounded-l-lg px-3 py-2">
                      <span className="flex items-center gap-2">
                        <span className="size-2 rounded-full" style={{ background: agentColor(a) }} />
                        {agentName(a)}
                      </span>
                    </td>
                    <td className="py-2 text-right text-ink-2">{compact(p)}</td>
                    <td className="py-2 text-right">{compact(c)}</td>
                    <td className="rounded-r-lg px-3 py-2 text-right"><Delta v={variation(c, p)} isNew={p === 0 && c > 0} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

const zero = { input: 0, output: 0, cache_read: 0, cache_write: 0 };

function Delta({ v, isNew }: { v: number | null; isNew?: boolean }) {
  if (v === null) return <span className="text-ink-3">{isNew ? "New" : "–"}</span>;
  return <span className={`rounded-md px-1.5 py-0.5 ${v >= 0 ? "bg-up/12 text-up" : "bg-down/12 text-down"}`}>{percent(v)}</span>;
}

function Metric({ label, cur, prev, format }: { label: string; cur: number; prev: number; format: (v: number) => string }) {
  return (
    <section className="rise rounded-2xl bg-panel p-4">
      <h2 className="text-[12.5px] text-ink-2">{label}</h2>
      <div className="num mt-2 text-[24px] leading-none font-semibold tracking-tight">{format(cur)}</div>
      <div className="num mt-2.5 flex items-center gap-2 text-[12px]">
        <Delta v={variation(cur, prev)} />
        <span className="text-ink-3">was {format(prev)}</span>
      </div>
    </section>
  );
}

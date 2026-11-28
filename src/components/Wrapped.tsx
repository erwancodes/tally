import { useEffect, useState } from "react";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { api, sum, type Wrapped as WrappedData } from "../lib/api";
import { agentColor, agentName } from "../lib/agents";
import { compact, formatDay, money, parseDay } from "../lib/format";
import { dayTotals, recordDay, streaks } from "../lib/stats";
import type { OverviewState } from "../lib/useOverview";
import { Heatmap, Stat } from "./Activity";
import { Segmented } from "./History";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function Wrapped({ data }: { data: OverviewState }) {
  const [years, setYears] = useState<number[]>([]);
  const [year, setYear] = useState(new Date().getFullYear());
  const [w, setW] = useState<WrappedData | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api.years().then((ys) => setYears(ys.length ? ys : [new Date().getFullYear()]));
  }, []);
  useEffect(() => {
    api.wrapped(year).then(setW);
  }, [year, data.updatedAt]);

  if (!w) return <div className="grid h-full place-items-center text-ink-2">Loading…</div>;
  const cache = w.include_cache;
  const days = dayTotals(w.daily, cache);
  const total = days.reduce((s, d) => s + d.total, 0);
  const st = streaks(days);
  const record = recordDay(days);
  const cost = w.models.reduce((s, m) => s + (m.cost ?? 0), 0);
  const models = [...w.models].filter((m) => m.model).sort((a, b) => sum(b.totals, cache) - sum(a.totals, cache));
  const agents = new Map<string, number>();
  for (const m of w.models) agents.set(m.agent, (agents.get(m.agent) ?? 0) + sum(m.totals, cache));
  const topAgent = [...agents].sort((a, b) => b[1] - a[1])[0];
  const weekdays = Array(7).fill(0);
  const months = Array(12).fill(0);
  for (const d of days) {
    weekdays[parseDay(d.day).getDay()] += d.total;
    months[parseDay(d.day).getMonth()] += d.total;
  }
  const topWeekday = weekdays.indexOf(Math.max(...weekdays));
  const topHour = w.hourly.indexOf(Math.max(...w.hourly));
  const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;

  if (total === 0)
    return (
      <div className="flex flex-col gap-5">
        <Header years={years} year={year} setYear={setYear} />
        <p className="rounded-2xl bg-panel p-6 text-ink-2">Nothing tracked in {year} yet.</p>
      </div>
    );

  const text = [
    `My ${year} in AI tokens, by Tally`,
    `${compact(total)} tokens · ${money(cost)} est. API cost`,
    `${st.active} active days · longest streak ${st.longest} days`,
    record ? `Record day: ${compact(record.total)} on ${formatDay(record.day)}` : "",
    models[0] ? `Top model: ${models[0].model}` : "",
    `Peak hour: ${hour(topHour)} · favourite day: ${WEEKDAYS[topWeekday]}`,
  ]
    .filter(Boolean)
    .join("\n");
  const copy = () =>
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });

  return (
    <div className="flex flex-col gap-4">
      <Header years={years} year={year} setYear={setYear}>
        <button onClick={copy} className="rounded-lg bg-panel-2 px-3 py-1.5 text-[12.5px] transition-colors hover:bg-panel-3 active:scale-[0.98]">
          {copied ? "Copied" : "Copy recap"}
        </button>
      </Header>

      <section className="rise relative overflow-hidden rounded-2xl bg-panel p-6">
        <div className="pointer-events-none absolute -top-24 -right-16 size-72 rounded-full opacity-25 blur-3xl" style={{ background: agentColor(topAgent?.[0] ?? "claude-code") }} />
        <p className="text-[13px] text-ink-2">In {year} you burned</p>
        <div className="num mt-1 text-[52px] leading-none font-semibold tracking-tight">{compact(total)}</div>
        <p className="mt-2 text-[14px] text-ink-2">
          tokens, worth about <span className="num text-ink">{money(cost)}</span> at API prices, over <span className="num text-ink">{w.sessions}</span> sessions.
        </p>
      </section>

      <div className="grid grid-cols-4 gap-3">
        {[
          { label: "Active days", value: `${st.active}`, sub: `of ${days.length}` },
          { label: "Longest streak", value: `${st.longest}d`, sub: st.current ? `current: ${st.current}d` : undefined },
          { label: "Record day", value: record ? compact(record.total) : "–", sub: record ? formatDay(record.day) : undefined },
          { label: "Favourite agent", value: topAgent ? agentName(topAgent[0]) : "–", sub: topAgent ? `${Math.round((topAgent[1] / total) * 100)}% of tokens` : undefined },
        ].map((s, i) => (
          <section key={s.label} className="rise rounded-2xl bg-panel p-4" style={{ animationDelay: `${60 + i * 40}ms` }}>
            <Stat {...s} />
          </section>
        ))}
      </div>

      <section className="rise rounded-2xl bg-panel p-5" style={{ animationDelay: "220ms" }}>
        <h2 className="mb-3 text-[15px] font-medium">Your year, day by day</h2>
        <Heatmap rows={days} />
      </section>

      <div className="grid grid-cols-2 gap-3">
        <section className="rise rounded-2xl bg-panel p-5" style={{ animationDelay: "260ms" }}>
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[15px] font-medium">By hour</h2>
            <span className="text-[12.5px] text-ink-3">peak at {hour(topHour)}</span>
          </div>
          <MiniBars data={w.hourly.map((v, h) => ({ label: hour(h), value: v }))} highlight={topHour} interval={5} />
        </section>
        <section className="rise rounded-2xl bg-panel p-5" style={{ animationDelay: "300ms" }}>
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[15px] font-medium">By month</h2>
            <span className="text-[12.5px] text-ink-3">favourite day: {WEEKDAYS[topWeekday]}</span>
          </div>
          <MiniBars data={months.map((v, m) => ({ label: MONTHS[m], value: v }))} highlight={months.indexOf(Math.max(...months))} interval={1} />
        </section>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <TopList
          title="Top models"
          rows={models.slice(0, 5).map((m) => ({ key: `${m.agent}/${m.model}`, label: m.model, color: agentColor(m.agent), value: sum(m.totals, cache), sub: m.cost !== null ? money(m.cost) : undefined }))}
          total={total}
        />
        <TopList
          title="Top projects"
          rows={w.projects.map((p) => ({ key: p.project ?? "-", label: p.project ?? "No project", value: sum(p.totals, cache), sub: `${p.sessions} sessions` }))}
          total={total}
        />
      </div>
    </div>
  );
}

function Header({ years, year, setYear, children }: { years: number[]; year: number; setYear: (y: number) => void; children?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <h1 className="text-[22px] font-semibold tracking-tight">Wrapped {year}</h1>
      <div className="flex gap-2">
        {years.length > 1 && <Segmented options={years.map((y) => ({ id: y, label: String(y) }))} value={year} onChange={setYear} />}
        {children}
      </div>
    </div>
  );
}

function MiniBars({ data, highlight, interval }: { data: { label: string; value: number }[]; highlight: number; interval: number }) {
  return (
    <div className="h-36">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
          <XAxis dataKey="label" interval={interval} tick={{ fill: "var(--ink-3)", fontSize: 11 }} axisLine={false} tickLine={false} />
          <Tooltip
            isAnimationActive={false}
            cursor={{ fill: "var(--panel-2)" }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <div className="num rounded-lg bg-panel-3 px-3 py-2 text-[12.5px]">
                  {label} · {compact(Number(payload[0].value))}
                </div>
              ) : null
            }
          />
          <Bar dataKey="value" radius={[3, 3, 0, 0]} animationDuration={600} shape={(p: { x: number; y: number; width: number; height: number; index: number }) => (
            <rect x={p.x} y={p.y} width={p.width} height={p.height} rx={3} fill={p.index === highlight ? "var(--ink)" : "var(--panel-3)"} />
          )} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function TopList({ title, rows, total }: { title: string; rows: { key: string; label: string; value: number; color?: string; sub?: string }[]; total: number }) {
  return (
    <section className="rise rounded-2xl bg-panel p-5" style={{ animationDelay: "340ms" }}>
      <h2 className="mb-3 text-[15px] font-medium">{title}</h2>
      {rows.length === 0 && <p className="text-[13px] text-ink-3">Nothing here.</p>}
      <ol className="flex flex-col gap-2.5 text-[13px]">
        {rows.map((r, i) => (
          <li key={r.key} className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                <span className="num w-4 text-ink-3">{i + 1}</span>
                <span className="truncate">{r.label}</span>
              </span>
              <span className="num shrink-0 text-ink-2">
                {compact(r.value)}
                {r.sub && <span className="text-ink-3"> · {r.sub}</span>}
              </span>
            </div>
            <div className="ml-6 h-1 overflow-hidden rounded-full bg-panel-2">
              <div className="h-full rounded-full" style={{ width: `${Math.max(2, (r.value / (total || 1)) * 100)}%`, background: r.color ?? "var(--ink-2)" }} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

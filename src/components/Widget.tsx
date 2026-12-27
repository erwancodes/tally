import { getCurrentWindow } from "@tauri-apps/api/window";
import { agentName } from "../lib/agents";
import { api, sum, type Limits } from "../lib/api";
import { compact, percent, variation } from "../lib/format";
import { useLimits } from "../lib/useLimits";
import { useOverview } from "../lib/useOverview";

const SHORT = [["session", "5h"], ["weekly", "week"], ["monthly", "month"]];

/** The always-on-top mini window. Drag to move, double-click to open Tally. */
export function Widget() {
  const { overview } = useOverview();
  // One line only: the agent that read its limits last is the one in use.
  const limits = useLimits()?.reduce<Limits | null>((a, l) => (a && a.fetched_ms >= l.fetched_ms ? a : l), null);
  const used = SHORT.flatMap(([id, name]) => {
    const w = limits?.windows.find((w) => w.id === id && !w.reset);
    return w ? [`${name} ${Math.round(w.percent)}%`] : [];
  });
  const cache = overview?.include_cache ?? true;
  const today = overview ? sum(overview.summary.today.totals, cache) : 0;
  const v = overview ? variation(today, sum(overview.summary.today.previous, cache)) : null;
  const week = overview ? sum(overview.summary.week.totals, cache) : 0;

  return (
    <div
      data-tauri-drag-region
      onDoubleClick={() => api.openMain()}
      className="group relative flex h-full flex-col justify-center rounded-xl border border-white/8 bg-[#141418]/92 px-4 select-none"
    >
      <div data-tauri-drag-region className="flex items-center gap-3">
        <div data-tauri-drag-region className="flex min-w-0 flex-1 flex-col">
          <span data-tauri-drag-region className="text-[11px] text-ink-3">Today</span>
          <span data-tauri-drag-region className="num text-[22px] leading-tight font-semibold tracking-tight">{compact(today)}</span>
        </div>
        <div data-tauri-drag-region className="num flex flex-col items-end text-[11.5px]">
          {v !== null && <span className={v >= 0 ? "text-up" : "text-down"}>{percent(v)}</span>}
          <span data-tauri-drag-region className="text-ink-3">7d {compact(week)}</span>
        </div>
      </div>
      {limits && used.length > 0 && (
        <div data-tauri-drag-region className="num text-[11px] text-ink-2" title={`${agentName(limits.agent)} limits used`}>
          {agentName(limits.agent).split(" ")[0]} {used.join(" · ")}
        </div>
      )}
      <button
        aria-label="Hide widget"
        onClick={() => api.setWidget(false).catch(() => getCurrentWindow().close())}
        className="absolute top-1 right-1.5 hidden size-4 place-items-center rounded text-[11px] text-ink-3 group-hover:grid hover:text-ink"
      >
        ×
      </button>
    </div>
  );
}

import type { LimitWindow } from "../lib/api";
import { agentColor, agentName } from "../lib/agents";
import { ago, clock, duration } from "../lib/format";
import { useLimits } from "../lib/useLimits";

export function Limits() {
  const limits = useLimits();
  if (limits === undefined) return null;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-[22px] font-semibold tracking-tight">Limits</h1>

      {limits.length === 0 ? (
        <p className="max-w-lg text-ink-2">
          No limits yet. They appear once Claude Code, Codex or Grok CLI has run with a subscription, and only while that agent is tracked in Settings.
        </p>
      ) : (
        limits.map((l) => (
          <section key={l.agent} className="rise rounded-2xl bg-panel p-5">
            <div className="mb-5 flex items-baseline justify-between">
              <h2 className="flex items-center gap-2 text-[15px] font-medium">
                <span className="size-2.5 rounded-full" style={{ background: agentColor(l.agent) }} />
                {agentName(l.agent)}
                {l.plan && <span className="font-normal text-ink-2">{l.plan}</span>}
              </h2>
              <span className="num text-[12.5px] text-ink-3">Read {ago(l.fetched_ms)}</span>
            </div>
            <div className="flex flex-col gap-7">
              {l.windows.map((w) => (
                <Gauge key={w.id} window={w} color={agentColor(l.agent)} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function Gauge({ window: w, color }: { window: LimitWindow; color: string }) {
  const used = Math.min(100, w.percent);
  const projected = Math.min(100, w.projected ?? 0);
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <h3 className="text-[13px] text-ink-2">{w.label}</h3>
        <span className="num text-[12.5px] text-ink-3">
          {w.resets_ms !== null ? `Resets ${clock(w.resets_ms)}, in ${duration(w.resets_ms - Date.now())}` : w.reset ? "Has reset" : ""}
        </span>
      </div>
      <div className="num mt-1 text-[28px] leading-tight font-semibold tracking-tight">{Math.round(w.percent)}%</div>
      <div
        role="meter"
        aria-label={`${w.label} limit used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(used)}
        className="relative mt-2 h-2 overflow-hidden rounded-full bg-panel-3"
      >
        <div className="absolute inset-y-0 left-0 rounded-full opacity-30" style={{ width: `${projected}%`, background: color }} />
        <div className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500" style={{ width: `${used}%`, background: color }} />
      </div>
      <p className={`num mt-2 text-[12.5px] ${w.percent >= 100 || w.runs_out_ms !== null ? "text-down" : "text-ink-3"}`}>{outlook(w)}</p>
    </div>
  );
}

function outlook(w: LimitWindow): string {
  if (w.reset) return "Nothing read since the reset.";
  if (w.percent >= 100) return "Limit reached.";
  if (w.runs_out_ms !== null) return `At this pace, full ${clock(w.runs_out_ms)}, ${duration((w.resets_ms ?? w.runs_out_ms) - w.runs_out_ms)} before the reset.`;
  if (w.percent === 0) return "Not used in this window.";
  if (w.projected === null) return "Too early to estimate a pace.";
  return `At this pace, about ${Math.min(100, Math.round(w.projected))}% at the reset.`;
}

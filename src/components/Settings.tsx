import { useEffect, useState } from "react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { api, inTauri, onEvent, type AgentInfo, type RemoteInfo, type Settings } from "../lib/api";
import { agentColor } from "../lib/agents";

export function SettingsView({ onChanged }: { onChanged: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [autostart, setAutostart] = useState(false);

  const load = () => {
    api.settings().then(setSettings);
    api.agents().then(setAgents);
  };

  useEffect(() => {
    load();
    if (inTauri) isEnabled().then(setAutostart);
    // `tally remote add` (often run by an agent) edits settings while this view is open.
    return onEvent("settings-changed", load);
  }, []);

  if (!settings) return null;

  const save = async (next: Settings) => {
    setSettings(next);
    await api.setSettings(next);
    api.agents().then(setAgents);
    onChanged();
  };

  const provider = (id: string) => settings.providers[id] ?? { disabled: false, path: null };
  const setProvider = (id: string, patch: Partial<{ disabled: boolean; path: string | null }>) =>
    save({ ...settings, providers: { ...settings.providers, [id]: { ...provider(id), ...patch } } });

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="text-[22px] font-semibold tracking-tight">Settings</h1>

      <section className="rise flex flex-col gap-1 rounded-2xl bg-panel p-2">
        <Row title="Launch at startup" detail="Tally starts minimized in the system tray.">
          <Toggle
            label="Launch at startup"
            on={autostart}
            onChange={async (v) => {
              if (!inTauri) return setAutostart(v);
              await (v ? enable() : disable());
              setAutostart(await isEnabled());
            }}
          />
        </Row>
        <Row title="Mini widget" detail="A small always-on-top counter for today's tokens.">
          <Toggle
            label="Mini widget"
            on={settings.widget}
            onChange={async (v) => {
              setSettings({ ...settings, widget: v });
              await api.setWidget(v);
            }}
          />
        </Row>
        <Row title="Count cache" detail="Include cache read and write tokens in totals.">
          <Toggle label="Count cache" on={settings.include_cache} onChange={(v) => save({ ...settings, include_cache: v })} />
        </Row>
        <Row title="Daily alert" detail="Notify me past this many tokens today. Leave empty to turn off.">
          <LimitInput label="Daily alert in millions of tokens" value={settings.alert_daily} onChange={(v) => save({ ...settings, alert_daily: v })} />
        </Row>
        <Row title="Monthly alert" detail="Notify me past this many tokens this month. Leave empty to turn off.">
          <LimitInput label="Monthly alert in millions of tokens" value={settings.alert_monthly} onChange={(v) => save({ ...settings, alert_monthly: v })} />
        </Row>
        <Row title="Limit alert" detail="Notify me past this share of a 5-hour or weekly limit, and when it resets. Leave empty to turn off.">
          <LimitInput label="Limit alert in percent" unit="%" scale={1} max={100} value={settings.alert_limits} onChange={(v) => save({ ...settings, alert_limits: v })} />
        </Row>
      </section>

      <h2 className="text-[15px] font-medium">Agents</h2>
      {agents.map((a, i) => (
        <AgentCard
          key={a.id}
          agent={a}
          delay={60 * (i + 1)}
          onToggle={(on) => setProvider(a.id, { disabled: !on })}
          onPath={(path) => setProvider(a.id, { path: path.trim() || null })}
        />
      ))}

      <Remotes settings={settings} save={save} />

      <ModelPrices onChanged={onChanged} />

      <section className="rise flex items-center justify-between rounded-2xl bg-panel p-4">
        <div>
          <div className="text-[13.5px]">Recount everything</div>
          <div className="text-[12.5px] text-ink-3">Clears the database and rereads every file.</div>
        </div>
        <button
          onClick={() => api.refresh().then(onChanged)}
          className="rounded-lg bg-panel-2 px-3.5 py-1.5 text-[13px] transition-colors hover:bg-panel-3 active:scale-[0.98]"
        >
          Refresh
        </button>
      </section>
    </div>
  );
}

const HOST_RE = /^[^\s'"`$;&|<>\\-][^\s'"`$;&|<>\\]*$/;

function ago(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
}

/** Machines reached over SSH (a VPS where Claude Code or Codex run). */
function Remotes({ settings, save }: { settings: Settings; save: (s: Settings) => Promise<void> }) {
  const [infos, setInfos] = useState<RemoteInfo[]>([]);
  const [host, setHost] = useState("");

  useEffect(() => {
    const load = () => api.remotes().then(setInfos);
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [settings.remotes]);

  const remotes = settings.remotes ?? [];
  const valid = HOST_RE.test(host.trim()) && !remotes.some((r) => r.host === host.trim());
  const add = async () => {
    if (!valid) return;
    await save({ ...settings, remotes: [...remotes, { host: host.trim(), disabled: false }] });
    setHost("");
  };
  const update = (i: number, patch: Partial<{ disabled: boolean }> | null) =>
    save({ ...settings, remotes: patch === null ? remotes.filter((_, j) => j !== i) : remotes.map((r, j) => (j === i ? { ...r, ...patch } : r)) });

  return (
    <>
      <div className="flex items-end justify-between">
        <div>
          <h2 className="text-[15px] font-medium">Remote machines</h2>
          <p className="text-[12.5px] text-ink-3">
            Claude Code and Codex on a VPS, over SSH. Tally copies new session lines every minute; needs key-based SSH (no password prompt).
          </p>
        </div>
        {remotes.length > 0 && (
          <button
            onClick={() => api.syncRemotes()}
            className="shrink-0 rounded-lg bg-panel-2 px-3.5 py-1.5 text-[13px] transition-colors hover:bg-panel-3 active:scale-[0.98]"
          >
            Sync now
          </button>
        )}
      </div>
      <section className="rise flex flex-col gap-1 rounded-2xl bg-panel p-2">
        {remotes.map((r, i) => {
          const info = infos.find((x) => x.host === r.host);
          const status = r.disabled
            ? "Paused"
            : info?.syncing
              ? "Syncing…"
              : info?.error
                ? info.error
                : info?.last_sync_ms
                  ? `${info.files} session files · synced ${ago(info.last_sync_ms)}`
                  : "Waiting for the first sync…";
          const tone = !r.disabled && info?.error ? "text-down" : "text-ink-3";
          return (
            <div key={r.host} className="flex items-center justify-between gap-4 rounded-xl px-3 py-3 odd:bg-panel-2/40">
              <div className="min-w-0">
                <div className="font-mono text-[13px]">{r.host}</div>
                <div className={`truncate text-[12.5px] ${tone}`} title={status}>
                  {status}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <button onClick={() => update(i, null)} className="text-[12.5px] text-ink-3 hover:text-ink">
                  Remove
                </button>
                <Toggle label={`Track ${r.host}`} on={!r.disabled} onChange={(on) => update(i, { disabled: !on })} />
              </div>
            </div>
          );
        })}
        <div className="flex items-center gap-2 px-1 py-1">
          <input
            value={host}
            onChange={(e) => setHost(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()}
            placeholder="my-vps or user@203.0.113.7"
            aria-label="SSH host"
            spellCheck={false}
            className="h-9 flex-1 rounded-lg bg-panel-2 px-3 font-mono text-[13px] text-ink outline-none placeholder:text-ink-3 focus:bg-panel-3"
          />
          <button
            onClick={add}
            disabled={!valid}
            className="rounded-lg bg-panel-2 px-3.5 py-1.5 text-[13px] transition-colors hover:bg-panel-3 active:scale-[0.98] disabled:opacity-50"
          >
            Add
          </button>
        </div>
      </section>
    </>
  );
}

function ModelPrices({ onChanged }: { onChanged: () => void }) {
  const [updated, setUpdated] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.pricesUpdated().then(setUpdated);
  }, []);

  const update = async () => {
    setBusy(true);
    setFailed(false);
    try {
      setUpdated(await api.updatePrices());
      onChanged();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const status = failed
    ? "Update failed. Your current prices are kept."
    : updated === null
      ? "Using built-in prices. Only this button goes online for prices."
      : `Updated ${new Date(updated).toLocaleDateString()}. Only this button goes online for prices.`;

  return (
    <section className="rise flex items-center justify-between gap-6 rounded-2xl bg-panel p-4">
      <div>
        <div className="text-[13.5px]">Model prices</div>
        <div className="text-[12.5px] text-ink-3">{status}</div>
      </div>
      <button
        onClick={update}
        disabled={busy}
        className="shrink-0 rounded-lg bg-panel-2 px-3.5 py-1.5 text-[13px] transition-colors hover:bg-panel-3 active:scale-[0.98] disabled:opacity-60"
      >
        {busy ? "Updating…" : "Update prices"}
      </button>
    </section>
  );
}

function AgentCard({ agent, delay, onToggle, onPath }: { agent: AgentInfo; delay: number; onToggle: (on: boolean) => void; onPath: (p: string) => void }) {
  const [path, setPath] = useState(agent.custom_path ?? "");
  useEffect(() => setPath(agent.custom_path ?? ""), [agent.custom_path]);
  const found = agent.roots.some(([, ok]) => ok);

  return (
    <section className="rise flex flex-col gap-3 rounded-2xl bg-panel p-4" style={{ animationDelay: `${delay}ms` }}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="size-2.5 rounded-full" style={{ background: agentColor(agent.id) }} />
          <span className="text-[14px] font-medium">{agent.name}</span>
          <span className={`rounded-md px-1.5 py-0.5 text-[12px] ${found ? "bg-up/12 text-up" : "bg-panel-3 text-ink-3"}`}>{found ? "Detected" : "Not found"}</span>
        </div>
        <Toggle label={`Track ${agent.name}`} on={agent.enabled} onChange={onToggle} />
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-[12.5px] text-ink-2">Dossier</span>
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onBlur={() => path !== (agent.custom_path ?? "") && onPath(path)}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          placeholder={agent.default_roots.join(" ; ")}
          spellCheck={false}
          className="h-9 rounded-lg bg-panel-2 px-3 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:bg-panel-3"
        />
      </label>
    </section>
  );
}

function Row({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 rounded-xl px-3 py-3 odd:bg-panel-2/40">
      <div>
        <div className="text-[13.5px]">{title}</div>
        <div className="text-[12.5px] text-ink-3">{detail}</div>
      </div>
      {children}
    </div>
  );
}

/** Shown divided by `scale`: tokens are edited in millions. */
function LimitInput({
  value,
  onChange,
  label,
  unit = "M",
  scale = 1e6,
  max = Infinity,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  label: string;
  unit?: string;
  scale?: number;
  max?: number;
}) {
  const shown = value === null ? "" : String(value / scale);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);

  const commit = () => {
    const typed = Number(text.replace(",", "."));
    const next = text.trim() && typed > 0 ? Math.min(max, Math.max(1, Math.round(typed * scale))) : null;
    setText(next === null ? "" : String(next / scale));
    if (next !== value) onChange(next);
  };

  return (
    <label className="flex shrink-0 items-center gap-2 text-[13px] text-ink-3">
      <input
        aria-label={label}
        value={text}
        inputMode="decimal"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        placeholder="Off"
        className="h-8 w-16 rounded-lg bg-panel-2 px-2.5 text-right text-[13px] text-ink outline-none placeholder:text-ink-3 focus:bg-panel-3"
      />
      <span className="w-3">{unit}</span>
    </label>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-5.5 w-9.5 shrink-0 rounded-full transition-colors ${on ? "bg-claude" : "bg-panel-3"}`}
    >
      <span className={`absolute top-0.75 left-0.75 size-4 rounded-full bg-white transition-transform duration-200 ${on ? "translate-x-4" : ""}`} />
    </button>
  );
}

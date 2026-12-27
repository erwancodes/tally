import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { mock } from "./mock";

export type Totals = { input: number; output: number; cache_read: number; cache_write: number };
export type AgentTotals = { agent: string; totals: Totals };
export type Period = { totals: Totals; previous: Totals; by_agent: AgentTotals[] };
export type Summary = { today: Period; week: Period; month: Period };
export type DayStat = { day: string; by_agent: AgentTotals[] };
export type Overview = { summary: Summary; daily: DayStat[]; include_cache: boolean; scanning: boolean };
export type ModelTotals = { agent: string; model: string; totals: Totals; last_seen_ms: number; cost: number | null };
export type SessionTotals = {
  agent: string;
  session: string;
  project: string | null;
  models: string[];
  first_ms: number;
  last_ms: number;
  totals: Totals;
  cost: number | null;
};
export type ProjectTotals = {
  project: string | null;
  agents: string[];
  sessions: number;
  last_ms: number;
  totals: Totals;
  cost: number | null;
};
export type AgentInfo = {
  id: string;
  name: string;
  enabled: boolean;
  roots: [string, boolean][];
  default_roots: string[];
  custom_path: string | null;
};
export type LimitWindow = {
  id: string;
  label: string;
  percent: number;
  resets_ms: number | null;
  length_ms: number;
  /** Ended since the last reading: usage since then is unknown. */
  reset: boolean;
  projected: number | null;
  runs_out_ms: number | null;
};
export type Limits = { agent: string; plan: string | null; fetched_ms: number; windows: LimitWindow[] };
export type ProviderSettings = { disabled: boolean; path: string | null };
export type RemoteSettings = { host: string; disabled: boolean };
export type RemoteInfo = {
  host: string;
  enabled: boolean;
  mirror: string;
  last_sync_ms: number | null;
  error: string | null;
  files: number;
  syncing: boolean;
};
export type Settings = {
  providers: Record<string, ProviderSettings>;
  include_cache: boolean;
  alert_daily: number | null;
  alert_monthly: number | null;
  /** Percentage of a subscription limit. */
  alert_limits: number | null;
  widget: boolean;
  remotes: RemoteSettings[];
};
export type Wrapped = {
  year: number;
  daily: DayStat[];
  hourly: number[];
  models: ModelTotals[];
  sessions: number;
  projects: ProjectTotals[];
  include_cache: boolean;
};
export type ScanProgress = { done: number; total: number };

/** Outside Tauri (plain `npm run dev`, screenshots) the app runs on sample data. */
export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return inTauri ? invoke<T>(cmd, args) : mock<T>(cmd, args);
}

export const api = {
  overview: () => call<Overview>("get_overview"),
  daily: (days: number) => call<DayStat[]>("get_daily", { days }),
  models: () => call<ModelTotals[]>("get_models"),
  sessions: (days: number, limit: number) => call<SessionTotals[]>("get_sessions", { days, limit }),
  projects: (days: number) => call<ProjectTotals[]>("get_projects", { days }),
  agents: () => call<AgentInfo[]>("get_agents"),
  limits: () => call<Limits[]>("get_limits"),
  refresh: () => call<void>("refresh"),
  settings: () => call<Settings>("get_settings"),
  setSettings: (settings: Settings) => call<void>("set_settings", { settings }),
  pricesUpdated: () => call<number | null>("get_prices_updated"),
  updatePrices: () => call<number>("update_prices"),
  wrapped: (year: number) => call<Wrapped>("get_wrapped", { year }),
  years: () => call<number[]>("get_years"),
  setWidget: (visible: boolean) => call<void>("set_widget", { visible }),
  openMain: () => call<void>("open_main"),
  remotes: () => call<RemoteInfo[]>("get_remotes"),
  syncRemotes: () => call<void>("sync_remotes"),
  update: () => call<string | null>("get_update"),
  installUpdate: () => call<void>("install_update"),
};

export function onEvent<T>(name: string, fn: (payload: T) => void): () => void {
  if (!inTauri) return () => {};
  let off: UnlistenFn | undefined;
  let dead = false;
  listen<T>(name, (e) => fn(e.payload)).then((u) => (dead ? u() : (off = u)));
  return () => {
    dead = true;
    off?.();
  };
}

export const sum = (t: Totals, includeCache: boolean) =>
  t.input + t.output + (includeCache ? t.cache_read + t.cache_write : 0);

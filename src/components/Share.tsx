import { useEffect, useMemo, useState } from "react";
import { sum, type Overview } from "../lib/api";
import { agentColor } from "../lib/agents";
import { parseDay } from "../lib/format";
import { shareText, slices, type ShareRange } from "../lib/share";
import { drawCard, toBlob, type CardData, type CardFormat } from "../lib/shareCard";

const weekday = new Intl.DateTimeFormat("fr-FR", { weekday: "short" });
const longDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric" });

export function ShareDialog({ overview, onClose }: { overview: Overview; onClose: () => void }) {
  const [range, setRange] = useState<ShareRange>("today");
  const [format, setFormat] = useState<CardFormat>("wide");
  const [preview, setPreview] = useState<string>("");
  const [flash, setFlash] = useState<string | null>(null);
  const cache = overview.include_cache;
  const period = range === "today" ? overview.summary.today : overview.summary.week;

  const data: CardData = useMemo(
    () => ({
      range,
      total: sum(period.totals, cache),
      slices: slices(period, cache),
      days: overview.daily.slice(-7).map((d) => ({
        label: weekday.format(parseDay(d.day)).replace(".", ""),
        value: d.by_agent.reduce((s, a) => s + sum(a.totals, cache), 0),
      })),
      date: longDate.format(new Date()),
    }),
    [range, period, cache, overview.daily],
  );
  const text = shareText(period, cache, range);

  useEffect(() => {
    let alive = true;
    document.fonts.ready.then(() => alive && setPreview(drawCard(data, format, agentColor).toDataURL("image/png")));
    return () => {
      alive = false;
    };
  }, [data, format]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const done = (msg: string) => {
    setFlash(msg);
    setTimeout(() => setFlash(null), 1800);
  };
  const fail = () => done("Échec de la copie");

  const copyImage = async () => {
    try {
      const blob = await toBlob(drawCard(data, format, agentColor));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      done("Image copiée");
    } catch {
      fail();
    }
  };
  const saveImage = async () => {
    const blob = await toBlob(drawCard(data, format, agentColor));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `tally-${range}-${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    done("Image enregistrée");
  };
  const copyText = () => navigator.clipboard.writeText(text).then(() => done("Texte copié"), fail);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-6" onClick={onClose}>
      <div className="rise flex w-full max-w-[640px] flex-col gap-4 rounded-2xl bg-panel p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-medium">Partager</h2>
          <button onClick={onClose} aria-label="Fermer" className="rounded-md px-2 text-ink-3 hover:text-ink">
            ✕
          </button>
        </div>

        <div className="flex gap-2">
          <Toggle value={range} onChange={setRange} options={[["today", "Aujourd'hui"], ["week", "7 jours"]]} />
          <Toggle value={format} onChange={setFormat} options={[["wide", "Large"], ["square", "Carré"]]} />
        </div>

        <div className="grid min-h-48 place-items-center overflow-hidden rounded-xl bg-panel-2">
          {preview && <img src={preview} alt="Aperçu de la carte" className={format === "square" ? "max-h-80" : "w-full"} />}
        </div>

        <div className="flex gap-2">
          <Action primary onClick={copyImage}>Copier l'image</Action>
          <Action onClick={saveImage}>Enregistrer</Action>
        </div>

        <div className="flex items-center gap-2 rounded-xl bg-panel-2 p-2 pl-3">
          <span className="flex-1 truncate text-[13px] text-ink-2 select-text">{text}</span>
          <Action onClick={copyText}>Copier le texte</Action>
        </div>

        <div className="h-4 text-center text-[12.5px] text-up">{flash}</div>
      </div>
    </div>
  );
}

function Toggle<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="flex rounded-lg bg-panel-2 p-0.5 text-[12.5px]">
      {options.map(([v, label]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={`rounded-md px-3 py-1 transition-colors ${v === value ? "bg-panel-3 text-ink" : "text-ink-2 hover:text-ink"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Action({ primary, onClick, children }: { primary?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-lg px-4 py-2 text-[13px] transition-colors active:scale-[0.98] ${
        primary ? "bg-ink text-[#0e0e11] hover:bg-ink-2" : "bg-panel-3 hover:bg-panel-2"
      }`}
    >
      {children}
    </button>
  );
}

import { useEffect, useMemo, useState } from "react";
import { toBlob } from "../lib/shareCard";
import { drawStory, loadStoryFonts } from "../lib/storyCard";
import type { WrappedSummary } from "../lib/wrapped";

/** Preview of the Wrapped story (1080×1920), to copy or save as a PNG. */
export function StoryDialog({ summary, onClose }: { summary: WrappedSummary; onClose: () => void }) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const url = useMemo(() => canvas?.toDataURL("image/png"), [canvas]);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadStoryFonts()
      .catch(() => undefined)
      .then(() => alive && setCanvas(drawStory(summary)));
    return () => {
      alive = false;
    };
  }, [summary]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const done = (msg: string) => {
    setFlash(msg);
    setTimeout(() => setFlash(null), 1800);
  };
  const copy = async () => {
    if (!canvas) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": toBlob(canvas) })]);
      done("Image copied");
    } catch {
      done("Could not copy the image");
    }
  };
  const save = async () => {
    if (!canvas) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await toBlob(canvas));
    a.download = `tally-wrapped-${summary.year}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    done("Image saved");
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-6" onClick={onClose}>
      <div className="rise flex max-h-full flex-col gap-4 rounded-2xl bg-panel p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-medium">Share your {summary.year} story</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-md px-2 text-ink-3 hover:text-ink">
            ✕
          </button>
        </div>

        <div className="grid aspect-[9/16] h-[min(62vh,600px)] place-items-center overflow-hidden rounded-xl bg-panel-2">
          {url ? (
            <img src={url} alt={`Tally Wrapped ${summary.year} story`} className="size-full object-contain" />
          ) : (
            <span className="text-[12.5px] text-ink-3">Drawing…</span>
          )}
        </div>

        <div className="flex gap-2">
          <button
            onClick={copy}
            disabled={!canvas}
            className="flex-1 rounded-lg bg-ink px-4 py-2 text-[13px] text-[#0e0e11] transition-colors hover:bg-ink-2 active:scale-[0.98] disabled:opacity-50"
          >
            Copy image
          </button>
          <button
            onClick={save}
            disabled={!canvas}
            className="flex-1 rounded-lg bg-panel-3 px-4 py-2 text-[13px] transition-colors hover:bg-panel-2 active:scale-[0.98] disabled:opacity-50"
          >
            Save PNG
          </button>
        </div>
        <div className="h-4 text-center text-[12.5px] text-up">{flash}</div>
      </div>
    </div>
  );
}

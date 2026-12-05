import { RANGE_LABEL, shareNumber, type ShareRange, type ShareSlice } from "./share";

export type CardFormat = "wide" | "square";
export const CARD_SIZE: Record<CardFormat, [number, number]> = { wide: [1200, 675], square: [1080, 1080] };

export type CardData = {
  range: ShareRange;
  total: number;
  slices: ShareSlice[];
  /** Last 7 days, oldest first: total tokens per day. */
  days: { label: string; value: number }[];
  date: string;
};

/** Resolve a `var(--x)` colour against the page, so the canvas uses the app palette. */
export function resolve(color: string): string {
  const m = color.match(/^var\((--[\w-]+)\)$/);
  if (!m) return color;
  return getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || "#c9c9d1";
}

/** Draw the share card on a fresh canvas (rendered at 1x of its pixel size, already high-res). */
export function drawCard(data: CardData, format: CardFormat, colorOf: (agent: string) => string): HTMLCanvasElement {
  const [W, H] = CARD_SIZE[format];
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d")!;
  const font = (w: number, s: number) => `${w} ${s}px "Inter Variable", system-ui, sans-serif`;
  const pad = format === "wide" ? 72 : 88;

  // Ground with a soft glow in the colour of the leading agent.
  c.fillStyle = "#0e0e11";
  c.fillRect(0, 0, W, H);
  const lead = data.slices[0] ? resolve(colorOf(data.slices[0].agent)) : "#8fd3a8";
  const glow = c.createRadialGradient(W * 0.85, -H * 0.1, 0, W * 0.85, -H * 0.1, W * 0.9);
  glow.addColorStop(0, hexAlpha(lead, 0.22));
  glow.addColorStop(1, hexAlpha(lead, 0));
  c.fillStyle = glow;
  c.fillRect(0, 0, W, H);

  // Header: brand + date.
  c.textBaseline = "alphabetic";
  c.fillStyle = "#ededf0";
  c.font = font(650, 30);
  c.fillText("tally", pad, pad + 22);
  c.fillStyle = "#6d6d78";
  c.font = font(500, 24);
  c.textAlign = "right";
  c.fillText(data.date, W - pad, pad + 22);
  c.textAlign = "left";

  // Big number.
  const bigY = format === "wide" ? 290 : 380;
  c.fillStyle = "#ededf0";
  c.font = font(700, format === "wide" ? 150 : 170);
  c.fillText(shareNumber(data.total), pad - 6, bigY);
  c.fillStyle = "#a3a3ad";
  c.font = font(500, 36);
  c.fillText(`tokens ${RANGE_LABEL[data.range]}`, pad, bigY + 62);

  // Agent split bar + legend.
  const barY = format === "wide" ? 430 : 560;
  const barW = W - pad * 2;
  const shown = data.slices.slice(0, 4);
  let x = pad;
  roundRect(c, pad, barY, barW, 18, 9);
  c.save();
  c.clip();
  c.fillStyle = "#202026";
  c.fillRect(pad, barY, barW, 18);
  for (const s of data.slices) {
    c.fillStyle = resolve(colorOf(s.agent));
    const w = s.share * barW;
    c.fillRect(x, barY, Math.max(w - 3, 0), 18);
    x += w;
  }
  c.restore();

  let lx = pad;
  const ly = barY + 66;
  for (const s of shown) {
    c.fillStyle = resolve(colorOf(s.agent));
    c.beginPath();
    c.arc(lx + 8, ly - 9, 8, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#ededf0";
    c.font = font(550, 28);
    c.fillText(s.name, lx + 26, ly);
    const nw = c.measureText(s.name).width;
    c.fillStyle = "#a3a3ad";
    c.font = font(500, 28);
    const pct = `${Math.round(s.share * 100)}%`;
    c.fillText(pct, lx + 34 + nw, ly);
    lx += 34 + nw + c.measureText(pct).width + 44;
  }

  // Last 7 days, today highlighted.
  if (data.days.length) {
    // Wide: to the right of the big number. Square: full width under the legend.
    const left = format === "wide" ? 720 : pad;
    const top = format === "wide" ? 160 : 720;
    const bottom = format === "wide" ? 330 : H - pad - 34;
    const width = W - pad - left;
    const h = bottom - top;
    const max = Math.max(1, ...data.days.map((d) => d.value));
    const gap = format === "wide" ? 10 : 14;
    const bw = (width - gap * (data.days.length - 1)) / data.days.length;
    data.days.forEach((d, i) => {
      const bh = Math.max(4, (d.value / max) * h);
      const bx = left + i * (bw + gap);
      c.fillStyle = i === data.days.length - 1 ? lead : "#2a2a31";
      roundRect(c, bx, bottom - bh, bw, bh, 6);
      c.fill();
      c.fillStyle = "#6d6d78";
      c.font = font(500, 20);
      c.textAlign = "center";
      c.fillText(d.label, bx + bw / 2, bottom + 30);
      c.textAlign = "left";
    });
  }
  if (format === "wide") {
    c.fillStyle = "#6d6d78";
    c.font = font(500, 22);
    c.fillText("Tracked locally with Tally", pad, H - pad);
  }

  return canvas;
}

export function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2));
}

function hexAlpha(hex: string, a: number): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return `rgba(143,211,168,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

export const toBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((ok, ko) => canvas.toBlob((b) => (b ? ok(b) : ko(new Error("PNG export failed"))), "image/png"));

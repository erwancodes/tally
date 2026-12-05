import { agentColor } from "./agents";
import { formatShortDay, money } from "./format";
import { shareNumber, shortAgent } from "./share";
import { resolve, roundRect } from "./shareCard";
import { heatLevels } from "./stats";
import { MONTHS, hourLabel, type WrappedSummary } from "./wrapped";

/** Instagram / TikTok story size, 9:16. */
export const STORY_SIZE: [number, number] = [1080, 1920];

const GROUND = "#0a0a0c";
const INK = "#ededf0";
const INK_2 = "#a3a3ad";
const INK_3 = "#6d6d78";
const IDLE = "#1c1c21"; // a day without activity
const LATER = "#111114"; // a day that has not happened yet
const BAR = "#2a2a31";
const ALPHA = [0, 0.4, 0.6, 0.8, 1];

type Run = [text: string, color: string];

/** Make sure the weights the story uses are loaded before drawing, or the canvas falls back to system-ui. */
export async function loadStoryFonts() {
  await Promise.all([500, 650, 750, 800].map((w) => document.fonts.load(`${w} 64px "Inter Variable"`)));
}

/** The year as one 1080×1920 poster: the total, the split by agent, four records and every day of the year. */
export function drawStory(s: WrappedSummary, colorOf: (agent: string) => string = agentColor, today = new Date()): HTMLCanvasElement {
  const [W, H] = STORY_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d")!;
  const pad = 72;
  const inner = W - pad * 2;
  const tint = (agent: string) => resolve(colorOf(agent));
  const accent = s.agents[0] ? tint(s.agents[0].agent) : INK;

  const set = (weight: number, size: number, tracking = 0) => {
    c.font = `${weight} ${size}px "Inter Variable", system-ui, sans-serif`;
    c.letterSpacing = `${tracking * size}px`;
  };
  /** Largest size up to `size` at which `text` fits in `max` pixels. */
  const fit = (text: string, weight: number, size: number, max: number, tracking = 0) => {
    for (; size > 16; size -= 2) {
      set(weight, size, tracking);
      if (c.measureText(text).width <= max) break;
    }
    return size;
  };
  const width = (parts: Run[]) => parts.reduce((w, [t]) => w + c.measureText(t).width, 0);
  const runs = (parts: Run[], x: number, y: number) => {
    for (const [t, color] of parts) {
      c.fillStyle = color;
      c.fillText(t, x, y);
      x += c.measureText(t).width;
    }
  };
  const text = (t: string, x: number, y: number, color: string, align: CanvasTextAlign = "left") => {
    c.textAlign = align;
    c.fillStyle = color;
    c.fillText(t, x, y);
    c.textAlign = "left";
  };

  c.fillStyle = GROUND;
  c.fillRect(0, 0, W, H);
  c.textBaseline = "alphabetic";

  // Header: the mark and the name, the edition on the right.
  let y = 124;
  drawMark(c, pad, y - 31, 36);
  set(650, 32, -0.02);
  text("Tally", pad + 52, y, INK);
  text(`Wrapped ${s.year}`, W - pad, y, INK_2, "right");

  // Hero: the total, as large as the width allows.
  y = 260;
  set(750, 72, -0.035);
  text(`In ${s.year} you burned`, pad, y, INK);
  const amount = shareNumber(s.total);
  const big = fit(amount, 800, 380, inner + 16, -0.055);
  y += 44 + big * 0.727;
  text(amount, pad - big * 0.035, y, accent);
  set(800, 128, -0.045);
  y += 132;
  text("tokens.", pad - 4, y, INK);

  const sub: Run[] =
    s.cost >= 0.01
      ? [["Worth about ", INK_2], [money(s.cost), INK], [" at API prices, over ", INK_2], [s.sessions.toLocaleString("en-US"), INK], [" sessions.", INK_2]]
      : [["Over ", INK_2], [s.sessions.toLocaleString("en-US"), INK], [" sessions.", INK_2]];
  for (let size = 36; size > 22; size--) {
    set(500, size, -0.01);
    if (width(sub) <= inner) break;
  }
  y += 72;
  runs(sub, pad, y);

  // Split by agent: one bar, then the legend.
  const shown = s.agents.filter((a) => Math.round(a.share * 100) >= 1).slice(0, 4);
  y += 46;
  const barH = 28;
  c.save();
  roundRect(c, pad, y, inner, barH, barH / 2);
  c.clip();
  c.fillStyle = IDLE;
  c.fillRect(pad, y, inner, barH);
  let x = pad;
  s.agents.forEach((a, i) => {
    const w = a.share * inner;
    c.fillStyle = tint(a.agent);
    c.fillRect(x, y, i === s.agents.length - 1 ? w : Math.max(0, w - 5), barH);
    x += w;
  });
  c.restore();

  // The legend stays on one line: it shrinks before it would wrap.
  const legend = shown.map((a) => ({ a, name: shortAgent(a.agent), pct: ` ${Math.round(a.share * 100)}%` }));
  const measure = (size: number) =>
    legend.map(({ name, pct }) => {
      set(600, size, -0.01);
      const nameW = c.measureText(name).width;
      set(500, size, -0.01);
      return { nameW, itemW: size + nameW + c.measureText(pct).width };
    });
  let lsize = 30;
  let sizes = measure(lsize);
  while (lsize > 22 && sizes.reduce((w, m) => w + m.itemW, 0) + (legend.length - 1) * lsize * 1.3 > inner) sizes = measure((lsize -= 1));
  y += barH + 52;
  x = pad;
  legend.forEach(({ a, name, pct }, i) => {
    const { nameW, itemW } = sizes[i];
    const sq = Math.round(lsize * 0.66);
    c.fillStyle = tint(a.agent);
    roundRect(c, x, y - sq - 1, sq, sq, 5);
    c.fill();
    set(600, lsize, -0.01);
    text(name, x + lsize, y, INK);
    set(500, lsize, -0.01);
    text(pct, x + lsize + nameW, y, INK_2);
    x += itemW + lsize * 1.3;
  });

  // Four records, two by two.
  const col = inner / 2;
  const stats = [
    { value: `${s.streaks.active}`, label: `active days out of ${s.days.length}` },
    { value: `${s.streaks.longest} ${s.streaks.longest === 1 ? "day" : "days"}`, label: "longest streak" },
    { value: s.record ? shareNumber(s.record.total) : "–", label: s.record ? `record day, ${formatShortDay(s.record.day)}` : "record day" },
    { value: hourLabel(s.topHour), label: "busiest hour", hours: true },
  ];
  y += 74;
  const rowTop = y;
  const ROW = 186;
  stats.forEach((st, i) => {
    const cx = pad + (i % 2) * col;
    const base = rowTop + Math.floor(i / 2) * ROW + 76;
    const size = fit(st.value, 800, 104, col - 32, -0.045);
    text(st.value, cx - size * 0.03, base, INK);
    const valueW = c.measureText(st.value).width;
    set(500, 30, -0.01);
    text(st.label, cx, base + 48, INK_2);
    // The busiest hour sits next to the day's 24 hours, the peak in the accent.
    if (st.hours) {
      const left = cx + valueW + 28;
      const right = pad + inner;
      const max = Math.max(1, ...s.hourly);
      const gap = 3;
      const bw = (right - left - gap * 23) / 24;
      if (bw >= 3)
        s.hourly.forEach((v, h) => {
          const bh = Math.max(4, (v / max) * 76);
          c.fillStyle = h === s.topHour ? accent : BAR;
          roundRect(c, left + h * (bw + gap), base - bh, bw, bh, Math.min(3, bw / 2));
          c.fill();
        });
    }
  });
  y = rowTop + ROW + 76 + 48;

  // Every day of the year: one row per month, one cell per day, tinted by the agent that led it.
  y += 90;
  set(750, 46, -0.03);
  text(`Every day of ${s.year}`, pad, y, INK);
  if (s.record) {
    set(500, 26, -0.01);
    const label = "record day";
    const lw = c.measureText(label).width;
    text(label, W - pad, y, INK_2, "right");
    c.fillStyle = INK;
    roundRect(c, W - pad - lw - 30, y - 19, 18, 18, 4);
    c.fill();
  }

  const level = heatLevels(s.days);
  const byDay = new Map(s.days.map((d) => [d.day, d]));
  const labelW = 70;
  const gap = 5;
  const cell = (inner - labelW - gap * 30) / 31;
  const top = y + 34;
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  for (let m = 0; m < 12; m++) {
    const rowY = top + m * (cell + gap);
    set(500, 24, 0);
    text(MONTHS[m], pad, rowY + cell / 2 + 8, INK_3);
    const length = new Date(s.year, m + 1, 0).getDate();
    for (let d = 1; d <= length; d++) {
      const date = new Date(s.year, m, d);
      const key = `${s.year}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const cx = pad + labelW + (d - 1) * (cell + gap);
      const day = byDay.get(key);
      const lvl = day ? level(day.total) : 0;
      roundRect(c, cx, rowY, cell, cell, 5);
      c.fillStyle = date > end ? LATER : IDLE;
      c.fill();
      if (!lvl || !day) continue;
      if (s.record?.day === key) c.fillStyle = INK;
      else {
        c.fillStyle = day.top ? tint(day.top) : INK_2;
        c.globalAlpha = ALPHA[lvl];
      }
      c.fill();
      c.globalAlpha = 1;
    }
  }

  // Footer.
  y = H - 84;
  set(500, 26, -0.01);
  text("Tracked locally with Tally", pad, y, INK_3);
  text("tally.erwanx.com", W - pad, y, INK_2, "right");

  return canvas;
}

/** The Tally icon without its tile: four tally strokes crossed by the fifth. */
function drawMark(c: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const k = size / 560;
  const px = (v: number) => x + (v - 232) * k;
  const py = (v: number) => y + (v - 272) * k;
  c.save();
  c.lineCap = "round";
  c.lineWidth = 72 * k;
  c.strokeStyle = "#8fd3a8";
  c.beginPath();
  for (const bx of [312, 432, 552, 672]) {
    c.moveTo(px(bx), py(272));
    c.lineTo(px(bx), py(752));
  }
  c.stroke();
  c.strokeStyle = "#a99cf2";
  c.beginPath();
  c.moveTo(px(232), py(660));
  c.lineTo(px(792), py(364));
  c.stroke();
  c.restore();
}

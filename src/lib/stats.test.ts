import { describe, expect, it } from "vitest";
import { compare, recordDay, streaks } from "./stats";

const d = (day: string, total: number) => ({ day, total });

describe("streaks", () => {
  it("counts runs and keeps the current one when today is still empty", () => {
    const rows = [d("a", 1), d("b", 1), d("c", 1), d("d", 0), d("e", 4), d("f", 2), d("g", 0)];
    expect(streaks(rows)).toEqual({ active: 5, longest: 3, current: 2 });
  });
  it("is zero without activity", () => {
    expect(streaks([d("a", 0), d("b", 0)])).toEqual({ active: 0, longest: 0, current: 0 });
    expect(recordDay([d("a", 0)])).toBeNull();
  });
});

describe("compare", () => {
  it("splits the two halves", () => {
    const t = (n: number) => ({ input: n, output: 0, cache_read: 0, cache_write: 0 });
    const rows = [1, 2, 3, 4].map((n, i) => ({ day: `d${i}`, by_agent: [{ agent: "x", totals: t(n) }] }));
    const c = compare(rows, 2, false);
    expect(c.previous.totals.input).toBe(3);
    expect(c.current.totals.input).toBe(7);
    expect(c.current.peak?.day).toBe("d3");
  });
});

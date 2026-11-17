import { describe, expect, it } from "vitest";
import type { Period } from "./api";
import { shareNumber, shareText } from "./share";

const t = (input: number, output = 0) => ({ input, output, cache_read: 0, cache_write: 0 });

const period: Period = {
  totals: t(12_400_000),
  previous: t(0),
  by_agent: [
    { agent: "codex", totals: t(2_728_000) },
    { agent: "claude-code", totals: t(8_432_000) },
    { agent: "kimi", totals: t(1_240_000) },
    { agent: "grok", totals: t(0) },
  ],
};

describe("shareNumber", () => {
  it("drops trailing zeros", () => {
    expect(shareNumber(12_400_000)).toBe("12.4M");
    expect(shareNumber(3_000_000)).toBe("3M");
    expect(shareNumber(12_340_000)).toBe("12.34M");
    expect(shareNumber(20_000)).toBe("20k");
    expect(shareNumber(1_234)).toBe("1,234");
  });
});

describe("shareText", () => {
  it("lists the top agents by share", () => {
    expect(shareText(period, false, "today")).toBe("🔥 12.4M tokens aujourd'hui · Claude 68% · Codex 22% · Kimi 10%");
  });
  it("handles an empty period", () => {
    expect(shareText({ totals: t(0), previous: t(0), by_agent: [] }, false, "week")).toBe("🔥 0 tokens ces 7 derniers jours");
  });
});

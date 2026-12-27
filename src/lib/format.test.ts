import { describe, expect, it } from "vitest";
import { clock, compact, percent, variation } from "./format";

describe("compact", () => {
  it("uses English grouping and suffixes", () => {
    expect(compact(999)).toBe("999");
    expect(compact(1234)).toBe("1,234");
    expect(compact(12_345)).toBe("12.3k");
    expect(compact(1_240_000)).toBe("1.24M");
    expect(compact(1_200_000_000)).toBe("1.2B");
  });
});

describe("clock", () => {
  it("names the day only when it is not today", () => {
    const now = new Date(2026, 11, 27, 9, 0).getTime();
    expect(clock(new Date(2026, 11, 27, 15, 5).getTime(), now)).toBe("at 15:05");
    expect(clock(new Date(2026, 11, 30, 22, 0).getTime(), now)).toBe("Wed at 22:00");
  });
});

describe("variation", () => {
  it("is null without a previous value", () => {
    expect(variation(10, 0)).toBeNull();
    expect(percent(variation(15, 10)!)).toBe("+50%");
  });
});

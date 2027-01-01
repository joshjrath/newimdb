import { describe, expect, it } from "vitest";
import { GOAL_LABEL, GOAL_METRICS } from "@/lib/repo/eco/prefs";
import { METRICS, METRIC_LABEL, money, fmtMinutes } from "@/lib/s4/track/labels";

describe("track client labels", () => {
  it("mirror the goal metrics exactly", () => {
    expect([...METRICS].sort()).toEqual([...GOAL_METRICS].sort());
    for (const m of GOAL_METRICS) expect(METRIC_LABEL[m as (typeof METRICS)[number]]).toBe(GOAL_LABEL[m]);
  });
  it("format recorded money and minutes without inventing values", () => {
    expect(money(null, "EUR")).toBeNull();
    expect(money(1999, "EUR")).toBe("19.99 EUR");
    expect(fmtMinutes(null)).toBe("—");
    expect(fmtMinutes(125)).toBe("2 h 5 min");
    expect(fmtMinutes(45)).toBe("45 min");
  });
});

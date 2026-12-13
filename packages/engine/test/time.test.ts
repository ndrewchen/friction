import { describe, expect, it } from "vitest";
import { inSchedule, nextPeriodStart, nextScheduleBoundary, parseDuration, periodKey } from "../src/index.ts";
import { at, MON_10AM } from "./helpers.ts";

describe("parseDuration", () => {
  it("parses seconds, minutes and hours", () => {
    expect(parseDuration("30s")).toBe(30_000);
    expect(parseDuration("10m")).toBe(600_000);
    expect(parseDuration("2h")).toBe(7_200_000);
  });
  it("rejects anything else", () => {
    for (const bad of ["10", "1d", "-5m", "1.5h", ""]) expect(() => parseDuration(bad)).toThrow();
  });
});

describe("schedules", () => {
  const work = [{ days: ["weekdays" as const], time: "09:00-17:00" }];

  it("covers start, excludes end", () => {
    expect(inSchedule(work, at(2026, 12, 14, 9, 0))).toBe(true);
    expect(inSchedule(work, at(2026, 12, 14, 16, 59))).toBe(true);
    expect(inSchedule(work, at(2026, 12, 14, 17, 0))).toBe(false);
    expect(inSchedule(work, at(2026, 12, 14, 8, 59))).toBe(false);
  });

  it("respects day sets", () => {
    expect(inSchedule(work, at(2026, 12, 19, 10))).toBe(false); // Saturday
    expect(inSchedule([{ days: ["weekends"] }], at(2026, 12, 19, 10))).toBe(true);
    expect(inSchedule([{ days: ["sat", "sun"] }], at(2026, 12, 20, 23, 59))).toBe(true);
    expect(inSchedule([{ days: ["daily"], time: "12:00-13:00" }], at(2026, 12, 20, 12, 30))).toBe(true);
    expect(inSchedule([{ time: "12:00-13:00" }], at(2026, 12, 20, 12, 30))).toBe(true);
  });

  it("wraps past midnight, belonging to the day it starts", () => {
    const night = [{ days: ["fri" as const], time: "22:00-06:00" }];
    expect(inSchedule(night, at(2026, 12, 18, 23, 0))).toBe(true); // Fri night
    expect(inSchedule(night, at(2026, 12, 19, 5, 59))).toBe(true); // Sat early morning
    expect(inSchedule(night, at(2026, 12, 19, 6, 0))).toBe(false);
    expect(inSchedule(night, at(2026, 12, 18, 3, 0))).toBe(false); // Fri early morning: Thu not included
  });

  it("matches any window", () => {
    const split = [{ time: "09:00-10:00" }, { time: "14:00-15:00" }];
    expect(inSchedule(split, at(2026, 12, 14, 14, 30))).toBe(true);
    expect(inSchedule(split, at(2026, 12, 14, 12, 0))).toBe(false);
  });

  it("finds the next boundary", () => {
    expect(nextScheduleBoundary(work, MON_10AM)).toBe(at(2026, 12, 14, 17, 0));
    expect(nextScheduleBoundary(work, at(2026, 12, 14, 18, 0))).toBe(at(2026, 12, 15, 0, 0));
  });
});

describe("reset periods", () => {
  it("weekly periods start Monday", () => {
    expect(periodKey("weekly", at(2026, 12, 20, 23))).toBe(periodKey("weekly", at(2026, 12, 14, 0)));
    expect(periodKey("weekly", at(2026, 12, 21, 0))).not.toBe(periodKey("weekly", at(2026, 12, 20, 23)));
    expect(nextPeriodStart("weekly", MON_10AM)).toBe(at(2026, 12, 21));
  });

  it("daily and hourly reset on local boundaries", () => {
    expect(nextPeriodStart("daily", MON_10AM)).toBe(at(2026, 12, 15));
    expect(nextPeriodStart("hourly", at(2026, 12, 14, 10, 59))).toBe(at(2026, 12, 14, 11));
  });

  it("days stay calendar days across DST changes", () => {
    // 2026-11-01 is 25 hours long in New York.
    expect(nextPeriodStart("daily", at(2026, 11, 1, 12))).toBe(at(2026, 11, 2));
    expect(nextPeriodStart("daily", at(2026, 11, 1, 12)) - at(2026, 11, 1)).toBe(25 * 3_600_000);
  });
});

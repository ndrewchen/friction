import { describe, expect, it } from "vitest";
import type { Config } from "@friction/engine";
import { addTrackedTime, countVisit } from "../src/lib/tracking.ts";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const config: Config = {
  version: 1,
  rules: [],
  counters: {
    news: { match: { sites: ["nytimes.com"] }, measure: "time", reset: "daily" },
    visits: { match: { sites: ["reddit.com"] }, measure: "visits", reset: "daily" },
  },
};
const today = String(at(14, 0));

describe("addTrackedTime", () => {
  it("adds the elapsed seconds to matching time counters only", () => {
    const next = addTrackedTime(config, {}, { url: "https://www.nytimes.com/a", since: at(14, 10) }, at(14, 10, 1));
    expect(next).toEqual({ news: { value: 60, period: today } });
    expect(addTrackedTime(config, {}, { url: "https://example.com/", since: at(14, 10) }, at(14, 10, 1))).toEqual({});
    expect(addTrackedTime(config, {}, null, at(14, 10))).toEqual({});
  });

  it("starts a new period from zero at the reset", () => {
    const counters = { news: { value: 900, period: String(at(13, 0)) } };
    const next = addTrackedTime(config, counters, { url: "https://nytimes.com/", since: at(13, 23, 59) }, at(14, 0, 1));
    expect(next.news).toEqual({ value: 60, period: today });
  });

  it("caps a segment that spans a sleep instead of counting hours", () => {
    const next = addTrackedTime(config, {}, { url: "https://nytimes.com/", since: at(14, 1) }, at(14, 9));
    expect(next.news!.value).toBe(120);
  });
});

describe("countVisit", () => {
  it("counts arriving from another site, not reloads or in-site navigation", () => {
    let c = countVisit(config, {}, undefined, "https://reddit.com/", at(14, 10));
    expect(c.visits).toEqual({ value: 1, period: today });
    c = countVisit(config, c, "https://reddit.com/", "https://reddit.com/r/all", at(14, 10));
    c = countVisit(config, c, "https://old.reddit.com/", "https://www.reddit.com/", at(14, 10));
    expect(c.visits!.value).toBe(1);
    c = countVisit(config, c, "https://example.com/", "https://reddit.com/", at(14, 11));
    expect(c.visits!.value).toBe(2);
    expect(countVisit(config, c, undefined, "https://example.com/", at(14, 11))).toBe(c);
  });
});

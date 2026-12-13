import { describe, expect, it } from "vitest";
import { evaluate, grantPass, nextChange, ruleVersion, type Rule } from "../src/index.ts";
import { at, config, MON_10AM, state } from "./helpers.ts";

const page = (url: string, tabId?: number) => ({ url, ...(tabId === undefined ? {} : { tabId }) });
const REDDIT = page("https://www.reddit.com/r/all", 7);

const block: Rule = { id: "block-x", match: { sites: ["reddit.com"] }, do: [{ block: { message: "No." } }] };
const hurdle: Rule = {
  id: "slow",
  match: { sites: ["reddit.com"] },
  do: [{ wait: { seconds: 10 } }, { ask: { prompt: "Why?" } }],
  pass: { for: "10m" },
};
const hide: Rule = { id: "hide", match: { sites: ["reddit.com"] }, do: [{ hide: { selectors: [".feed"] } }] };

describe("evaluate", () => {
  it("does nothing on unmatched pages", () => {
    const d = evaluate(config([block, hurdle, hide]), state(), page("https://example.com/"), MON_10AM);
    expect(d).toEqual({ blocked: null, hurdles: [], modifiers: [], rules: [] });
  });

  it("block wins over everything else", () => {
    const d = evaluate(config([hide, hurdle, block]), state(), REDDIT, MON_10AM);
    expect(d.blocked).toEqual({ ruleId: "block-x", message: "No." });
    expect(d.hurdles).toEqual([]);
    expect(d.modifiers).toEqual([]);
    expect(d.rules.map((r) => r.ruleId)).toEqual(["hide", "slow", "block-x"]);
  });

  it("runs hurdles in rule order and stacks modifiers", () => {
    const second: Rule = { ...hurdle, id: "type-it", do: [{ type: { text: "I choose this" } }] };
    const style: Rule = { id: "gray", match: { sites: ["*"] }, do: [{ style: { grayscale: 1 } }] };
    const d = evaluate(config([second, hide, hurdle, style]), state(), REDDIT, MON_10AM);
    expect(d.hurdles.map((h) => h.rule.id)).toEqual(["type-it", "slow"]);
    expect(d.modifiers.map((m) => m.ruleId)).toEqual(["hide", "gray"]);
  });

  it("ignores disabled rules", () => {
    expect(evaluate(config([{ ...block, enabled: false }]), state(), REDDIT, MON_10AM).blocked).toBeNull();
  });

  it("applies conditions: schedule, mode and counter must all hold", () => {
    const rule: Rule = {
      ...block,
      when: { schedule: [{ days: ["weekdays"], time: "09:00-17:00" }], mode: "focus" },
    };
    const cfg = config([rule], { modes: { focus: {} } });
    expect(evaluate(cfg, state(), REDDIT, MON_10AM).blocked).toBeNull(); // mode off
    const focus = state({ modes: { focus: { until: MON_10AM + 60_000 } } });
    expect(evaluate(cfg, focus, REDDIT, MON_10AM).blocked).not.toBeNull();
    expect(evaluate(cfg, focus, REDDIT, MON_10AM + 60_000).blocked).toBeNull(); // manual activation ended
    expect(evaluate(cfg, state({ modes: { focus: { until: at(2026, 12, 14, 18) } } }), REDDIT, at(2026, 12, 14, 17)).blocked).toBeNull(); // outside schedule
  });

  it("a scheduled mode is active without a manual start", () => {
    const cfg = config([{ ...block, when: { mode: "am" } }], { modes: { am: { schedule: [{ time: "09:00-12:00" }] } } });
    expect(evaluate(cfg, state(), REDDIT, MON_10AM).blocked).not.toBeNull();
    expect(evaluate(cfg, state(), REDDIT, at(2026, 12, 14, 13)).blocked).toBeNull();
  });
});

describe("passes", () => {
  const cfg = config([hurdle]);

  it("a valid pass skips the hurdles until it expires", () => {
    const pass = grantPass(hurdle, REDDIT, MON_10AM);
    const s = state({ passes: [pass] });
    expect(evaluate(cfg, s, REDDIT, MON_10AM + 1000).hurdles).toEqual([]);
    expect(evaluate(cfg, s, REDDIT, MON_10AM + 1000).rules[0]?.status).toBe("passed");
    expect(evaluate(cfg, s, REDDIT, MON_10AM + 10 * 60_000).hurdles).toHaveLength(1);
  });

  it("site scope covers only the visited host; rule scope covers every matched page", () => {
    const pass = grantPass(hurdle, REDDIT, MON_10AM);
    const old = page("https://old.reddit.com/", 7);
    expect(evaluate(cfg, state({ passes: [pass] }), old, MON_10AM).hurdles).toHaveLength(1);
    const ruleScoped = { ...hurdle, pass: { for: "10m" as const, scope: "rule" as const } };
    const p2 = grantPass(ruleScoped, REDDIT, MON_10AM);
    expect(evaluate(config([ruleScoped]), state({ passes: [p2] }), old, MON_10AM).hurdles).toEqual([]);
  });

  it("without `for`, a pass lasts for the visit: only in the tab it was granted in", () => {
    const visit = { ...hurdle, pass: {} };
    const pass = grantPass(visit, REDDIT, MON_10AM);
    expect(pass.until).toBeNull();
    expect(pass.tabId).toBe(7);
    expect(evaluate(config([visit]), state({ passes: [pass] }), REDDIT, MON_10AM + 3_600_000).hurdles).toEqual([]);
    expect(evaluate(config([visit]), state({ passes: [pass] }), page(REDDIT.url, 8), MON_10AM).hurdles).toHaveLength(1);
  });

  it("editing what a rule does cancels its passes; editing its description does not", () => {
    const pass = grantPass(hurdle, REDDIT, MON_10AM);
    const s = state({ passes: [pass] });
    const described = { ...hurdle, description: "now with words" };
    expect(evaluate(config([described]), s, REDDIT, MON_10AM).hurdles).toEqual([]);
    const harder = { ...hurdle, do: [{ wait: { seconds: 30 } }] };
    expect(evaluate(config([harder]), s, REDDIT, MON_10AM).hurdles).toHaveLength(1);
  });

  it("rule versions do not depend on key order", () => {
    const reordered: Rule = { pass: { scope: "site", for: "10m" }, do: hurdle.do, match: { sites: ["reddit.com"] }, id: "slow" };
    expect(ruleVersion(reordered)).toBe(ruleVersion({ ...hurdle, pass: { for: "10m", scope: "site" } }));
  });
});

describe("wait.grow", () => {
  const growing: Rule = {
    id: "grow",
    match: { sites: ["reddit.com"] },
    do: [{ wait: { seconds: 5, grow: { add: 5, max: 20 } } }],
    pass: { for: "1m" },
  };
  const waitOf = (d: ReturnType<typeof evaluate>) => (d.hurdles[0]?.steps[0] as { wait: { seconds: number } }).wait.seconds;

  it("grows with passes granted today, capped at max, resetting at midnight", () => {
    const passes = [0, 1, 2].map((i) => grantPass(growing, REDDIT, MON_10AM - (i + 2) * 60_000));
    expect(waitOf(evaluate(config([growing]), state(), REDDIT, MON_10AM))).toBe(5);
    expect(waitOf(evaluate(config([growing]), state({ passes: passes.slice(0, 2) }), REDDIT, MON_10AM))).toBe(15);
    expect(waitOf(evaluate(config([growing]), state({ passes }), REDDIT, MON_10AM))).toBe(20);
    expect(waitOf(evaluate(config([growing]), state({ passes }), REDDIT, at(2026, 12, 15, 9)))).toBe(5);
  });

  it("can grow with a visits counter instead", () => {
    const rule = { ...growing, do: [{ wait: { seconds: 5, grow: { add: 2, counter: "visits" } } }] };
    const cfg = config([rule], { counters: { visits: { match: { sites: ["reddit.com"] }, measure: "visits", reset: "daily" } } });
    const s = state({ counters: { visits: { value: 4, period: String(at(2026, 12, 14)) } } });
    expect(waitOf(evaluate(cfg, s, REDDIT, MON_10AM))).toBe(13);
  });
});

describe("counters", () => {
  const news = { match: { sites: ["nytimes.com"] }, measure: "time" as const, reset: "daily" as const };
  const budget: Rule = { id: "budget", match: { sites: ["nytimes.com"] }, when: { counter: { name: "news", reached: "20m" } }, do: [{ block: {} }] };
  const cfg = config([budget], { counters: { news } });
  const NYT = page("https://www.nytimes.com/");
  const today = String(at(2026, 12, 14));

  it("blocks once the stored value reaches the threshold", () => {
    expect(evaluate(cfg, state({ counters: { news: { value: 1199, period: today } } }), NYT, MON_10AM).blocked).toBeNull();
    expect(evaluate(cfg, state({ counters: { news: { value: 1200, period: today } } }), NYT, MON_10AM).blocked).not.toBeNull();
  });

  it("a value from an earlier period counts as zero", () => {
    const yesterday = String(at(2026, 12, 13));
    expect(evaluate(cfg, state({ counters: { news: { value: 9999, period: yesterday } } }), NYT, MON_10AM).blocked).toBeNull();
  });

  it("includes the live timed segment, and predicts when the budget runs out", () => {
    const s = state({ counters: { news: { value: 1140, period: today } }, tracking: { url: NYT.url, since: MON_10AM } });
    expect(evaluate(cfg, s, NYT, MON_10AM + 59_000).blocked).toBeNull();
    expect(evaluate(cfg, s, NYT, MON_10AM + 60_000).blocked).not.toBeNull();
    expect(nextChange(cfg, s, NYT, MON_10AM)).toBe(MON_10AM + 60_000);
  });

  it("does not count a stretch longer than two minutes, which means the computer slept", () => {
    const s = state({ counters: { news: { value: 0, period: today } }, tracking: { url: NYT.url, since: MON_10AM - 3 * 3_600_000 } });
    expect(evaluate(cfg, s, NYT, MON_10AM).blocked).toBeNull();
  });

  it("time on other sites does not count", () => {
    const s = state({ counters: { news: { value: 1140, period: today } }, tracking: { url: "https://example.com/", since: MON_10AM } });
    expect(evaluate(cfg, s, NYT, MON_10AM + 3_600_000).blocked).toBeNull();
  });
});

describe("nextChange", () => {
  it("returns the earliest pending change for the page", () => {
    const rule: Rule = { ...block, when: { schedule: [{ time: "09:00-17:00" }] } };
    expect(nextChange(config([rule]), state(), REDDIT, MON_10AM)).toBe(at(2026, 12, 14, 17));
    const pass = grantPass(hurdle, REDDIT, MON_10AM);
    expect(nextChange(config([rule, hurdle]), state({ passes: [pass] }), REDDIT, MON_10AM)).toBe(MON_10AM + 600_000);
  });

  it("includes manual mode expiry", () => {
    const cfg = config([{ ...block, when: { mode: "lockdown" } }], { modes: { lockdown: {} } });
    expect(nextChange(cfg, state({ modes: { lockdown: { until: MON_10AM + 5000 } } }), REDDIT, MON_10AM)).toBe(MON_10AM + 5000);
  });

  it("is null when nothing can change", () => {
    expect(nextChange(config([block]), state(), REDDIT, MON_10AM)).toBeNull();
    expect(nextChange(config([block]), state(), page("https://example.com/"), MON_10AM)).toBeNull();
  });
});

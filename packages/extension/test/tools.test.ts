import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { emptyState, type Config, type State } from "@friction/engine";
import type { FrictionEvent } from "../src/lib/events.ts";
import { createTools } from "../src/lib/tools.ts";

const NOW = new Date(2026, 11, 14, 10, 0).getTime(); // Monday 10:00
const example: Config = JSON.parse(readFileSync(new URL("../../../examples/example.config.json", import.meta.url), "utf8"));

let saved: Config;
let state: State;
let saves: number;
let events: FrictionEvent[];
let reloads: number;

const tools = () =>
  createTools({
    now: () => NOW,
    getConfig: async () => structuredClone(saved),
    saveConfig: async (c) => {
      saved = structuredClone(c);
      saves++;
    },
    getState: async () => state,
    setManualMode: async (name, until) => {
      if (until === null) delete state.modes[name];
      else state.modes[name] = { until };
    },
    recentEvents: async (n) => events.slice(-n),
    reload: () => void reloads++,
  });

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const tool = tools().find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.execute(args, { signal: new AbortController().signal });
}

beforeEach(() => {
  saved = { version: 1, rules: [] };
  state = emptyState();
  saves = 0;
  events = [];
  reloads = 0;
});

describe("tool definitions", () => {
  it("are prefixed and described, with object input schemas", () => {
    for (const t of tools()) {
      expect(t.name).toMatch(/^friction_[a-z_]+$/);
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object");
    }
  });
});

describe("config tools", () => {
  it("round-trips a config exactly", async () => {
    await call("friction_set_config", { config: example });
    const { config, ruleKinds } = await call("friction_get_config");
    expect(config).toEqual(example);
    expect(ruleKinds).toMatchObject({ "no-social-workday": "gate", "reddit-friction": "hurdle", "youtube-declutter": "modifier" });
  });

  it("rejects an invalid config with readable errors and saves nothing", async () => {
    const bad = { version: 1, rules: [{ id: "a", match: { sites: ["x.com"] }, do: [{ redirect: {} }] }] };
    await expect(call("friction_set_config", { config: bad })).rejects.toThrow(/Invalid config:\n {2}\/rules\/0/);
    expect(saves).toBe(0);
  });

  it("dry_run validates and returns the result without saving", async () => {
    const r = await call("friction_set_config", { config: example, dry_run: true });
    expect(r.saved).toBe(false);
    expect(saves).toBe(0);
  });

  it("upsert replaces a rule in place, appends new ones, or inserts before another", async () => {
    await call("friction_set_config", { config: example });
    const ids = () => saved.rules.map((r) => r.id);
    const original = ids();

    await call("friction_upsert_rule", { rule: { id: "reddit-friction", match: { sites: ["reddit.com"] }, do: [{ block: {} }] } });
    expect(ids()).toEqual(original);
    expect(saved.rules.find((r) => r.id === "reddit-friction")?.do).toEqual([{ block: {} }]);

    await call("friction_upsert_rule", { rule: { id: "new-one", match: { sites: ["a.com"] }, do: [{ block: {} }] } });
    expect(ids().at(-1)).toBe("new-one");

    await call("friction_upsert_rule", { rule: { id: "first", match: { sites: ["b.com"] }, do: [{ block: {} }] }, before: original[0] });
    expect(ids()[0]).toBe("first");

    await expect(call("friction_upsert_rule", { rule: { id: "x", match: { sites: ["b.com"] }, do: [{ block: {} }] }, before: "nope" })).rejects.toThrow(/No rule "nope"/);
  });

  it("delete removes a rule, and refuses unknown ids", async () => {
    await call("friction_set_config", { config: example });
    await call("friction_delete_rule", { id: "lockdown" });
    expect(saved.rules.some((r) => r.id === "lockdown")).toBe(false);
    await expect(call("friction_delete_rule", { id: "lockdown" })).rejects.toThrow(/No rule/);
  });

  it("will not delete a counter that rules still use", async () => {
    await call("friction_set_config", { config: example });
    await expect(call("friction_set_counter", { name: "news", counter: null })).rejects.toThrow(/unknown counter "news"/);
    await call("friction_set_counter", { name: "social", counter: { match: { sites: ["x.com"] }, measure: "visits", reset: "daily" } });
    expect(saved.counters?.social?.measure).toBe("visits");
  });
});

describe("modes", () => {
  beforeEach(async () => {
    await call("friction_set_config", { config: example });
  });

  it("starting a mode makes its rules apply; stopping it ends that", async () => {
    expect((await call("friction_test", { url: "https://example.com/" })).outcome).toBe("allowed");
    const started = await call("friction_start_mode", { name: "lockdown", for: "2h" });
    expect(started.activeUntil).toBe(new Date(NOW + 7_200_000).toISOString());
    const t = await call("friction_test", { url: "https://example.com/" });
    expect(t.outcome).toBe("blocked");
    expect(t.blocked.ruleId).toBe("lockdown");
    expect(t.nextChange).toBe(new Date(NOW + 7_200_000).toISOString());
    expect((await call("friction_test", { url: "https://github.com/" })).outcome).toBe("allowed");

    expect(await call("friction_stop_mode", { name: "lockdown" })).toEqual({ mode: "lockdown", stillActive: false });
    expect((await call("friction_test", { url: "https://example.com/" })).outcome).toBe("allowed");
  });

  it("refuses undefined modes and bad durations", async () => {
    await expect(call("friction_start_mode", { name: "nope", for: "1h" })).rejects.toThrow(/No mode "nope"/);
    await expect(call("friction_start_mode", { name: "lockdown", for: "forever" })).rejects.toThrow(/duration/);
  });
});

describe("friction_test", () => {
  beforeEach(async () => {
    await call("friction_set_config", { config: example });
  });

  it("explains the decision and the rules behind it", async () => {
    const t = await call("friction_test", { url: "https://www.reddit.com/r/all" });
    expect(t.outcome).toBe("hurdles");
    expect(t.hurdles).toEqual([
      { ruleId: "reddit-friction", steps: [{ wait: { seconds: 5 } }, { ask: { prompt: "What are you looking for?", min_chars: 10 } }] },
    ]);
    expect((await call("friction_test", { url: "https://reddit.com/r/learnprogramming/comments/1" })).outcome).toBe("allowed");
  });

  it("evaluates at another time", async () => {
    expect((await call("friction_test", { url: "https://x.com/" })).outcome).toBe("blocked");
    expect((await call("friction_test", { url: "https://x.com/", at: "2026-12-19T10:00" })).outcome).toBe("allowed"); // Saturday
    await expect(call("friction_test", { url: "https://x.com/", at: "someday" })).rejects.toThrow(/not a date/);
  });
});

describe("friction_reload", () => {
  it("restarts the extension", async () => {
    expect(await call("friction_reload")).toEqual({ reloading: true });
    expect(reloads).toBe(1);
  });
});

describe("friction_get_stats", () => {
  it("reports counter values with units, active modes and recent events", async () => {
    await call("friction_set_config", { config: example });
    state.counters.news = { value: 600, period: String(new Date(2026, 11, 14).getTime()) };
    state.modes.lockdown = { until: NOW + 1000 };
    events = [{ at: NOW - 1000, type: "blocked", ruleId: "lockdown", url: "https://a.com/" }];
    const stats = await call("friction_get_stats");
    expect(stats.counters.news).toEqual({ value: 600, unit: "seconds", reset: "daily" });
    expect(stats.counters["reddit-visits"]).toEqual({ value: 0, unit: "visits", reset: "daily" });
    expect(stats.activeModes).toEqual(["lockdown"]);
    expect(stats.recentEvents).toEqual([{ at: new Date(NOW - 1000).toISOString(), type: "blocked", ruleId: "lockdown", url: "https://a.com/" }]);
  });
});

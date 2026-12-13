import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateConfig } from "../src/index.ts";

const example = JSON.parse(readFileSync(new URL("../../../examples/example.config.json", import.meta.url), "utf8"));
const withRules = (rules: unknown[], extra: object = {}) => ({ version: 1, rules, ...extra });
const errorsOf = (input: unknown) => {
  const r = validateConfig(input);
  return r.ok ? [] : r.errors;
};

describe("validateConfig", () => {
  it("accepts the example config", () => {
    expect(errorsOf(example)).toEqual([]);
  });

  it.each([
    ["an unknown step", { id: "a", match: { sites: ["x.com"] }, do: [{ redirect: { to: "y.com" } }] }],
    ["two keys in one step", { id: "a", match: { sites: ["x.com"] }, do: [{ block: {}, wait: { seconds: 1 } }] }],
    ["type with both text and random", { id: "a", match: { sites: ["x.com"] }, do: [{ type: { text: "x", random: 5 } }] }],
    ["a bad duration", { id: "a", match: { sites: ["x.com"] }, do: [{ wait: { seconds: 1 } }], pass: { for: "1 day" } }],
    ["a match with only except", { id: "a", match: { except: ["x.com"] }, do: [{ block: {} }] }],
    ["a bad time range", { id: "a", match: { sites: ["x.com"] }, when: { schedule: [{ time: "9-5" }] }, do: [{ block: {} }] }],
    ["an unknown field", { id: "a", match: { sites: ["x.com"] }, do: [{ block: {} }], lock: true }],
    ["an invalid id", { id: "Has Spaces", match: { sites: ["x.com"] }, do: [{ block: {} }] }],
    ["an empty do", { id: "a", match: { sites: ["x.com"] }, do: [] }],
  ])("rejects %s", (_, rule) => {
    expect(errorsOf(withRules([rule])).length).toBeGreaterThan(0);
  });

  it("points at the offending location", () => {
    const errors = errorsOf(withRules([{ id: "a", match: { sites: ["x.com"] }, do: [{ wait: { seconds: 0 } }] }]));
    expect(errors.some((e) => e.path.startsWith("/rules/0/do/0"))).toBe(true);
  });

  it("checks references the schema cannot", () => {
    const counters = { t: { match: { sites: ["x.com"] }, measure: "time", reset: "daily" } };
    const cases: [unknown, string][] = [
      [withRules([{ id: "a", match: { sites: ["x.com"] }, do: [{ block: {} }] }, { id: "a", match: { sites: ["y.com"] }, do: [{ block: {} }] }]), "/rules/1/id"],
      [withRules([{ id: "a", match: { sites: ["x.com"] }, when: { mode: "nope" }, do: [{ block: {} }] }]), "/rules/0/when/mode"],
      [withRules([{ id: "a", match: { sites: ["x.com"] }, when: { counter: { name: "nope", reached: 1 } }, do: [{ block: {} }] }]), "/rules/0/when/counter/name"],
      [withRules([{ id: "a", match: { sites: ["x.com"] }, when: { counter: { name: "t", reached: 3 } }, do: [{ block: {} }] }], { counters }), "/rules/0/when/counter/reached"],
      [withRules([{ id: "a", match: { sites: ["x.com"] }, do: [{ wait: { seconds: 1, grow: { add: 1, counter: "t" } } }] }], { counters }), "/rules/0/do/0/wait/grow/counter"],
      [withRules([{ id: "a", match: { sites: ["x.com"] }, do: [{ show: { timer: "nope" } }] }]), "/rules/0/do/0/show/timer"],
      [withRules([{ id: "a", match: { sites: ["x.com"] }, do: [{ block: {} }], pass: { for: "1m" } }]), "/rules/0/pass"],
    ];
    for (const [input, path] of cases) expect(errorsOf(input).map((e) => e.path)).toContain(path);
  });
});

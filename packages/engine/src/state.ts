import { matches, parseUrl } from "./match.ts";
import { inSchedule, parseDuration, periodKey, periodStart, startOfDay } from "./time.ts";
import type { Config, Counter, Duration, Page, Pass, Rule, RuleKind, State, Tracking } from "./types.ts";

/** JSON with object keys sorted, so equal values always serialize the same way. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * Identifies what a rule does. Passes are tied to it: editing `match`, `when`, `do` or `pass` cancels
 * the rule's passes; editing `description` or `enabled` does not. Independent of key order.
 */
export function ruleVersion(rule: Rule): string {
  return fnv1a(canonicalJson({ match: rule.match, when: rule.when, do: rule.do, pass: rule.pass }));
}

export function ruleKind(rule: Rule): RuleKind {
  if (rule.do.some((s) => "block" in s)) return "gate";
  if (rule.do.some((s) => "wait" in s || "ask" in s || "type" in s)) return "hurdle";
  return "modifier";
}

/**
 * Longest stretch of time counted at once. The extension records tracked time at least every
 * minute while the user is active, so anything longer means the computer slept.
 */
export const MAX_SEGMENT_MS = 120_000;

/** Start of the part of a timed segment that counts toward a counter right now: within the current period, at most MAX_SEGMENT_MS back. */
export function countedSince(tracking: Tracking, reset: Counter["reset"], now: number): number {
  return Math.max(tracking.since, periodStart(reset, now), now - MAX_SEGMENT_MS);
}

/** A counter's current value: seconds for `time`, visits for `visits`. Includes the live timed segment. */
export function counterValue(config: Config, state: State, name: string, now: number): number {
  const counter = config.counters?.[name];
  if (!counter) return 0;
  const stored = state.counters[name];
  let value = stored && stored.period === periodKey(counter.reset, now) ? stored.value : 0;
  const t = state.tracking;
  if (counter.measure === "time" && t && t.since < now && matches(counter.match, t.url)) {
    value += (now - countedSince(t, counter.reset, now)) / 1000;
  }
  return value;
}

/** `reached` in counter units: a duration in seconds, or a visit count. */
export function thresholdValue(reached: Duration | number): number {
  return typeof reached === "number" ? reached : parseDuration(reached) / 1000;
}

export function modeActive(config: Config, state: State, name: string, now: number): boolean {
  const mode = config.modes?.[name];
  if (!mode) return false;
  if (mode.schedule && inSchedule(mode.schedule, now)) return true;
  return (state.modes[name]?.until ?? 0) > now;
}

export function passValid(pass: Pass, rule: Rule, page: Page, now: number): boolean {
  if (pass.ruleId !== rule.id || pass.version !== ruleVersion(rule)) return false;
  if (pass.until === null ? pass.tabId === undefined || pass.tabId !== page.tabId : pass.until <= now) return false;
  if (pass.scope === "rule") return true;
  return parseUrl(page.url)?.host === pass.host;
}

/** Passes granted for this rule since local midnight (any version). Drives the default `wait.grow`. */
export function passesToday(state: State, ruleId: string, now: number): number {
  const midnight = startOfDay(now);
  return state.passes.filter((p) => p.ruleId === ruleId && p.grantedAt >= midnight).length;
}

/** The pass a rule grants once its hurdles are cleared on `page`. */
export function grantPass(rule: Rule, page: Page, now: number): Pass {
  return {
    ruleId: rule.id,
    version: ruleVersion(rule),
    scope: rule.pass?.scope ?? "site",
    host: parseUrl(page.url)?.host ?? "",
    grantedAt: now,
    until: rule.pass?.for ? now + parseDuration(rule.pass.for) : null,
    ...(rule.pass?.for || page.tabId === undefined ? {} : { tabId: page.tabId }),
  };
}

/** Drop passes that can never be valid again, keeping today's for `wait.grow` counting. */
export function prunePasses(config: Config, passes: Pass[], now: number): Pass[] {
  const midnight = startOfDay(now);
  const versions = new Map(config.rules.map((r) => [r.id, ruleVersion(r)]));
  return passes.filter((p) => {
    const live = versions.get(p.ruleId) === p.version && (p.until === null || p.until > now);
    return live || p.grantedAt >= midnight;
  });
}

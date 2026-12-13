import { matches } from "./match.ts";
import { counterValue, modeActive, passesToday, passValid, ruleKind, thresholdValue } from "./state.ts";
import { inSchedule, nextPeriodStart, nextScheduleBoundary } from "./time.ts";
import type { Config, HurdleStep, ModifierStep, Page, Rule, RuleKind, State, Window } from "./types.ts";

export interface RuleResult {
  ruleId: string;
  kind: RuleKind;
  /** "applies": the rule acts on the page. "passed": its hurdles were cleared and the pass is still valid. */
  status: "applies" | "passed";
}

export interface Decision {
  /** Set when any applicable rule blocks. Nothing else runs then. */
  blocked: { ruleId: string; message?: string } | null;
  /** Rules whose hurdles must run, in rule order. `wait` seconds already include `grow`. */
  hurdles: { rule: Rule; steps: HurdleStep[] }[];
  /** Modifiers from every applicable rule, regardless of passes. */
  modifiers: { ruleId: string; step: ModifierStep }[];
  /** Every enabled rule whose match and conditions hold. */
  rules: RuleResult[];
}

function conditionsHold(config: Config, state: State, rule: Rule, now: number): boolean {
  const w = rule.when;
  if (!w) return true;
  if (w.schedule && !inSchedule(w.schedule, now)) return false;
  if (w.mode && !modeActive(config, state, w.mode, now)) return false;
  if (w.counter && counterValue(config, state, w.counter.name, now) < thresholdValue(w.counter.reached)) return false;
  return true;
}

export function applicableRules(config: Config, state: State, page: Page, now: number): Rule[] {
  return config.rules.filter(
    (r) => r.enabled !== false && matches(r.match, page.url, page.title) && conditionsHold(config, state, r, now),
  );
}

function effectiveWait(config: Config, state: State, rule: Rule, step: HurdleStep, now: number): HurdleStep {
  if (!("wait" in step) || !step.wait.grow) return step;
  const { add, max, counter } = step.wait.grow;
  const n = counter ? counterValue(config, state, counter, now) : passesToday(state, rule.id, now);
  const seconds = step.wait.seconds + add * Math.floor(n);
  return { wait: { seconds: Math.min(seconds, max ?? Infinity) } };
}

/** What should happen on `page` at `now`. Pure: same inputs, same decision. */
export function evaluate(config: Config, state: State, page: Page, now: number): Decision {
  const decision: Decision = { blocked: null, hurdles: [], modifiers: [], rules: [] };
  for (const rule of applicableRules(config, state, page, now)) {
    const kind = ruleKind(rule);
    const passed = kind === "hurdle" && state.passes.some((p) => passValid(p, rule, page, now));
    decision.rules.push({ ruleId: rule.id, kind, status: passed ? "passed" : "applies" });

    for (const step of rule.do) {
      if ("block" in step) {
        decision.blocked ??= { ruleId: rule.id, ...(step.block.message ? { message: step.block.message } : {}) };
      } else if ("hide" in step || "style" in step || "show" in step) {
        decision.modifiers.push({ ruleId: rule.id, step });
      }
    }
    if (kind === "hurdle" && !passed) {
      const steps = rule.do
        .filter((s): s is HurdleStep => "wait" in s || "ask" in s || "type" in s)
        .map((s) => effectiveWait(config, state, rule, s, now));
      decision.hurdles.push({ rule, steps });
    }
  }
  if (decision.blocked) {
    decision.hurdles = [];
    decision.modifiers = [];
  }
  return decision;
}

/**
 * The earliest time after `now` at which evaluate() could return something different for `page`
 * without any write to config or state: a schedule boundary, a mode or pass expiring, a counter
 * resetting, or the live timed segment reaching a counter threshold. Null if nothing is pending.
 */
export function nextChange(config: Config, state: State, page: Page, now: number): number | null {
  const times: (number | null)[] = [];
  const schedules: Window[][] = [];
  const counterNames = new Set<string>();

  for (const rule of config.rules) {
    if (rule.enabled === false || !matches(rule.match, page.url, page.title)) continue;
    if (rule.when?.schedule) schedules.push(rule.when.schedule);
    if (rule.when?.mode) {
      const mode = config.modes?.[rule.when.mode];
      if (mode?.schedule) schedules.push(mode.schedule);
      const until = state.modes[rule.when.mode]?.until;
      if (until && until > now) times.push(until);
    }
    if (rule.when?.counter) {
      counterNames.add(rule.when.counter.name);
      const { name, reached } = rule.when.counter;
      const counter = config.counters?.[name];
      const t = state.tracking;
      const value = counterValue(config, state, name, now);
      const target = thresholdValue(reached);
      if (counter?.measure === "time" && t && matches(counter.match, t.url) && value < target) {
        times.push(now + Math.ceil((target - value) * 1000));
      }
    }
    for (const step of rule.do) {
      if ("wait" in step && step.wait.grow?.counter) counterNames.add(step.wait.grow.counter);
    }
    for (const p of state.passes) {
      if (p.ruleId === rule.id && p.until !== null && p.until > now) times.push(p.until);
    }
  }
  for (const s of schedules) times.push(nextScheduleBoundary(s, now));
  for (const name of counterNames) {
    const counter = config.counters?.[name];
    if (counter) times.push(nextPeriodStart(counter.reset, now));
  }
  const future = times.filter((t): t is number => t !== null && t > now);
  return future.length ? Math.min(...future) : null;
}

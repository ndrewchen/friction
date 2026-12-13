// Config types mirror schema/config.schema.json. See docs/primitives.md for semantics.

export type Duration = `${number}${"s" | "m" | "h"}`;
export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun" | "weekdays" | "weekends" | "daily";

export interface Window {
  days?: Day[];
  /** "HH:MM-HH:MM" local time; end before start wraps past midnight. */
  time?: string;
}

export interface Match {
  sites?: string[];
  except?: string[];
  keywords?: string[];
}

export interface When {
  schedule?: Window[];
  mode?: string;
  counter?: { name: string; reached: Duration | number };
}

export type BlockStep = { block: { message?: string } };
export type WaitStep = { wait: { seconds: number; grow?: { add: number; max?: number; counter?: string } } };
export type AskStep = { ask: { prompt: string; min_chars?: number } };
export type TypeStep = { type: { text: string } | { random: number } };
export type HideStep = { hide: { selectors: string[] } };
export type StyleStep = { style: { grayscale?: number; blur?: number } };
export type ShowStep = { show: { timer?: string; banner?: string } };

export type HurdleStep = WaitStep | AskStep | TypeStep;
export type ModifierStep = HideStep | StyleStep | ShowStep;
export type Step = BlockStep | HurdleStep | ModifierStep;

export interface PassSpec {
  for?: Duration;
  scope?: "site" | "rule";
}

export interface Rule {
  id: string;
  description?: string;
  enabled?: boolean;
  match: Match;
  when?: When;
  do: Step[];
  pass?: PassSpec;
}

export interface Counter {
  description?: string;
  match: Match;
  measure: "time" | "visits";
  reset: "hourly" | "daily" | "weekly";
}

export interface Mode {
  description?: string;
  schedule?: Window[];
}

export interface Config {
  version: 1;
  rules: Rule[];
  counters?: Record<string, Counter>;
  modes?: Record<string, Mode>;
}

// ---- runtime state (owned by the extension, read by the engine) ----

export interface Pass {
  ruleId: string;
  /** ruleVersion() of the rule when the pass was granted; a different version invalidates it. */
  version: string;
  /** "site": only `host`. "rule": every page the rule matches. */
  scope: "site" | "rule";
  host: string;
  grantedAt: number;
  /** Epoch ms, or null for "until the visit ends" (then `tabId` is set). */
  until: number | null;
  tabId?: number;
}

export interface CounterState {
  /** Seconds for time counters, visits for visits counters. */
  value: number;
  /** periodKey() of the period `value` belongs to; a different current period means the value is 0. */
  period: string;
}

export interface Tracking {
  /** URL of the page currently being timed (active tab, focused window, user not idle). */
  url: string;
  /** Epoch ms the current timed segment started. Not yet added to counters. */
  since: number;
}

export interface State {
  passes: Pass[];
  counters: Record<string, CounterState>;
  /** Manual mode activations: name → end time (epoch ms). */
  modes: Record<string, { until: number }>;
  tracking: Tracking | null;
}

export const emptyState = (): State => ({ passes: [], counters: {}, modes: {}, tracking: null });

export interface Page {
  url: string;
  title?: string;
  /** The tab showing the page, for visit-long passes. */
  tabId?: number;
}

export type RuleKind = "gate" | "hurdle" | "modifier";

import { emptyState, type Config, type Rule, type State } from "../src/index.ts";

/** Local time (TZ pinned in vitest.config.ts). Months are 1-based here. 2026-12-14 is a Monday. */
export const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();

export const MON_10AM = at(2026, 12, 14, 10, 0);

export const config = (rules: Rule[], extra: Partial<Config> = {}): Config => ({ version: 1, rules, ...extra });

export const state = (s: Partial<State> = {}): State => ({ ...emptyState(), ...s });

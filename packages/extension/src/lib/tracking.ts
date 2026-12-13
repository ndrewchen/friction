import { countedSince, matches, periodKey, type Config, type State, type Tracking } from "@friction/engine";

type Counters = State["counters"];

/**
 * Add the time since `tracking.since` to every time counter matching the tracked page.
 * Segments are flushed at least every minute while timing, so a longer one means the browser or
 * computer was asleep: it is capped rather than counted in full.
 */
export function addTrackedTime(config: Config, counters: Counters, tracking: Tracking | null, now: number): Counters {
  if (!tracking || now <= tracking.since) return counters;
  const next = { ...counters };
  for (const [name, counter] of Object.entries(config.counters ?? {})) {
    if (counter.measure !== "time" || !matches(counter.match, tracking.url)) continue;
    const period = periodKey(counter.reset, now);
    const from = countedSince(tracking, counter.reset, now);
    const base = next[name]?.period === period ? next[name]!.value : 0;
    next[name] = { value: base + (now - from) / 1000, period };
  }
  return next;
}

/** Count a visit for every visits counter whose sites the tab has just arrived at from elsewhere. */
export function countVisit(config: Config, counters: Counters, fromUrl: string | undefined, toUrl: string, now: number): Counters {
  let next = counters;
  for (const [name, counter] of Object.entries(config.counters ?? {})) {
    if (counter.measure !== "visits" || !matches(counter.match, toUrl)) continue;
    if (fromUrl && matches(counter.match, fromUrl)) continue; // reloads and in-site navigation
    const period = periodKey(counter.reset, now);
    const base = next[name]?.period === period ? next[name]!.value : 0;
    next = { ...next, [name]: { value: base + 1, period } };
  }
  return next;
}

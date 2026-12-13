import type { Day, Window } from "./types.ts";

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000 } as const;

/** "30s" | "10m" | "2h" → milliseconds. */
export function parseDuration(d: string): number {
  const m = /^(\d+)(s|m|h)$/.exec(d);
  if (!m) throw new Error(`Invalid duration: ${d}`);
  return Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
}

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function dayIncluded(days: Day[] | undefined, weekday: number): boolean {
  if (!days) return true;
  const name = DAY_NAMES[weekday]!;
  return days.some(
    (d) =>
      d === name ||
      d === "daily" ||
      (d === "weekdays" && weekday >= 1 && weekday <= 5) ||
      (d === "weekends" && (weekday === 0 || weekday === 6)),
  );
}

function parseTimeRange(range: string): [number, number] {
  const [a, b] = range.split("-") as [string, string];
  const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  return [mins(a), mins(b)];
}

/** Local midnight of `t` shifted by `dayOffset` days (DST-safe: uses the calendar, not 24h steps). */
function localMidnight(t: number, dayOffset = 0): Date {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayOffset);
}

function atMinutes(day: Date, minutes: number): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes).getTime();
}

/** Is `now` inside the window? A wrapping window (22:00-06:00) belongs to the day it starts on. */
export function inWindow(w: Window, now: number): boolean {
  const d = new Date(now);
  if (!w.time) return dayIncluded(w.days, d.getDay());
  const [start, end] = parseTimeRange(w.time);
  const minute = d.getHours() * 60 + d.getMinutes();
  if (start === end) return dayIncluded(w.days, d.getDay()); // full day
  if (start < end) return dayIncluded(w.days, d.getDay()) && minute >= start && minute < end;
  const yesterday = (d.getDay() + 6) % 7;
  return (dayIncluded(w.days, d.getDay()) && minute >= start) || (dayIncluded(w.days, yesterday) && minute < end);
}

export function inSchedule(schedule: Window[], now: number): boolean {
  return schedule.some((w) => inWindow(w, now));
}

/** Earliest time after `now` at which inSchedule(schedule, t) could change, within the next 8 days. */
export function nextScheduleBoundary(schedule: Window[], now: number): number | null {
  let best: number | null = null;
  for (const w of schedule) {
    const minutes = w.time ? parseTimeRange(w.time) : [0];
    for (let offset = 0; offset <= 8; offset++) {
      const day = localMidnight(now, offset);
      for (const m of [0, ...minutes]) {
        const t = atMinutes(day, m);
        if (t > now && (best === null || t < best)) best = t;
      }
    }
  }
  return best;
}

export type Reset = "hourly" | "daily" | "weekly";

/** Identifies the reset period containing `now` (local time; weeks start Monday). */
export function periodKey(reset: Reset, now: number): string {
  return String(periodStart(reset, now));
}

export function periodStart(reset: Reset, now: number): number {
  const d = new Date(now);
  if (reset === "hourly") return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()).getTime();
  if (reset === "daily") return localMidnight(now).getTime();
  const sinceMonday = (d.getDay() + 6) % 7;
  return localMidnight(now, -sinceMonday).getTime();
}

export function nextPeriodStart(reset: Reset, now: number): number {
  const start = new Date(periodStart(reset, now));
  if (reset === "hourly") return new Date(start.getFullYear(), start.getMonth(), start.getDate(), start.getHours() + 1).getTime();
  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + (reset === "daily" ? 1 : 7)).getTime();
}

export function startOfDay(now: number): number {
  return localMidnight(now).getTime();
}

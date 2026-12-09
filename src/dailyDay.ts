// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { dayStartHour, locale, timeZone } from "./guild.ts";
import { asciiDigits } from "./pii.ts";

// days start at guild.json's dayStartHour (18:00 unless set) in its timeZone. read the local hour, not "now + 6 h":
// where the clocks change in the evening (chile at midnight) a 6 hour shift moves the day change to 17:00 or 19:00
const localParts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" });

/**
 * the day a moment counts for, when days start at startHour local time (0 = midnight). an evening start counts the
 * evening to the next day, a morning one counts the night to the day before, so sunday stays sunday for the weeks
 */
export function dayKeyAt(now: number, startHour: number): string {
  const part = (type: string): number => Number(localParts.formatToParts(now).find((p) => p.type === type)?.value);
  const hour = part("hour");
  const shift = startHour >= 12 ? (hour >= startHour ? 1 : 0) : hour < startHour ? -1 : 0;
  const day = new Date(Date.UTC(part("year"), part("month") - 1, part("day") + shift));
  return day.toISOString().slice(0, 10);
}

export const dayKey = (now: number): string => dayKeyAt(now, dayStartHour);

/** "18:00", or "06:00 PM" where the locale writes it so */
export const hourLabel = (hour: number): string =>
  new Date(Date.UTC(2000, 0, 1, hour)).toLocaleTimeString(locale, { timeZone: "UTC", hour: "2-digit", minute: "2-digit" });

/** the week a moment counts for, named by its monday; weeks turn with the count days (sunday evening, or monday morning for a morning start) */
export function weekKey(now: number): string {
  const [y = 0, m = 1, d = 1] = dayKey(now).split("-").map(Number);
  const monday = new Date(Date.UTC(y, m - 1, d));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  // no zero padding
  return `${monday.getUTCFullYear()}-${monday.getUTCMonth() + 1}-${monday.getUTCDate()}`;
}

/** the running week and the ones before it, stepped back on the calendar (minus 7*24h is off by an hour around a clock change) */
export function recentWeekKeys(now: number, count: number): string[] {
  const [y = 0, m = 1, d = 1] = weekKey(now).split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const monday = new Date(Date.UTC(y, m - 1, d - 7 * i));
    return `${monday.getUTCFullYear()}-${monday.getUTCMonth() + 1}-${monday.getUTCDate()}`;
  });
}

/** a day or week key as a time, so keys compare in order ("2026-1-9" sorts after "2026-1-10" as text) */
export function keyTime(key: string): number {
  const [y = 0, m = 1, d = 1] = key.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** the week before the running one */
export const previousWeekKey = (now: number): string => recentWeekKeys(now, 2)[1]!;

// the daily count rule: today's number is one more than the last counted day; only the first correct post of a day wins.
export function decide(last: { day: number; day_key: string } | undefined, today: string, content: string): { result: "claim" | "taken" | "wrong"; next: number } {
  const next = (last?.day ?? 0) + 1;
  // a later day start in guild.json can make the last claim's day look like it's still to come
  if (last && keyTime(last.day_key) >= keyTime(today)) {
    return { result: "taken", next };
  }
  // "٣", "３" and "३" are the same number in another script
  return { result: asciiDigits(content.trim()) === String(next) ? "claim" : "wrong", next };
}

// the exact moment the next counting day starts.
export function nextDayStart(now: number): number {
  const today = dayKey(now);
  let lo = now;
  let hi = now + 26 * 3_600_000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (dayKey(mid) === today) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return hi;
}

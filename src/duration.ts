// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { UserError } from "./types.ts";

const dayMs = 86_400_000;

/** "2 weeks", "10 days", "12 hours", "30 minutes"; with more = "more " it reads "2 more weeks". texts use it so they match the setting */
export function timeSpan(ms: number, more = ""): string {
  const hourMs = 3_600_000;
  if (ms <= 0) return `0 ${more}minutes`;
  const [count, unit]: [number, string] =
    ms % dayMs === 0
      ? (ms / dayMs) % 7 === 0
        ? [ms / dayMs / 7, "week"]
        : [ms / dayMs, "day"]
      : ms % hourMs === 0
        ? [ms / hourMs, "hour"]
        : [Math.max(1, Math.round(ms / 60_000)), "minute"];
  return `${count} ${more}${unit}${count === 1 ? "" : "s"}`;
}

// "30m", "2h", "1d12h", "1w" -> milliseconds. Returns null for anything else.
const unit: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

export function parseDuration(raw: string): number | null {
  // full-width "３０ｍ" from a japanese or chinese keyboard is the same time
  const input = raw.normalize("NFKC");
  // "1M" reads like a month but would quietly become 1 minute
  if (/\dM/u.test(input.replace(/\s+/gu, ""))) {
    throw new UserError("Capital M looks like months. Use m for minutes or d for days, like 30m or 30d.");
  }
  const text = input.toLowerCase().replace(/\s+/gu, "");
  if (!/^(\d+[mhdw])+$/u.test(text)) {
    return null;
  }
  let total = 0;
  for (const [, amount, u] of text.matchAll(/(\d+)([mhdw])/gu)) {
    total += Number(amount) * unit[u!]!;
  }
  // a huge digit string adds up to Infinity
  return Number.isFinite(total) && total > 0 ? total : null;
}

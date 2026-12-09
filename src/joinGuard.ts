// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { all, getValue, run, setValue } from "./db.ts";

export const joinLimits = {
  maxJoins: 3,
  windowMs: 3 * 60 * 1000,
  firstTimeoutMs: 60 * 60 * 1000,
  repeatTimeoutMs: 24 * 60 * 60 * 1000,
  repeatWindowMs: 24 * 60 * 60 * 1000,
  retentionMs: 60 * 60 * 1000,
};

interface JoinSpamHit {
  joins: number;
  timeoutMs: number;
  repeat: boolean;
}

export function trackJoin(userId: string, now: number): JoinSpamHit | null {
  run("DELETE FROM member_joins WHERE joined_at < ?", now - joinLimits.retentionMs);
  run("INSERT INTO member_joins (user_id, joined_at) VALUES (?, ?)", userId, now);
  const joins = all<{ joined_at: number }>(
    "SELECT joined_at FROM member_joins WHERE user_id = ? AND joined_at >= ?",
    userId,
    now - joinLimits.windowMs,
  ).length;
  if (joins <= joinLimits.maxJoins) {
    return null;
  }
  run("DELETE FROM member_joins WHERE user_id = ?", userId);
  const key = `join_spam_last:${userId}`;
  const last = Number(getValue(key) ?? 0);
  const repeat = now - last < joinLimits.repeatWindowMs;
  setValue(key, String(now));
  return { joins, repeat, timeoutMs: repeat ? joinLimits.repeatTimeoutMs : joinLimits.firstTimeoutMs };
}

/** the last join spam time only matters for a day, a month is plenty */
export function pruneJoinSpam(now: number): void {
  run("DELETE FROM kv WHERE key LIKE 'join_spam_last:%' AND CAST(value AS INTEGER) < ?", now - 30 * 24 * 60 * 60 * 1000);
}

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
// kept apart from raidGuard.ts so tests can load it without opening the db

/** the distinct people in the join window, or null while they're under the limit. */
export function joinFlood(entries: readonly { userId: string }[], maxJoins: number): string[] | null {
  // one account joining and leaving over and over is still one person, not a raid
  const userIds = [...new Set(entries.map((entry) => entry.userId))];
  return userIds.length > maxJoins ? userIds : null;
}

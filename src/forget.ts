// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { all, changes, inTransaction } from "./db.ts";

// where a member's own data sits, by the column that names them. staff columns (moderator_id, decided_by...) stay:
// they're about what staff did, and taking them out would break other members' records
const memberData: readonly [table: string, column: string][] = [
  ["account_links", "discord_id"], ["applications", "user_id"], ["giveaway_entries", "user_id"],
  ["invite_joins", "user_id"], ["levels", "user_id"], ["levels_week", "user_id"], ["member_joins", "user_id"],
  ["messages", "author_id"], ["name_blocklist_allow", "user_id"], ["poll_votes", "user_id"], ["raid_members", "user_id"], ["reminders", "user_id"],
  ["starboard", "author_id"], ["tickets", "user_id"], ["trivia_points", "user_id"], ["welcome_messages", "user_id"],
];
// moderation history: kept unless the owner says so, it's what keeps a banned spammer from starting clean
const moderationData: readonly [table: string, column: string][] = [["cases", "user_id"], ["doxx_cases", "user_id"], ["warnings", "user_id"], ["gulag", "user_id"]];

/** deletes one member's rows from every table there is (an off feature may never have made its table). counts per table */
function forgetRows(userId: string, withModeration: boolean): Record<string, number> {
  if (!/^\d{17,20}$/u.test(userId)) throw new Error("not a user id");
  const tables = new Set(all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name));
  const counts: Record<string, number> = {};
  for (const [table, column] of [...memberData, ...(withModeration ? moderationData : [])]) {
    if (!tables.has(table)) continue;
    const removed = changes(`DELETE FROM ${table} WHERE ${column} = ?`, userId);
    if (removed > 0) counts[table] = removed;
  }
  // a counted day stays (or the count would jump back), only who counted it goes
  if (tables.has("daily_count")) {
    const counted = changes("UPDATE daily_count SET user_id = '0', message_id = '0' WHERE user_id = ?", userId);
    if (counted > 0) counts.daily_count = counted;
  }
  // the people they invited keep their own join, only the link to this member goes
  if (tables.has("invite_joins")) {
    const invited = changes("UPDATE invite_joins SET inviter_id = NULL WHERE inviter_id = ?", userId);
    if (invited > 0) counts.invite_joins = (counts.invite_joins ?? 0) + invited;
  }
  if (tables.has("giveaways")) {
    let won = 0;
    for (const row of all<{ id: number; winner_ids: string }>("SELECT id, winner_ids FROM giveaways WHERE ',' || winner_ids || ',' LIKE ?", `%,${userId},%`)) {
      won += changes("UPDATE giveaways SET winner_ids = ? WHERE id = ?", row.winner_ids.split(",").filter((id) => id !== userId).join(","), row.id);
    }
    if (won > 0) counts.giveaways = won;
  }
  // a closed trivia keeps its fastest right answers by id
  if (tables.has("polls")) {
    let trivia = 0;
    for (const row of all<{ id: number; results: string }>("SELECT id, results FROM polls WHERE results LIKE ?", `%"${userId}"%`)) {
      const results = JSON.parse(row.results) as { reveal?: { fastest?: string[] } };
      if (!results.reveal?.fastest?.includes(userId)) continue;
      results.reveal.fastest = results.reveal.fastest.filter((id) => id !== userId);
      trivia += changes("UPDATE polls SET results = ? WHERE id = ?", JSON.stringify(results), row.id);
    }
    if (trivia > 0) counts.polls = trivia;
  }
  // small per-member flags like "already got the onboarding dm" are keyed by id, a trial review by its application
  const flags =
    changes("DELETE FROM kv WHERE key LIKE ? OR key LIKE ?", `%:${userId}`, `%:${userId}:%`) +
    changes("DELETE FROM kv WHERE key LIKE 'trial-review:%' AND json_valid(value) AND json_extract(value, '$.userId') = ?", userId);
  if (flags > 0) counts.kv = flags;
  return counts;
}

/** all or nothing: an error halfway must not leave a half-forgotten member */
export function forgetMember(userId: string, withModeration: boolean): Record<string, number> {
  return inTransaction(() => forgetRows(userId, withModeration));
}

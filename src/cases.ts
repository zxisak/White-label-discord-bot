// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { all, changes, one, run } from "./db.ts";
import { timeSpan } from "./duration.ts";
import { rankNames } from "./guild.ts";

export type CaseKind = "warn" | "jail" | "timeout" | "kick" | "ban" | "note";
type AppealStatus = "open" | "accepted" | "denied";

export interface Case {
  id: number;
  kind: CaseKind;
  user_id: string;
  moderator_id: string | null;
  reason: string;
  warning_id: number | null;
  created_at: number;
  until: number | null;
  appeal_text: string | null;
  appeal_status: AppealStatus | null;
  appealed_at: number | null;
  decided_by: string | null;
  decided_at: number | null;
}

// AGENT-ASK(policy)
// Ask: how strict should the bot be? Each answer is one number, and every text members see reads it, so change only
//   the number: how long members can appeal (appealWindowMs below); how far back warnings count and at how many the
//   bot suggests Jail (warn.ts windowMs, gulagHintAt; messageGuard.ts jailHintAt); the Jail lengths to pick from
//   (gulag.ts durations: change value, label and ms together); spam timeouts (messageGuard.ts spamTimeoutLadderSeconds); the personal-info timeout and its "you can
//   be banned" line (doxx.ts decisionTimeoutMs); how many stars the starboard needs (fun.ts STARS_NEEDED, a small
//   server wants 3); XP per message and the level curve (levels.ts, levelMath.ts); when quiet tickets close and how
//   long they can be reopened (ticketRules.ts). Keep the defaults for anything they don't care about.
export const appealWindowMs = 30 * 24 * 60 * 60 * 1000;
/** "within 30 days" (or whatever appealWindowMs is), for every text that tells members how long they can appeal */
export const appealWithin = `within ${timeSpan(appealWindowMs)}`;
// kicks can just rejoin, notes are never shown to the member, and a banned member gets no dm to appeal from
const appealable = new Set<CaseKind>(["warn", "jail", "timeout"]);
const appealableSql = [...appealable].map(() => "?").join(", ");
// a timeout given now and the one discord reports back can be a moment apart
const timeoutSlackMs = 5000;

// id is the case number staff and members see
run(`CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  user_id TEXT NOT NULL,
  moderator_id TEXT,
  reason TEXT NOT NULL,
  warning_id INTEGER,
  created_at INTEGER NOT NULL,
  until INTEGER,
  appeal_text TEXT,
  appeal_status TEXT,
  appealed_at INTEGER,
  decided_by TEXT,
  decided_at INTEGER
)`);
run("CREATE INDEX IF NOT EXISTS cases_user ON cases (user_id)");

export const kindLabels: Record<CaseKind, string> = {
  warn: "Warning",
  jail: "Jail",
  timeout: "Timeout",
  kick: "Kick",
  ban: "Ban",
  note: "Note",
};

/** saves a case and gives back its number; warningId links the warnings row an accepted appeal removes, until is a timeout end */
export function addCase(
  kind: CaseKind,
  userId: string,
  moderatorId: string | null,
  reason: string,
  warningId: number | null = null,
  at = Date.now(),
  until: number | null = null,
): number {
  return run(
    "INSERT INTO cases (kind, user_id, moderator_id, reason, warning_id, created_at, until) VALUES (?, ?, ?, ?, ?, ?, ?)",
    kind,
    userId,
    moderatorId,
    reason,
    warningId,
    at,
    until,
  );
}

/** for a punishment that didn't go through after its number was already sent (a failed kick) */
export function dropCase(id: number): void {
  run("DELETE FROM cases WHERE id = ?", id);
}

export function getCase(id: number): Case | undefined {
  return one<Case>("SELECT * FROM cases WHERE id = ?", id);
}

export function casesOf(userId: string, limit: number, offset: number): Case[] {
  return all<Case>("SELECT * FROM cases WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?", userId, limit, offset);
}

export function caseCount(userId: string): number {
  return one<{ count: number }>("SELECT COUNT(*) AS count FROM cases WHERE user_id = ?", userId)?.count ?? 0;
}

/** the linked warning too, that is what /warn list shows; not the bot's own (the spam ladder counts those by their text) */
export function setCaseReason(id: number, reason: string, botId: string): void {
  run("UPDATE cases SET reason = ? WHERE id = ?", reason, id);
  run("UPDATE warnings SET reason = ? WHERE id = (SELECT warning_id FROM cases WHERE id = ?) AND moderator_id != ?", reason, id, botId);
}

/** true when the timeout running now is the one this case gave, not a later one */
export function sameTimeout(caseUntil: number | null, runningUntil: number | null): boolean {
  return caseUntil !== null && runningUntil !== null && Math.abs(caseUntil - runningUntil) <= timeoutSlackMs;
}

/** why this user can't appeal this case now, or null when they can */
export function appealProblem(entry: Case | undefined, userId: string, now: number): string | null {
  if (!entry || entry.user_id !== userId) {
    return "This is not your case.";
  }
  if (!appealable.has(entry.kind)) {
    return "This case can't be appealed.";
  }
  if (entry.appeal_status !== null) {
    return "You already appealed this case.";
  }
  if (now - entry.created_at > appealWindowMs) {
    return `Appeals close ${timeSpan(appealWindowMs)} after the case.`;
  }
  return null;
}

/** stores the appeal in one statement, so a double submit can't make two; false when it was refused */
export function openAppeal(id: number, userId: string, words: string, now: number): boolean {
  return (
    changes(
      `UPDATE cases SET appeal_status = 'open', appeal_text = ?, appealed_at = ?
       WHERE id = ? AND user_id = ? AND appeal_status IS NULL AND kind IN (${appealableSql}) AND created_at >= ?`,
      words,
      now,
      id,
      userId,
      ...appealable,
      now - appealWindowMs,
    ) === 1
  );
}

/** the staff card could not be posted, so the member can send it again */
export function withdrawAppeal(id: number): void {
  run("UPDATE cases SET appeal_status = NULL, appeal_text = NULL, appealed_at = NULL WHERE id = ? AND appeal_status = 'open'", id);
}

/** why this staff member can't decide this appeal, or null when they can */
export function decideProblem(entry: Case, deciderId: string, admin: boolean): string | null {
  if (entry.appeal_status !== "open") {
    return "This appeal was already decided.";
  }
  if (entry.user_id === deciderId) {
    return "You can't decide your own appeal.";
  }
  if (entry.moderator_id === deciderId && !admin) {
    return `You made this case, so someone else has to decide. ${rankNames.admin} and up can.`;
  }
  return null;
}

/** claims the decision in one statement, so two staff clicking at once can't both decide */
export function decideAppeal(id: number, status: "accepted" | "denied", deciderId: string, now: number): boolean {
  return (
    changes(
      "UPDATE cases SET appeal_status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND appeal_status = 'open'",
      status,
      deciderId,
      now,
      id,
    ) === 1
  );
}

/** undoing the punishment failed, so the appeal goes back to open for another try */
export function reopenAppeal(id: number, deciderId: string): void {
  run("UPDATE cases SET appeal_status = 'open', decided_by = NULL, decided_at = NULL WHERE id = ? AND decided_by = ?", id, deciderId);
}

/** the Appeal button under a punishment dm */
export function appealRow(caseId: number): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`appeal:open:${caseId}`).setStyle(ButtonStyle.Secondary).setLabel("Appeal"),
  );
}

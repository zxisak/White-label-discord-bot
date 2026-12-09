// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { all, one, run } from "./db.ts";

export interface GulagRecord {
  user_id: string;
  roles: string;
  reason: string;
  moderator_id: string | null;
  since: number;
  until: number | null;
}

export function gulagRecord(userId: string): GulagRecord | undefined {
  return one<GulagRecord>("SELECT * FROM gulag WHERE user_id = ?", userId);
}

export function allGulagRecords(): GulagRecord[] {
  return all<GulagRecord>("SELECT * FROM gulag");
}

export function dueGulagRecords(now: number): GulagRecord[] {
  return all<GulagRecord>("SELECT * FROM gulag WHERE until IS NOT NULL AND until <= ?", now);
}

export function saveGulagRecord(record: GulagRecord): void {
  run(
    "INSERT INTO gulag (user_id, roles, reason, moderator_id, since, until) VALUES (?, ?, ?, ?, ?, ?)",
    record.user_id,
    record.roles,
    record.reason,
    record.moderator_id,
    record.since,
    record.until,
  );
}

/** a role that /release must give back too (one the raid hold took away before the jail) */
export function addGulagRole(userId: string, roleId: string): void {
  const record = gulagRecord(userId);
  const stored = record ? (JSON.parse(record.roles) as string[]) : [];
  if (record && !stored.includes(roleId)) {
    run("UPDATE gulag SET roles = ? WHERE user_id = ?", JSON.stringify([...stored, roleId]), userId);
  }
}

/** roles /release must not give back any more (a level role the member lost while jailed) */
export function dropGulagRoles(userId: string, roleIds: ReadonlySet<string>): void {
  const record = gulagRecord(userId);
  const stored = record ? (JSON.parse(record.roles) as string[]) : [];
  const kept = stored.filter((id) => !roleIds.has(id));
  if (kept.length !== stored.length) {
    run("UPDATE gulag SET roles = ? WHERE user_id = ?", JSON.stringify(kept), userId);
  }
}

export function deleteGulagRecord(userId: string): void {
  run("DELETE FROM gulag WHERE user_id = ?", userId);
}

interface RoleAuditEntry {
  targetId: string | null;
  executorId: string | null;
  createdTimestamp: number;
  changes: { key: string; new?: unknown }[];
}

/** the newest entry where someone other than the bot gave (or took) the jail role from this member at or after `since` */
export function jailEntry<T extends RoleAuditEntry>(
  entries: Iterable<T>,
  memberId: string,
  jailRoleId: string,
  added: boolean,
  botId: string,
  since: number,
): T | undefined {
  const key = added ? "$add" : "$remove";
  // audit logs come newest first; the bot's own jail/release a moment earlier must never stand in for a staff change
  for (const entry of entries) {
    if (
      entry.targetId === memberId &&
      entry.executorId !== null &&
      entry.executorId !== botId &&
      entry.createdTimestamp >= since &&
      entry.changes.some((change) => change.key === key && Array.isArray(change.new) && (change.new as { id: string }[]).some((role) => role.id === jailRoleId))
    ) {
      return entry;
    }
  }
  return undefined;
}

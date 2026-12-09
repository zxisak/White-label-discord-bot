// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import type { Client } from "discord.js";
import { all, getValue, one, run, setValue } from "./db.ts";
import { raidJoins } from "./guild.ts";
import { joinFlood } from "./raidWindow.ts";

export const raidLimits = {
  // moderation.raidJoins in guild.json, 8 when left out
  maxJoins: raidJoins,
  windowMs: 60_000,
  raidMs: 30 * 60_000,
  invitePauseMs: 30 * 60_000,
  // a minute under discord's 28 day max, exactly 28 days gets refused
  holdTimeoutMs: 28 * 24 * 60 * 60_000 - 60_000,
  cleanupMs: 60 * 60_000,
};

const raidUntilKey = "raid_until";
const recent: { userId: string; at: number }[] = [];
// observe mode: no raid mode, but one alert per flood, not one every few joins
let observedUntil = 0;

interface RaidTrigger {
  userIds: string[];
}

export function raidActive(now = Date.now()): boolean {
  return Number(getValue(raidUntilKey) ?? 0) > now;
}

/** raid mode, or a flood observe mode saw: heavy per-join work (invite fetches) waits */
export function floodActive(now = Date.now()): boolean {
  return raidActive(now) || observedUntil > now;
}

export function raidUntil(): number {
  return Number(getValue(raidUntilKey) ?? 0);
}

// a hold ends when its timeout does, or people stay held (and stripped) forever after raid mode ends by itself
const holdStart = (now: number): number => now - raidLimits.holdTimeoutMs;

export function isRaidMember(userId: string, now = Date.now()): boolean {
  return one("SELECT user_id FROM raid_members WHERE user_id = ? AND joined_at > ?", userId, holdStart(now)) !== undefined;
}

export function raidMembers(now = Date.now()): string[] {
  return all<{ user_id: string }>("SELECT user_id FROM raid_members WHERE joined_at > ? ORDER BY joined_at", holdStart(now)).map((row) => row.user_id);
}

/** holds whose timeout ran out: they still need their roles back (approve), so they're handed over, not just deleted */
export function expiredRaidMembers(now = Date.now()): string[] {
  return all<{ user_id: string }>("SELECT user_id FROM raid_members WHERE joined_at <= ?", holdStart(now)).map((row) => row.user_id);
}

export function addRaidMember(userId: string, now: number): void {
  run("INSERT OR REPLACE INTO raid_members (user_id, joined_at) VALUES (?, ?)", userId, now);
}

export function removeRaidMember(userId: string): void {
  run("DELETE FROM raid_members WHERE user_id = ?", userId);
  run("DELETE FROM kv WHERE key = ?", `raid_community:${userId}`);
}

/** the hold takes the Member role away, this remembers they picked "see everything" so approving gives it back only to them */
export function rememberCommunity(userId: string): void {
  setValue(`raid_community:${userId}`, "1");
}

export function hadCommunity(userId: string): boolean {
  return getValue(`raid_community:${userId}`) === "1";
}

/** arm = false in observe mode: raid mode also stops new invites, and observe must not change anything */
export function trackRaidJoin(userId: string, now: number, arm: boolean): RaidTrigger | null {
  while (recent.length > 0 && now - (recent[0]?.at ?? now) > raidLimits.windowMs) {
    recent.shift();
  }
  recent.push({ userId, at: now });
  const userIds = joinFlood(recent, raidLimits.maxJoins);
  if (floodActive(now) || !userIds) {
    return null;
  }
  if (arm) {
    setValue(raidUntilKey, String(now + raidLimits.raidMs));
  } else {
    observedUntil = now + raidLimits.raidMs;
  }
  recent.length = 0;
  return { userIds };
}

export function endRaid(): void {
  setValue(raidUntilKey, "0");
  // the joins counted during raid mode were let in by staff, they must not start it again on the next join
  recent.length = 0;
}

export async function setInvitesPaused(client: Client, guildId: string, paused: boolean): Promise<void> {
  // sent along as it is: a field left out could end a dm pause the owner set. a pause that already ran out is
  // sent as null, discord refuses a time in the past
  const dmsUntil = client.guilds.cache.get(guildId)?.incidentsData?.dmsDisabledUntil;
  await client.rest.put(`/guilds/${guildId}/incident-actions`, {
    body: {
      invites_disabled_until: paused ? new Date(Date.now() + raidLimits.invitePauseMs).toISOString() : null,
      dms_disabled_until: dmsUntil && dmsUntil.getTime() > Date.now() ? dmsUntil.toISOString() : null,
    },
  });
}

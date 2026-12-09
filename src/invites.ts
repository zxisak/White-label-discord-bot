// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import type { Guild, GuildMember } from "discord.js";
import { one, run } from "./db.ts";
import { brief } from "./events.ts";
import { floodActive } from "./raidGuard.ts";

interface JoinSource {
  code: string | null;
  label: string | null;
  inviterId: string | null;
}

const uses = new Map<string, number>();
let ready = false;

export async function cacheInvites(guild: Guild): Promise<void> {
  const invites = await guild.invites.fetch();
  uses.clear();
  for (const invite of invites.values()) {
    uses.set(invite.code, invite.uses ?? 0);
  }
  ready = true;
}

export function rememberInvite(code: string, count: number): void {
  uses.set(code, count);
}

export function forgetInvite(code: string): void {
  uses.delete(code);
}

function inviteLabel(code: string): string | null {
  return one<{ label: string }>("SELECT label FROM invite_labels WHERE code = ?", code)?.label ?? null;
}

let pending = Promise.resolve<JoinSource | null>(null);
// counts went up during a raid without being read, so the first fetch after can't tell who used what
let stale = false;

function recordJoin(userId: string, code: string | null, inviterId: string | null): void {
  run("INSERT INTO invite_joins (user_id, code, inviter_id, joined_at) VALUES (?, ?, ?, ?)", userId, code, inviterId, Date.now());
}

async function detect(member: GuildMember): Promise<JoinSource | null> {
  if (!ready) {
    return null;
  }
  // one full invite fetch per joiner is too much during a join flood
  if (floodActive()) {
    stale = true;
    recordJoin(member.id, null, null);
    return null;
  }
  const invites = await member.guild.invites.fetch();
  const resync = stale;
  stale = false;
  let used: { code: string; inviterId: string | null } | null = null;
  const seen = new Set<string>();
  for (const invite of invites.values()) {
    seen.add(invite.code);
    const before = uses.get(invite.code) ?? 0;
    const now = invite.uses ?? 0;
    if (now > before && !used && !resync) {
      used = { code: invite.code, inviterId: invite.inviterId };
    }
    uses.set(invite.code, now);
  }
  if (!used) {
    const vanished = [...uses.keys()].filter((code) => !seen.has(code));
    const code = vanished.length === 1 && !resync ? (vanished[0] ?? null) : null;
    for (const gone of vanished) {
      uses.delete(gone);
    }
    if (code) {
      used = { code, inviterId: null };
    }
  }
  recordJoin(member.id, used?.code ?? null, used?.inviterId ?? null);
  return used ? { code: used.code, label: inviteLabel(used.code), inviterId: used.inviterId } : null;
}

/** who joined through which invite only matters for a while, /invites list counts the last 90 days */
export function pruneInviteJoins(now: number): void {
  run("DELETE FROM invite_joins WHERE joined_at < ?", now - 90 * 24 * 60 * 60 * 1000);
}

export function attributeJoin(member: GuildMember): Promise<JoinSource | null> {
  pending = pending.catch(() => null).then(() => detect(member));
  return pending.catch((error: unknown) => {
    console.error("Invite attribution failed", brief(error));
    return null;
  });
}

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { Events, type Client, type GuildMember } from "discord.js";
import { accents, card, cardFlags, text } from "../cards.ts";
import { addCase, dropCase } from "../cases.ts";
import { config } from "../config.ts";
import { listen } from "../events.ts";
import { inviteUrl, moderationMode } from "../guild.ts";
import { modLog, userLine } from "../modLog.ts";
import { findHit, isAllowed, logsOnly, seedBlocklist } from "../nameBlocklist.ts";
import { cleanupBatch } from "../messageCleanup.ts";
import { onTeam } from "../permissions.ts";
import { deleteWelcome } from "../welcomeStore.ts";
import type { Feature } from "../types.ts";
import { theme } from "../theme.ts";

// the banned name list only, see /namelist
export function memberNames(member: GuildMember): string[] {
  const candidates = [member.user.username, member.user.globalName, member.nickname, member.displayName];
  return [...new Set(candidates.filter((name): name is string => typeof name === "string" && name.trim() !== ""))];
}

/** a name in backticks, a backtick in the name would break out of it */
export function codeName(name: string): string {
  return `\`${name.replaceAll("`", "'")}\``;
}

// names already handled with nothing left to do (clean, log-only, nickname reset, can't kick): the list match runs on every message otherwise
const checked = new Map<string, string>();

function remember(memberId: string, signature: string): void {
  // the oldest goes, not all of them: clearing would make every active member run the list match again at once
  checked.delete(memberId);
  if (checked.size >= 10_000) {
    checked.delete(checked.keys().next().value ?? "");
  }
  checked.set(memberId, signature);
}

/** /namelist add, remove and scattered change what counts, so everyone gets checked again */
export function clearNameChecks(): void {
  checked.clear();
}

const scheduleCleanup = cleanupBatch("Name guard clean-up");

// join-time role changes fire GuildMemberUpdate and would run this again: one kick, scan and log per member.
const handling = new Set<string>();

async function enforce(client: Client, member: GuildMember, names: string[], detail: string, source: string, signature: string): Promise<void> {
  if (handling.has(member.id)) {
    return;
  }
  handling.add(member.id);
  setTimeout(() => handling.delete(member.id), 60_000).unref();
  const reason = `Name guard: ${detail}`;
  const lines = [
    `Member: ${userLine(member.id, member.user.tag)}`,
    `Names: ${names.map(codeName).join(", ")}`,
    `Source: ${source}`,
    `Reason: ${detail}`,
  ];
  if (moderationMode !== "enforce") {
    // once per name set, or every minute they chat logs it again
    remember(member.id, signature);
    lines.push("Action: observe mode, no action");
    await modLog(client, accents.gold, "Name guard: offensive name to review", lines.join("\n"));
    return;
  }
  if (!member.kickable) {
    // they stay, so a clean-up would wipe their messages again every minute they chat: log once, staff decide
    remember(member.id, signature);
    lines.push("Action: kick not possible (role too high), nothing deleted");
    await modLog(client, accents.gold, "Name guard: offensive name to review", lines.join("\n"));
    return;
  }
  const done: string[] = [];
  // the dm has to go out before the kick, so the case number is taken first
  const caseId = addCase("kick", member.id, client.user?.id ?? null, reason);
  await member
    .send({
      components: [
        card(theme.color).addTextDisplayComponents(
          text(
            `### You were kicked\nYou were kicked from the ${theme.serverName} Discord because your name is not allowed.\nChange your Discord username and display name, then join again${inviteUrl ? `: ${inviteUrl}` : "."}\nCase #${caseId}`,
          ),
        ),
      ],
      flags: cardFlags,
      allowedMentions: { parse: [] },
    })
    .catch(() => done.push("DM closed"));
  const failed = await member.kick(reason).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  if (failed !== null) {
    dropCase(caseId);
    // they stay: without this every minute brings a new dm, kick try and clean-up
    remember(member.id, signature);
    // still on the server, so their messages and welcome card stay too
    done.push(`kick failed (${failed}), nothing deleted`);
    lines.push(`Action: ${done.join(", ")}`);
    await modLog(client, accents.gold, "Name guard: kick failed, check by hand", lines.join("\n"));
    return;
  }
  done.push(`kicked (case #${caseId})`);
  scheduleCleanup(client, member.guild, member.id);
  done.push("messages of the last hour being deleted");
  const welcomes = await deleteWelcome(client, member.id);
  done.push(`${welcomes} welcome card(s) deleted`);
  lines.push(`Action: ${done.join(", ")}`);
  await modLog(client, accents.red, "Name guard: member kicked", lines.join("\n"));
}

async function checkBlocklist(client: Client, member: GuildMember, names: string[], signature: string, source: string): Promise<void> {
  const hit = isAllowed(member.id) ? null : findHit(names);
  if (!hit) {
    remember(member.id, signature);
    return;
  }
  const detail = `name list entry ${codeName(hit.entry)}, rule ${hit.rule} on \`${hit.span}\``;
  if (logsOnly(hit)) {
    remember(member.id, signature);
    await modLog(
      client,
      accents.gold,
      hit.rule === "scattered" ? "Name list: scattered letters hit to review" : "Name list: close spelling hit to review",
      [`Member: ${userLine(member.id, member.user.tag)}`, `Names: ${names.map(codeName).join(", ")}`, `Source: ${source}`, `Reason: ${detail}`, "Action: rule only logs, no action"].join("\n"),
    );
    return;
  }
  // head mods can set nicknames: a bad nickname alone is reset, never a kick (nobody below Admin may cause a kick).
  const ownNames = [member.user.username, member.user.globalName].filter((name): name is string => typeof name === "string" && name.trim() !== "");
  const own = findHit(ownNames);
  if (moderationMode === "enforce" && member.nickname && (!own || logsOnly(own))) {
    // once per name set: setNickname doesn't update the cache, so every message would reset and log again.
    remember(member.id, signature);
    const reset = await member.setNickname(null, `Name guard: ${detail}`).then(() => "nickname reset", () => "nickname reset failed");
    await modLog(
      client,
      accents.gold,
      "Name guard: nickname reset",
      [`Member: ${userLine(member.id, member.user.tag)}`, `Nickname: ${codeName(member.nickname)}`, `Source: ${source}`, `Reason: ${detail}`, `Action: ${reset}`].join("\n"),
    );
    return;
  }
  await enforce(client, member, names, detail, source, signature);
}

async function inspect(client: Client, member: GuildMember, source: string): Promise<void> {
  // every rank on the team is exempt, not just moderator and up
  if (moderationMode === "off" || member.guild.id !== config.guildId || member.user.bot || onTeam(member)) {
    return;
  }
  const names = memberNames(member);
  const signature = names.join("\n");
  if (checked.get(member.id) === signature) {
    return;
  }
  await checkBlocklist(client, member, names, signature, source);
}

export const nameGuardFeature: Feature = {
  register(client) {
    seedBlocklist();
    listen(client, Events.GuildMemberAdd, (member) => inspect(client, member, "joined"));
    listen(client, Events.GuildMemberUpdate, async (_before, after) => inspect(client, after, "name change"));
    // username and display name changes come as UserUpdate, GuildMemberUpdate only has nicknames and roles
    listen(client, Events.UserUpdate, async (_before, user) => {
      const member = await client.guilds.cache.get(config.guildId)?.members.fetch(user.id).catch(() => null);
      if (member) {
        await inspect(client, member, "name change");
      }
    });
    listen(client, Events.MessageCreate, async (message) => {
      if (message.inGuild() && message.member && !message.author.bot) {
        await inspect(client, message.member, "message");
      }
    });
  },
};

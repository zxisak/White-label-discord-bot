// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { ChannelType } from "discord.js";
import { channels, forumTags, isOn, levelRoles, memberDividers, noXpChannels, optionalIds, roleMenuChannel, roleMenus, roles, streams } from "./guild.ts";

// only linked in texts, the bot never posts there
const linkedOnly: readonly string[] = ["rules", "media", "partnerships"];
const forumKeys: readonly string[] = ["help", "bugReports", "feedback"];

// forum channels and the tags the bot looks for in them. a missing tag doesn't crash anything, the button or /mark just can't tag
function forumNeeds(key: string): string[] | null {
  const tags: string[] = [];
  if (key === "help" && isOn("forum")) tags.push(forumTags.solved);
  if (key === "feedback" && isOn("forum")) tags.push(forumTags.planned, forumTags.done, forumTags.declined);
  if (key === "bugReports" && isOn("bugReports")) tags.push(forumTags.open);
  if (key === "bugReports" && isOn("forum")) tags.push(forumTags.fixed);
  // the bug report button makes forum posts even with the forum commands off
  const forum = ((key === "help" || key === "feedback") && isOn("forum")) || (key === "bugReports" && (isOn("forum") || isOn("bugReports")));
  return forum ? tags : null;
}

/** where a role the bot hands out sits, and whether it has staff powers */
export interface GivenRole {
  aboveStaff: boolean;
  powers: boolean;
  aboveBot: boolean;
}

/** ids in guild.json that point at nothing or at the wrong kind of channel. read once at start, so a typo shows in the log */
export function layoutProblems(
  channelType: (id: string) => ChannelType | undefined,
  hasRole: (id: string) => boolean,
  tagNames: (id: string) => readonly string[] = () => [],
  given: (id: string) => GivenRole = () => ({ aboveStaff: false, powers: false, aboveBot: false }),
): string[] {
  const out: string[] = [];
  const channelList: [string, string][] = [
    ...Object.entries(channels).map(([key, id]): [string, string] => [`channels.${key}`, id]),
    ["channels.appeals", optionalIds.appealsChannel],
    ["roleMenus.channel", roleMenuChannel],
    ["streams.channel", streams.channel],
    ...[...noXpChannels].map((id): [string, string] => ["noXpChannels", id]),
  ];
  for (const [where, id] of channelList) {
    if (!id) continue;
    const type = channelType(id);
    // the newer features keep their channel in their own block, it must be a text channel too
    const key = where.startsWith("channels.") ? where.replace("channels.", "") : where.endsWith(".channel") ? where : "";
    const tags = forumNeeds(key);
    if (type === undefined) {
      out.push(`${where}: no channel with id ${id} in this server`);
    } else if (tags) {
      if (type !== ChannelType.GuildForum) {
        out.push(`${where}: must be a forum channel`);
      } else {
        const missing = tags.filter((tag) => !tagNames(id).includes(tag));
        if (missing.length > 0) out.push(`${where}: forum tags missing: ${missing.join(", ")}`);
      }
    } else if (forumKeys.includes(key)) {
      // the features that use it are off: the channel is only linked
    } else if (key === "tickets" && isOn("tickets")) {
      // tickets are private threads, and only text channels have those
      if (type !== ChannelType.GuildText) out.push(`${where}: must be a text channel`);
    } else if (key && !linkedOnly.includes(key) && type !== ChannelType.GuildText && type !== ChannelType.GuildAnnouncement) {
      out.push(`${where}: must be a text or announcement channel`);
    }
  }
  const roleList: [string, string][] = [
    ...Object.entries(roles).map(([key, id]): [string, string] => [`roles.${key}`, id]),
    ["roles.weeklyYapper", optionalIds.weeklyYapperRole],
    ...[...levelRoles].map(([level, id]): [string, string] => [`levelRoles.${level}`, id]),
    ...memberDividers.map((id): [string, string] => ["memberDividers", id]),
    ...roleMenus.flatMap((menu, index) => menu.roles.map((role): [string, string] => [`roleMenus.menus.${index}`, role.id])),
    ["streams.pingRole", streams.pingRole],
  ];
  for (const [where, id] of roleList) {
    if (!id) continue;
    if (!hasRole(id)) {
      out.push(`${where}: no role with id ${id} in this server`);
      continue;
    }
    const role = given(id);
    // only accepted applications give the staff side and media. the stream ping role is only pinged, a menu that hands it
    // out is checked as a menu role
    const byApplications = isOn("applications") && ["roles.media", "roles.staff", "roles.staffDivider", "roles.trialHelper", "roles.trialBuilder"].includes(where);
    const handedOut = (!where.startsWith("roles.") && where !== "streams.pingRole") || where === "roles.weeklyYapper" || (byApplications && where === "roles.media");
    // members get these, and mod tools only act on someone whose top role is below theirs
    if (handedOut && role.aboveStaff) out.push(`${where}: role ${id} must sit below every staff rank role`);
    // a level role with kick or manage messages would make every active chatter a moderator
    if (handedOut && role.powers) out.push(`${where}: role ${id} has moderator or admin permissions, take them off`);
    const botGives = handedOut || byApplications || where === "roles.member" || where === "roles.jail";
    if (botGives && role.aboveBot) out.push(`${where}: role ${id} must sit below the bot's own role`);
  }
  return out;
}

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { PermissionFlagsBits, type Guild, type GuildMember, type Interaction, type Role } from "discord.js";
import { rankNames, roles } from "./guild.ts";
import { UserError } from "./types.ts";
import { theme } from "./theme.ts";

// a role with any of these makes whoever gets it a moderator, so the start warns when a role the bot hands out has one
export const staffPowers =
  PermissionFlagsBits.Administrator | PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.KickMembers | PermissionFlagsBits.BanMembers | PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.ManageThreads | PermissionFlagsBits.ManageWebhooks | PermissionFlagsBits.ManageGuildExpressions |
  PermissionFlagsBits.ManageNicknames | PermissionFlagsBits.ManageEvents | PermissionFlagsBits.MentionEveryone | PermissionFlagsBits.ViewAuditLog |
  PermissionFlagsBits.MoveMembers | PermissionFlagsBits.MuteMembers | PermissionFlagsBits.DeafenMembers | PermissionFlagsBits.PinMessages |
  PermissionFlagsBits.BypassSlowmode;

// every staff rank role the server has (the Staff role access role is separate).
export const staffRanks = [
  roles.owner, roles.developer, roles.headAdmin, roles.admin, roles.builder, roles.trialBuilder,
  roles.headMod, roles.srMod, roles.moderator, roles.trialMod, roles.helper, roles.trialHelper,
].filter(Boolean);

/** true when the role sits below every staff rank. mod tools compare top roles, so a member role above a rank
 * would put members out of that rank's reach */
export function belowStaff(guild: Pick<Guild, "roles">, role: Pick<Role, "position">): boolean {
  const member = guild.roles.cache.get(roles.member);
  return staffRanks.every((id) => {
    const rank = guild.roles.cache.get(id);
    // an unused rank parked at the bottom of the list (older setups) sits below Member: it's no real rank
    if (!rank || (member && rank.position <= member.position)) return true;
    return rank.position > role.position;
  });
}

export function isOwner(member: GuildMember): boolean {
  return member.id === member.guild.ownerId;
}

// moderator and up for the bot's mod tools (Trial Mod only has Discord's own timeout and delete).
export function isStaff(member: GuildMember): boolean {
  return isAdmin(member) || [roles.moderator, roles.srMod, roles.headMod].some((role) => member.roles.cache.has(role));
}

// anyone on the team: every rank incl. trial/helper/builder plus the Staff access role, they don't always hold both
export function onTeam(member: GuildMember): boolean {
  return isAdmin(member) || [...staffRanks, roles.staff].some((role) => member.roles.cache.has(role));
}

// "Admin and up" = holds Admin, Head Admin, Developer or Owner. Named roles, not role order: a divider or
// other look-only role placed high in the list must never make someone an admin.
export function isAdmin(member: GuildMember): boolean {
  return (
    isOwner(member) ||
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    [roles.admin, roles.headAdmin, roles.developer, roles.owner].some((role) => member.roles.cache.has(role))
  );
}

export function requireAdmin(member: GuildMember, command: string): void {
  if (!isAdmin(member)) {
    throw new UserError(`Only ${rankNames.admin} and up can use ${command}.`);
  }
}

export function outranks(actor: GuildMember, target: GuildMember): boolean {
  // nobody acts on the server owner, discord would refuse it anyway
  if (isOwner(target)) return false;
  return isOwner(actor) || actor.roles.highest.comparePositionTo(target.roles.highest) > 0;
}

export function outranksRole(actor: GuildMember, roleId: string): boolean {
  if (isOwner(actor)) {
    return true;
  }
  const role = actor.guild.roles.cache.get(roleId);
  return role !== undefined && actor.roles.highest.comparePositionTo(role) > 0;
}

export function actingMember(interaction: Interaction): GuildMember {
  if (!interaction.inCachedGuild()) {
    throw new UserError(`This only works on the ${theme.serverName} server.`);
  }
  return interaction.member;
}

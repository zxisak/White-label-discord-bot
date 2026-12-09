// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { Events, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type Client, type GuildMember } from "discord.js";
import { accents, truncate } from "../cards.ts";
import { addCase } from "../cases.ts";
import { config } from "../config.ts";
import { getValue, setValue } from "../db.ts";
import { roles } from "../guild.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isStaff, requireAdmin } from "../permissions.ts";
import { endRaid, expiredRaidMembers, hadCommunity, raidActive, raidMembers, raidUntil, removeRaidMember, setInvitesPaused } from "../raidGuard.ts";
import { type Feature } from "../types.ts";
import { brief, every } from "../events.ts";
import { giveDividers, membersLoaded } from "./join.ts";
import { addGulagRole, gulagRecord } from "../gulagStore.ts";

const listLimit = 15;

// a member who left keeps the row (rejoining during the 28 days holds them again); only /raid end drops those
async function currentMembers(client: Client, prune = false): Promise<GuildMember[]> {
  const guild = await client.guilds.fetch(config.guildId);
  const found: GuildMember[] = [];
  for (const userId of raidMembers()) {
    // once the full list is loaded a cache miss means they left: no rest call per raid bot that's gone
    const member = guild.members.cache.get(userId) ?? (membersLoaded() ? null : await guild.members.fetch(userId).catch(() => null));
    if (member) {
      found.push(member);
    } else if (prune) {
      removeRaidMember(userId);
    }
  }
  return found;
}

async function finish(client: Client): Promise<void> {
  endRaid();
  await setInvitesPaused(client, config.guildId, false).catch((error: unknown) => console.error("Invites could not be resumed", brief(error)));
}

async function approve(member: GuildMember): Promise<void> {
  // only who picked "see everything" in onboarding gets the member role back, news only stays that way
  const community = hadCommunity(member.id);
  removeRaidMember(member.id);
  // the hold's timeout goes either way: nothing else would ever lift it (release only gives roles back)
  if (member.communicationDisabledUntilTimestamp !== null && member.moderatable) {
    await member.timeout(null, "Raid guard: approved").catch(() => undefined);
  }
  // jail took over: no Member role and no dividers, /release gives back what they had (plus the Member role the hold took)
  if (gulagRecord(member.id)) {
    if (community) {
      addGulagRole(member.id, roles.member);
    }
    return;
  }
  if (!member.user.bot && !member.pending && community) {
    await member.roles.add(roles.member, "Raid guard: approved").catch(() => undefined);
  }
  // held joiners got no dividers, that would have been one more call per joiner during the raid
  await giveDividers(member);
}

// a 28 day hold that nobody decided on runs out: let them in the normal way, or they stay without roles for good
async function releaseExpired(client: Client): Promise<void> {
  const expired = expiredRaidMembers();
  if (expired.length === 0 || !membersLoaded()) {
    return;
  }
  const guild = await client.guilds.fetch(config.guildId);
  const letIn: string[] = [];
  for (const userId of expired) {
    const member = guild.members.cache.get(userId);
    if (member) {
      await approve(member);
      letIn.push(userId);
    } else {
      removeRaidMember(userId);
    }
  }
  // the bot's own timeout lift skips the audit card, so this is the only trace
  if (letIn.length > 0) {
    await modLog(client, accents.green, "Raid guard: 28 day hold ran out", truncate(`Let in: ${letIn.map((id) => userLine(id)).join(", ")}`, 3500));
  }
}

const endNoticeKey = "raid_end_noticed";

// raid mode runs out by itself, but held members stay timed out for 28 days until someone decides: tell staff once per raid
async function noticeRaidEnd(client: Client): Promise<void> {
  const until = raidUntil();
  if (until === 0 || until > Date.now() || getValue(endNoticeKey) === String(until)) {
    return;
  }
  setValue(endNoticeKey, String(until));
  const held = (await currentMembers(client)).length; // people who already left aren't held any more
  if (held > 0) {
    await modLog(
      client,
      accents.gold,
      "Raid guard: raid mode ended",
      `Raid mode ended, ${held} member(s) still held and timed out.\nUse \`/raid end\` to let them in or \`/raid kick\` to kick them.`,
    );
  }
}

export const raidFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("raid")
        .setDescription("Join flood protection: held back members after a raid")
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((sub) => sub.setName("status").setDescription("Show the raid state and the held back members"))
        .addSubcommand((sub) =>
          sub
            .setName("approve")
            .setDescription("Let one held back member in")
            .addUserOption((option) => option.setName("member").setDescription("Member").setRequired(true)),
        )
        .addSubcommand((sub) => sub.setName("end").setDescription("End the raid mode, resume invites and let every held back member in"))
        .addSubcommand((sub) => sub.setName("kick").setDescription("End the raid mode, resume invites and kick every held back member"))
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        requireAdmin(actor, "/raid");
        const sub = interaction.options.getSubcommand();
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const held = await currentMembers(interaction.client, sub === "end");
        if (sub === "status") {
          const until = raidUntil();
          const state = raidActive() ? `active until <t:${Math.floor(until / 1000)}:t>` : "not active";
          const lines = held.slice(0, listLimit).map((member) => `- ${userLine(member.id, member.user.tag)}, account <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`);
          await interaction.editReply({
            content: truncate(
              `**Raid mode: ${state}**\nHeld back members: ${held.length}${held.length > listLimit ? ` (first ${listLimit} shown)` : ""}\n${lines.join("\n")}`,
              1900,
            ),
            allowedMentions: { parse: [] },
          });
          return;
        }
        if (sub === "approve") {
          const user = interaction.options.getUser("member", true);
          const member = held.find((entry) => entry.id === user.id);
          if (!member) {
            await interaction.editReply({ content: `<@${user.id}> is not held back.`, allowedMentions: { parse: [] } });
            return;
          }
          await approve(member);
          await modLog(interaction.client, accents.green, "Raid guard: member approved", `Member: ${userLine(user.id, user.tag)}\nBy: ${userLine(actor.id, actor.user.tag)}`);
          await interaction.editReply({ content: `<@${user.id}> is in.`, allowedMentions: { parse: [] } });
          return;
        }
        if (sub === "end") {
          for (const member of held) {
            await approve(member);
          }
          await finish(interaction.client);
          await modLog(interaction.client, accents.green, "Raid guard: raid mode ended", `${held.length} held back member(s) let in\nBy: ${userLine(actor.id, actor.user.tag)}`);
          await interaction.editReply(`Raid mode ended, invites resumed, ${held.length} member(s) let in.`);
          return;
        }
        const kickReason = "Raid guard: held back after a join flood";
        const caseIds: number[] = [];
        let kicked = 0;
        let skipped = 0;
        let failed = 0;
        for (const member of held) {
          if (isStaff(member) || !member.kickable) {
            // raid mode ends now, so let them in instead of leaving them timed out off the list
            await approve(member);
            skipped += 1;
            continue;
          }
          // a failed kick stays on the list so /raid status still shows them
          if (await member.kick(kickReason).then(() => true, () => false)) {
            removeRaidMember(member.id);
            caseIds.push(addCase("kick", member.id, actor.id, kickReason));
            kicked += 1;
          } else {
            failed += 1;
          }
        }
        await finish(interaction.client);
        await modLog(
          interaction.client,
          accents.red,
          "Raid guard: held back members kicked",
          `${kicked} kicked, ${skipped} skipped and let in${failed > 0 ? `, ${failed} kick(s) failed, still held` : ""}\nBy: ${userLine(actor.id, actor.user.tag)}` +
            (caseIds.length > 0 ? `\nCases: ${caseIds.map((id) => `#${id}`).join(", ")}` : ""),
        );
        await interaction.editReply(`Raid mode ended, invites resumed, ${kicked} member(s) kicked, ${skipped} skipped.`);
      },
    },
  ],
  register(client) {
    client.once(Events.ClientReady, () => {
      every(60_000, "raid end notice", () => noticeRaidEnd(client));
      every(60 * 60_000, "raid hold expiry", () => releaseExpired(client));
    });
  },
};

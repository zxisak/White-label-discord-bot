// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ChannelType,
  InteractionContextType,
  type Message,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { accents } from "../cards.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, requireAdmin } from "../permissions.ts";
import { markQuietDelete } from "../quietDelete.ts";
import { UserError, type Feature } from "../types.ts";
import { fetchOrGone, outranksMember } from "./gulag.ts";

const maxAgeMs = 14 * 24 * 60 * 60 * 1000 - 60 * 1000;
const scanLimit = 1000;

export const channelToolsFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("purge")
        .setDescription("Delete messages in this channel, old ones too")
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addIntegerOption((option) =>
          option.setName("amount").setDescription("How many messages to delete (1 to 100)").setRequired(true).setMinValue(1).setMaxValue(100),
        )
        .addUserOption((option) => option.setName("member").setDescription("Only delete messages of this member"))
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        requireAdmin(actor, "/purge");
        const channel = interaction.channel;
        if (!channel || channel.isDMBased() || !("bulkDelete" in channel)) {
          throw new UserError("This channel does not support bulk delete.");
        }
        const amount = interaction.options.getInteger("amount", true);
        const target = interaction.options.getUser("member");
        if (target && target.id !== actor.id) {
          const member = await fetchOrGone(actor.guild, target.id);
          if (member && !outranksMember(actor, member)) {
            throw new UserError("You can only purge members below your top role.");
          }
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        // walk back page by page until `amount` matching messages are found; stop after scanLimit so a member filter can't scan forever.
        const doomed: Message[] = [];
        let before: string | undefined;
        for (let scanned = 0; doomed.length < amount && scanned < scanLimit; ) {
          const page = await channel.messages.fetch({ limit: 100, before });
          if (page.size === 0) break;
          for (const message of page.values()) {
            if (doomed.length < amount && !message.pinned && (!target || message.author.id === target.id)) doomed.push(message);
          }
          scanned += page.size;
          before = page.lastKey();
        }
        if (doomed.length === 0) {
          throw new UserError("Nothing to delete (pinned messages are skipped).");
        }
        // discord only bulk deletes messages under 14 days old, older ones go one by one (slower, rate limited)
        const recent = doomed.filter((message) => Date.now() - message.createdTimestamp < maxAgeMs);
        const old = doomed.filter((message) => Date.now() - message.createdTimestamp >= maxAgeMs);
        if (old.length > 0) await interaction.editReply(`Deleting ${doomed.length} message(s), ${old.length} older than 14 days. This can take a minute...`);
        let deletedCount = recent.length > 0 ? (await channel.bulkDelete(recent, true)).size : 0;
        for (const message of old) {
          // already gone (someone else deleted it) is fine; skip it and keep going.
          markQuietDelete(message.id);
          if (await message.delete().then(() => true, () => false)) deletedCount++;
        }
        await modLog(
          interaction.client,
          accents.red,
          "Purge",
          `Channel: <#${channel.id}>\nBy: ${userLine(actor.id, actor.user.tag)}\nDeleted: ${deletedCount}${target ? `\nOnly from: ${userLine(target.id, target.tag)}` : ""}`,
        );
        await interaction.editReply(`Deleted ${deletedCount} message(s).`);
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("slowmode")
        .setDescription("Set the slowmode of a channel (0 turns it off)")
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addIntegerOption((option) =>
          option.setName("seconds").setDescription("Seconds between messages, 0 to 21600").setRequired(true).setMinValue(0).setMaxValue(21600),
        )
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Channel, this one if empty")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildForum), // discord has no slowmode in announcement channels
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        requireAdmin(actor, "/slowmode");
        const seconds = interaction.options.getInteger("seconds", true);
        // the channel fetch, the change and the log can pass the 3 second limit
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const picked = interaction.options.getChannel("channel") ?? interaction.channel;
        const channel = picked ? await interaction.client.channels.fetch(picked.id) : null;
        if (!channel || channel.isDMBased() || !("setRateLimitPerUser" in channel)) {
          throw new UserError("Slowmode cannot be set for this channel.");
        }
        await channel.setRateLimitPerUser(seconds, `Slowmode set by ${actor.user.tag}`);
        await modLog(
          interaction.client,
          accents.blue,
          seconds > 0 ? "Slowmode set" : "Slowmode off",
          `Channel: <#${channel.id}>\nBy: ${userLine(actor.id, actor.user.tag)}${seconds > 0 ? `\nSeconds: ${seconds}` : ""}`,
        );
        await interaction.editReply(seconds > 0 ? `Slowmode in <#${channel.id}> is now ${seconds} s.` : `Slowmode in <#${channel.id}> is off.`);
      },
    },
  ],
};

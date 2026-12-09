// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { accents } from "../cards.ts";
import { all, one } from "../db.ts";
import { forgetMember } from "../forget.ts";
import { gulagRecord } from "../gulagStore.ts";
import { modLog } from "../modLog.ts";
import { actingMember, isOwner } from "../permissions.ts";
import { unstarAuthor } from "./fun.ts";
import { fetchOrGone } from "./gulag.ts";
import { deleteWelcome } from "../welcomeStore.ts";
import { UserError, type Feature } from "../types.ts";

// a member asked for their data to be removed (the privacy policy promises a way). owner only, it can't be undone
export const forgetFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("forget")
        .setDescription("Delete everything the bot keeps about one member (owner only, can't be undone)")
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addStringOption((option) => option.setName("user_id").setDescription("The member's user ID (they may have left)").setRequired(true))
        .addBooleanOption((option) =>
          option.setName("moderation_records").setDescription("Also delete their warnings, jail, mod and personal-info cases (default: keep)"),
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        if (!isOwner(actor)) throw new UserError("Only the server owner can use /forget.");
        const userId = interaction.options.getString("user_id", true).trim();
        if (!/^\d{17,20}$/u.test(userId)) throw new UserError("That isn't a user ID. Right-click the member → Copy User ID.");
        const withModeration = interaction.options.getBoolean("moderation_records") ?? false;
        // without their rows the bot can't let them out again: they'd keep the jail role or the raid hold for good
        if (withModeration && gulagRecord(userId)) throw new UserError("They're in jail. /release them first, then run /forget again.");
        // someone who already left can't be let in or kicked, their hold row just goes with the rest
        // the row, not the hold window: someone held at the end of a raid is still held after it
        if (one("SELECT 1 FROM raid_members WHERE user_id = ?", userId) && (await fetchOrGone(actor.guild, userId))) throw new UserError("They're held back by the raid guard. Let them in or kick them with /raid first.");
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        // the reposts and welcome cards are public, and their rows are the only way to find them
        await unstarAuthor(interaction.client, userId);
        const welcomes = await deleteWelcome(interaction.client, userId);
        // an open ticket loses its row: lock its thread first, or it stays open with buttons that do nothing
        for (const row of all<{ thread_id: string }>("SELECT thread_id FROM tickets WHERE user_id = ? AND status = 'open' AND thread_id IS NOT NULL", userId)) {
          const thread = await interaction.client.channels.fetch(row.thread_id).catch(() => null);
          if (thread?.isThread()) await thread.edit({ locked: true, archived: true, reason: "Member data deleted" }).catch(() => undefined);
        }
        const counts = forgetMember(userId, withModeration);
        const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
        const lines = Object.entries(counts).map(([table, count]) => `${table}: ${count}`);
        // no member data in the log, only that it happened
        await modLog(interaction.client, accents.gold, "Member data deleted", `Member: \`${userId}\`\nBy: <@${actor.id}>\nRows: ${total}${withModeration ? ", moderation records too" : ""}`);
        await interaction.editReply(
          `Deleted ${total} row${total === 1 ? "" : "s"}${lines.length > 0 ? ` (${lines.join(", ")})` : ""} and their starboard posts and ${welcomes} welcome card${welcomes === 1 ? "" : "s"}.` +
            `${withModeration ? "" : " Their warnings, jail, mod cases and personal-info cases were kept."}` +
            " The daily backups still hold it for up to 7 days. Log posts and ticket threads in Discord stay until staff delete them.",
        );
      },
    },
  ],
};

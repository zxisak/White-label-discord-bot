// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { accents, card, cardFlags, cardText, text, timestamp, truncate } from "../cards.ts";
import { rankNames } from "../guild.ts";
import { theme } from "../theme.ts";
import { addCase, appealRow, appealWithin } from "../cases.ts";
import { timeSpan } from "../duration.ts";
import { all, changes, one, run } from "../db.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isAdmin, isStaff } from "../permissions.ts";
import { UserError, type Feature } from "../types.ts";
import { fetchOrGone, outranksMember } from "./gulag.ts";

const windowMs = 30 * 24 * 60 * 60 * 1000;
/** "30 days": how far back warnings count, for the texts */
export const warnWindow = timeSpan(windowMs);
const gulagHintAt = 3;

interface Warning {
  id: number;
  user_id: string;
  moderator_id: string;
  reason: string;
  created_at: number;
}

/** warnings not removed inside the warn window, the spam guard counts with this too */
export function activeCount(userId: string): number {
  return (
    one<{ count: number }>(
      "SELECT COUNT(*) AS count FROM warnings WHERE user_id = ? AND removed_at IS NULL AND created_at > ?",
      userId,
      Date.now() - windowMs,
    )?.count ?? 0
  );
}

/** marks a warning removed; false when it already was */
export function removeWarning(id: number, by: string): boolean {
  return changes("UPDATE warnings SET removed_by = ?, removed_at = ? WHERE id = ? AND removed_at IS NULL", by, Date.now(), id) === 1;
}

export const warnFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("warn")
        .setDescription("Warn members and see their warnings")
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand((sub) =>
          sub
            .setName("add")
            .setDescription("Warn a member (they get a DM)")
            .addUserOption((option) => option.setName("member").setDescription("Member").setRequired(true))
            .addStringOption((option) =>
              option.setName("reason").setDescription("Reason, shown to the member").setRequired(true).setMaxLength(500),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName("list")
            .setDescription("Show the warnings of a member")
            .addUserOption((option) => option.setName("member").setDescription("Member").setRequired(true)),
        )
        .addSubcommand((sub) =>
          sub
            .setName("remove")
            .setDescription("Take a warning back")
            .addIntegerOption((option) => option.setName("id").setDescription("Warning number").setRequired(true).setMinValue(1)),
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        if (!isStaff(actor)) {
          throw new UserError(`Only ${rankNames.moderator} and up can use /warn.`);
        }
        const sub = interaction.options.getSubcommand();
        if (sub === "add") {
          const user = interaction.options.getUser("member", true);
          const reason = interaction.options.getString("reason", true).trim();
          const member = await actor.guild.members.fetch(user.id).catch(() => null);
          if (!member) {
            throw new UserError("This user is not on the server.");
          }
          if (member.user.bot || !outranksMember(actor, member)) {
            throw new UserError("You can only warn members whose top role is below yours.");
          }
          // saving, the dm and the log can take longer than discord's 3 s
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const id = run(
            "INSERT INTO warnings (user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?)",
            user.id,
            actor.id,
            reason,
            Date.now(),
          );
          const caseId = addCase("warn", user.id, actor.id, reason, id);
          const count = activeCount(user.id);
          const body = `### Warning\nYou got a warning on the ${theme.serverName} Discord.\nReason: ${cardText(reason)}\nWarnings in the last ${warnWindow}: ${count}\nCase #${caseId}\nThink it is wrong? Press **Appeal** ${appealWithin}.`;
          const delivered = await user
            .send({
              components: [card(theme.color).addTextDisplayComponents(text(body)).addActionRowComponents(appealRow(caseId))],
              flags: cardFlags,
              allowedMentions: { parse: [] },
            })
            .then(() => true)
            .catch(() => false);
          const hint = count >= gulagHintAt ? `\n${count} warnings in ${warnWindow}: consider \`/jail\`.` : "";
          await modLog(
            interaction.client,
            accents.gold,
            `Warning ${id} given (case #${caseId})`,
            `Member: ${userLine(user.id, user.tag)}\nBy: ${userLine(actor.id, actor.user.tag)}\nReason: ${truncate(cardText(reason), 500)}\nActive warnings: ${count}${delivered ? "" : "\nDM could not be delivered"}${hint}`,
          );
          await interaction.editReply({
            content: `Warning ${id} (case #${caseId}) for ${user.tag} saved (${count} in ${warnWindow}).${delivered ? "" : " The DM could not be delivered."}${hint}`,
          });
          return;
        }
        if (sub === "list") {
          const user = interaction.options.getUser("member", true);
          const rows = all<Warning>(
            "SELECT * FROM warnings WHERE user_id = ? AND removed_at IS NULL ORDER BY created_at DESC LIMIT 10",
            user.id,
          );
          const lines = rows.map(
            (row) => `**${row.id}** ${timestamp(row.created_at, "d")} by <@${row.moderator_id}>: ${truncate(cardText(row.reason), 150)}`,
          );
          await interaction.reply({
            // 10 long reasons can pass discord's 2000 characters
            content: rows.length > 0
              ? truncate(`Warnings of ${user.tag} (${activeCount(user.id)} in ${warnWindow}):\n${lines.join("\n")}`, 1900)
              : `${user.tag} has no warnings.`,
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
          });
          return;
        }
        const id = interaction.options.getInteger("id", true);
        const warning = one<Warning>("SELECT * FROM warnings WHERE id = ? AND removed_at IS NULL", id);
        if (!warning) {
          throw new UserError(`There is no active warning ${id}.`);
        }
        if (warning.user_id === actor.id) {
          throw new UserError("You cannot remove your own warning.");
        }
        if (!isAdmin(actor) && warning.moderator_id !== actor.id && warning.moderator_id !== interaction.client.user.id) {
          throw new UserError(`Only ${rankNames.admin} and up can remove warnings given by someone else.`);
        }
        // covers bot-given warnings on someone who was promoted later.
        const warned = isAdmin(actor) ? null : await fetchOrGone(actor.guild, warning.user_id);
        if (warned && !outranksMember(actor, warned)) {
          throw new UserError("You can only remove warnings of members whose top role is below yours.");
        }
        if (!removeWarning(id, actor.id)) {
          throw new UserError(`There is no active warning ${id}.`);
        }
        // answer first: the log can be slow, and a missed 3 s reply makes staff press again
        await interaction.reply({ content: `Warning ${id} removed.`, flags: MessageFlags.Ephemeral });
        await modLog(
          interaction.client,
          accents.green,
          `Warning ${id} removed`,
          `Member: ${userLine(warning.user_id)}\nBy: ${userLine(actor.id, actor.user.tag)}\nReason was: ${truncate(cardText(warning.reason), 500)}`,
        );
      },
    },
  ],
};

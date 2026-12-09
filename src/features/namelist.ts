// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { accents, truncate } from "../cards.ts";
import { config } from "../config.ts";
import { modLog, userLine } from "../modLog.ts";
import {
  addEntry,
  allowMember,
  blocklistEntries,
  findHit,
  logsOnly,
  removeEntry,
  scatteredEnforced,
  seedBlocklist,
  setScatteredEnforced,
} from "../nameBlocklist.ts";
import { actingMember, isOwner, onTeam } from "../permissions.ts";
import { UserError, type Feature } from "../types.ts";
import { clearNameChecks, codeName, memberNames } from "./nameGuard.ts";

const ruleLabels = { exact: "exact (after normalizing)", edit: "close spelling", scattered: "scattered letters" };

export const namelistFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("namelist")
        .setDescription("Server owner only: forbidden names that kick a member on sight")
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator) // owner only, so hide it from everyone else
        .addSubcommand((sub) =>
          sub
            .setName("add")
            .setDescription("Add a forbidden name")
            .addStringOption((option) => option.setName("name").setDescription("Name to forbid").setRequired(true).setMinLength(2).setMaxLength(60)),
        )
        .addSubcommand((sub) =>
          sub
            .setName("remove")
            .setDescription("Remove a forbidden name")
            .addStringOption((option) => option.setName("name").setDescription("Name to remove").setRequired(true).setMaxLength(60)),
        )
        .addSubcommand((sub) => sub.setName("list").setDescription("Show the forbidden names"))
        .addSubcommand((sub) =>
          sub
            .setName("test")
            .setDescription("Show which rule would fire for a name, without any action")
            .addStringOption((option) => option.setName("name").setDescription("Name to test").setRequired(true).setMaxLength(60)),
        )
        .addSubcommand((sub) =>
          sub
            .setName("allow")
            .setDescription("Exempt a member after a false positive")
            .addUserOption((option) => option.setName("member").setDescription("Member").setRequired(true)),
        )
        .addSubcommand((sub) =>
          sub
            .setName("scattered")
            .setDescription("Kick on the scattered letters rule (off: only logged)")
            .addBooleanOption((option) => option.setName("enforce").setDescription("true kicks, false only logs").setRequired(true)),
        )
        .addSubcommand((sub) => sub.setName("scan").setDescription("Check all current members and report hits, no action"))
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        if (!isOwner(actor)) {
          throw new UserError("Only the owner can use /namelist.");
        }
        const sub = interaction.options.getSubcommand();
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        seedBlocklist();
        if (sub === "list") {
          const entries = blocklistEntries();
          await interaction.editReply(
            truncate(
              `**Forbidden names: ${entries.length}**\n${entries.map((entry) => `\`${entry}\``).join(", ") || "None."}\n` +
                `Scattered letters rule: ${scatteredEnforced() ? "kicks" : "only logged"}`,
              1900,
            ),
          );
          return;
        }
        if (sub === "add") {
          const entry = interaction.options.getString("name", true);
          if (!addEntry(entry, actor.id)) {
            throw new UserError("That name is already listed or too short (at least 4 letters, 2 for Chinese, Japanese or Korean).");
          }
          clearNameChecks();
          await modLog(interaction.client, accents.gold, "Name list: entry added", `Entry: \`${entry.trim()}\`\nBy: ${userLine(actor.id, actor.user.tag)}`);
          await interaction.editReply(`\`${entry.trim()}\` is on the list now.`);
          return;
        }
        if (sub === "remove") {
          const entry = interaction.options.getString("name", true);
          if (!removeEntry(entry)) {
            throw new UserError("That name is not on the list.");
          }
          clearNameChecks();
          await modLog(interaction.client, accents.gold, "Name list: entry removed", `Entry: \`${entry.trim()}\`\nBy: ${userLine(actor.id, actor.user.tag)}`);
          await interaction.editReply(`\`${entry.trim()}\` is off the list.`);
          return;
        }
        if (sub === "test") {
          const name = interaction.options.getString("name", true);
          const hit = findHit([name]);
          await interaction.editReply(
            hit
              ? `Hit: \`${hit.entry}\` by rule **${ruleLabels[hit.rule]}** on \`${hit.span}\`${logsOnly(hit) ? " (this rule only logs at the moment)" : ""}.`
              : "No hit.",
          );
          return;
        }
        if (sub === "allow") {
          const user = interaction.options.getUser("member", true);
          allowMember(user.id, actor.id);
          await modLog(interaction.client, accents.green, "Name list: member exempted", `Member: ${userLine(user.id, user.tag)}\nBy: ${userLine(actor.id, actor.user.tag)}`);
          await interaction.editReply({ content: `<@${user.id}> is exempt from the name list.`, allowedMentions: { parse: [] } });
          return;
        }
        if (sub === "scattered") {
          const on = interaction.options.getBoolean("enforce", true);
          setScatteredEnforced(on);
          clearNameChecks();
          await interaction.editReply(on ? "The scattered letters rule kicks now." : "The scattered letters rule only logs.");
          return;
        }
        const guild = await interaction.client.guilds.fetch(config.guildId);
        const members = await guild.members.fetch();
        const lines: string[] = [];
        let seen = 0;
        for (const member of members.values()) {
          // a big server with a long list takes seconds: let the bot answer other things in between
          if (++seen % 25 === 0) {
            await new Promise((resolve) => setImmediate(resolve));
          }
          if (member.user.bot || onTeam(member)) {
            continue;
          }
          const hit = findHit(memberNames(member));
          if (hit) {
            lines.push(`- <@${member.id}> ${codeName(hit.name)}: ${codeName(hit.entry)} (${ruleLabels[hit.rule]})`);
          }
        }
        await interaction.editReply({
          content: truncate(`**Scan of ${members.size} members: ${lines.length} hit(s)**\n${lines.join("\n") || "None."}`, 1900),
          allowedMentions: { parse: [] },
        });
      },
    },
  ],
};

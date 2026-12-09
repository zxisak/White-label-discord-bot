// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  Events,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { accents, truncate } from "../cards.ts";
import { config } from "../config.ts";
import { all, run } from "../db.ts";
import { listen, brief } from "../events.ts";
import { channels } from "../guild.ts";
import { cacheInvites, forgetInvite, rememberInvite } from "../invites.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, requireAdmin } from "../permissions.ts";
import type { Feature } from "../types.ts";

interface LabelRow {
  code: string;
  label: string;
}

interface JoinRow {
  code: string;
  user_id: string;
}

export const invitesFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("invites")
        .setDescription("Tracked invite links for ad platforms")
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((sub) =>
          sub
            .setName("create")
            .setDescription("Create a permanent invite with a label, for example the name of an ad platform")
            .addStringOption((option) =>
              option.setName("label").setDescription("Where the link is posted").setRequired(true).setMaxLength(60),
            ),
        )
        .addSubcommand((sub) => sub.setName("list").setDescription("Uses and joins per invite"))
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        requireAdmin(actor, "/invites");
        // both answers wait on discord calls first, that can pass the 3 second limit
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        if (interaction.options.getSubcommand() === "create") {
          const label = interaction.options.getString("label", true).trim();
          const invite = await actor.guild.invites.create(channels.welcome, {
            maxAge: 0,
            maxUses: 0,
            unique: true,
            reason: `Tracked invite "${label}" by ${actor.user.tag}`,
          });
          rememberInvite(invite.code, invite.uses ?? 0);
          run(
            "INSERT OR REPLACE INTO invite_labels (code, label, created_by, created_at) VALUES (?, ?, ?, ?)",
            invite.code,
            label,
            actor.id,
            Date.now(),
          );
          await modLog(
            interaction.client,
            accents.blue,
            "Tracked invite created",
            `Label: ${truncate(label, 60)}\nLink: https://discord.gg/${invite.code}\nBy: ${userLine(actor.id, actor.user.tag)}`,
          );
          await interaction.editReply({
            content: `Tracked invite for **${label}**: https://discord.gg/${invite.code}`,
            flags: MessageFlags.SuppressEmbeds,
          });
          return;
        }
        const invites = await actor.guild.invites.fetch();
        const labels = new Map(all<LabelRow>("SELECT code, label FROM invite_labels").map((row) => [row.code, row.label]));
        const joins = all<JoinRow>("SELECT code, user_id FROM invite_joins WHERE code IS NOT NULL");
        // the cache already holds everyone, a full fetch on every /invites list is slow and rate limited
        const members = actor.guild.members.cache;
        const codes = new Set([...invites.keys(), ...labels.keys()]);
        // grouped once: a filter per code is codes x joins on a big server
        const byCode = Map.groupBy(joins, (join) => join.code);
        const rows = [...codes].map((code) => {
          const joined = byCode.get(code) ?? [];
          const staying = joined.filter((join) => members.has(join.user_id)).length;
          const invite = invites.get(code);
          return {
            text: `**${labels.get(code) ?? "unlabeled"}** \`${code}\`: ${invite?.uses ?? "expired"} uses, ${joined.length} tracked joins, ${staying} still here`,
            weight: joined.length * 1000 + (invite?.uses ?? 0),
          };
        });
        rows.sort((a, b) => b.weight - a.weight);
        await interaction.editReply({
          content: rows.length > 0
            ? truncate(`Invites (tracked joins of the last 90 days):\n${rows.map((row) => `- ${row.text}`).join("\n")}`, 1900)
            : "No invites yet. Create one with `/invites create`.",
          allowedMentions: { parse: [] },
        });
      },
    },
  ],
  register(client) {
    client.once(Events.ClientReady, () => {
      client.guilds
        .fetch(config.guildId)
        .then((guild) => cacheInvites(guild))
        .catch((error: unknown) => console.error("Invite cache failed", brief(error)));
    });
    listen(client, Events.InviteCreate, async (invite) => {
      if (invite.guild?.id === config.guildId) {
        rememberInvite(invite.code, invite.uses ?? 0);
      }
    });
    listen(client, Events.InviteDelete, async (invite) => {
      if (invite.guild?.id === config.guildId) {
        forgetInvite(invite.code);
      }
    });
  },
};

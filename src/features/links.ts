// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { card, cardFlags, text } from "../cards.ts";
import { accounts, inviteUrl, links, websiteUrl } from "../guild.ts";
import { theme } from "../theme.ts";
import type { Feature } from "../types.ts";
import { linkButtonId, linkedAccount } from "../verifyPrompt.ts";

/**
 * the community's links (guild.json "links") and later accounts outside discord. what works today: /links.
 * the rest is for the owner's ai assistant, see AGENTS.md:
 *   AGENT-ASK(account-linking)  link a member to their account on accounts.platform
 *   AGENT-ASK(role-sync)        give discord roles from that platform (group ranks, server ranks)
 *   AGENT-ASK(live-status)      a card with live info (players online, server up or down)
 * never put an api key, cookie or password in this code or in guild.json, secrets go in private/
 */

export const linksFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("links")
        .setDescription(`Links for ${theme.serverName}`)
        .setContexts(InteractionContextType.Guild)
        .toJSON(),
      async execute(interaction) {
        const lines = [
          ...(websiteUrl ? [`**Website:** ${websiteUrl}`] : []),
          ...links.map((link) => `**${link.label}:** ${link.url}`),
          ...(inviteUrl ? [`**Invite friends:** ${inviteUrl}`] : []),
        ];
        if (accounts.linking) {
          const linked = linkedAccount(interaction.user.id);
          lines.push(linked ? `**Your ${accounts.platform} account:** ${linked.account_name}` : `Your ${accounts.platform} account isn't linked yet.`);
        }
        await interaction.reply({
          components: [card(theme.color).addTextDisplayComponents(text(`## ${theme.serverName}\n${lines.join("\n") || "No links set up yet."}`))],
          flags: MessageFlags.Ephemeral | cardFlags,
        });
      },
    },
  ],
  components: [
    {
      prefix: linkButtonId,
      async execute(interaction) {
        // AGENT-ASK(account-linking)
        // Ask: which platform (Roblox, Minecraft, Steam, something else)? Why link at all (staff know who's who,
        //   roles from the game, giveaways only for real players)? Is there a website or only the bot?
        // Then: look up the platform's official way to prove an account (sign-in with OAuth, or a code the member
        //   puts in a public profile) and explain both in plain words; build the one they pick. Save with one INSERT
        //   into account_links (verifyPrompt.ts), handle "already linked to someone else", add /unlink, and set
        //   accounts.linking to true in guild.json only once it works. The button only shows when linking is on.
        await interaction.reply({ content: "Account linking isn't set up yet. Ask the server owner.", flags: MessageFlags.Ephemeral });
      },
    },
  ],
  register() {
    // AGENT-ASK(role-sync)
    // Ask: should roles in the game or group show up on discord? Which rank gives which role? How fast (hourly is fine)?
    // Then: needs account-linking first. A timer (events.ts `every`) reads each linked member's rank from the
    //   platform's public api and gives the matching role from a new checked guild.json map. One role change per
    //   call, skip members who left, never touch staff roles from this job.
    //
    // AGENT-ASK(live-status)
    // Ask: is there something live to show (players online, a game server up or down)? Which channel?
    // Then: a card kept up to date with managedCards.ts, in a new checked optional channel key in guild.ts. Ask
    //   the platform at most once a minute, and if it doesn't answer keep the last value and say when it was from.
  },
};

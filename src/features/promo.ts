// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
} from "discord.js";
import { inviteUrl, isOn, levelRoles, links, websiteUrl } from "../guild.ts";
import { actingMember, isOwner } from "../permissions.ts";
import { theme } from "../theme.ts";
import { truncate } from "../truncate.ts";
import { UserError, type Feature } from "../types.ts";

// AGENT-ASK(promo-text)
// Ask: what is the community about, in one sentence? Who is it for? What do people do there (play a game, make art,
//   study, chat)? What makes it different? Which staff jobs are open? Any hashtags they use?
// Then: rewrite the lines marked "ask the owner" in their words. Short and plain, no made up numbers or promises.
const linkLines = [
  ...links.map((link) => `${link.label}: ${link.url}`),
  websiteUrl ? `Website: ${websiteUrl}` : "",
  inviteUrl ? `Discord: ${inviteUrl}` : "",
].filter(Boolean);

// only what's turned on, so the ad never promises a feature the server doesn't have
const fun = [isOn("eventPosts") && "events", isOn("giveaways") && "giveaways", isOn("polls") && "polls and trivia"].filter(Boolean).join(", ");
const longAd = [
  `# ${theme.serverName}`,
  "**A friendly community with an active team.**", // ask the owner
  "",
  `${theme.serverName} is a place to hang out${isOn("eventPosts") ? ", take part in events" : ""} and meet people.`, // ask the owner
  "",
  "**What you get**",
  fun ? `- ${fun[0]?.toUpperCase()}${fun.slice(1)}` : "",
  isOn("levels") ? `- Levels${levelRoles.size > 0 ? " and roles" : ""} for being active` : "",
  isOn("tickets") ? "- Tickets and an active staff team" : "- An active staff team",
  "",
  isOn("applications") ? "**Want to help?** We are looking for new staff." : "", // ask the owner
  "",
  ...linkLines,
]
  .filter((line, index, all) => line !== "" || all[index - 1] !== "")
  .join("\n");

const shortAd = `**${theme.serverName}** | a friendly community with an active team.${inviteUrl ? ` ${inviteUrl}` : ""}`; // ask the owner

// a dm holds 2000 characters, five long links can pass that
const socialAd = truncate([
  `${theme.serverName}: a friendly community with an active team`, // ask the owner
  "",
  ...linkLines,
  "",
  `#${theme.serverName.toLowerCase().replace(/\s+/gu, "")}`, // ask the owner
].join("\n"), 2000);

export const promoFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("promo")
        .setDescription("Get the ad texts (long, short, social media) in your DMs, ready to copy")
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        if (!isOwner(actor)) {
          throw new UserError("Only the owner can use /promo.");
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          const dm = await actor.createDM();
          await dm.send(`Here are the ${theme.serverName} ad texts. Right click or long press a message and pick Copy Text.`);
          await dm.send({ content: `**Long version**`, flags: MessageFlags.SuppressNotifications });
          // a dm holds 2000 characters, five long links can pass that
          await dm.send({ content: truncate(longAd, 2000), flags: MessageFlags.SuppressEmbeds });
          await dm.send({ content: `**Short version**`, flags: MessageFlags.SuppressNotifications });
          await dm.send({ content: shortAd, flags: MessageFlags.SuppressEmbeds });
          await dm.send({
            content: `**Social media version** (plain text, ${socialAd.length} characters)`,
            flags: MessageFlags.SuppressNotifications,
          });
          await dm.send({ content: socialAd, flags: MessageFlags.SuppressEmbeds });
        } catch (error) {
          // only closed dms get the dm hint, anything else is a real error
          if ((error as { code?: number }).code === RESTJSONErrorCodes.CannotSendMessagesToThisUser) {
            throw new UserError("I could not send you a DM. Please allow DMs from this server and try again.");
          }
          throw error;
        }
        await interaction.editReply("The ad texts are in your DMs.");
      },
    },
  ],
};

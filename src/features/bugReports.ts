// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ChannelType,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThreadAutoArchiveDuration,
} from "discord.js";
import { accents, card, cardFlags, cardText, text, truncate } from "../cards.ts";
import { channels, forumTags, isOn } from "../guild.ts";
import { gulagRecord } from "../gulagStore.ts";
import { isRaidMember } from "../raidGuard.ts";
import { maskText } from "../pii.ts";
import { actingMember } from "../permissions.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";

// /bug and the "Report a bug" button on the tickets card: the form becomes a post in the bug-reports forum.
const bugCooldownMs = 2 * 60 * 1000;
const lastBugReport = new Map<string, number>();

// checked before the form opens too, so nobody types a whole report only to lose it.
function checkCooldown(userId: string): void {
  // a report is a public forum post: jail and the raid hold keep people out of public channels, so out of here too
  if (gulagRecord(userId) || isRaidMember(userId)) {
    throw new UserError("You can't send bug reports right now.");
  }
  if (Date.now() - (lastBugReport.get(userId) ?? 0) < bugCooldownMs) {
    throw new UserError("You just sent a bug report. Please wait two minutes before the next one.");
  }
}

export function bugForm(): ModalBuilder {
  // labels max 45 characters (Discord limit).
  const field = (id: string, label: string, style: TextInputStyle, max: number, placeholder: string, required = true) =>
    new LabelBuilder()
      .setLabel(label)
      .setTextInputComponent(new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(required).setPlaceholder(placeholder));
  return new ModalBuilder()
    .setCustomId("bug-form")
    .setTitle("Report a bug")
    .addLabelComponents(
      field("title", "Short title", TextInputStyle.Short, 80, "The save button does nothing"),
      field("where", "Where? (place, page or command)", TextInputStyle.Short, 100, "Settings page, #general, /rank"),
      field("steps", "What did you do? (steps)", TextInputStyle.Paragraph, 1000, "1. Open ... 2. Click ..."),
      field("expected", "What should happen?", TextInputStyle.Paragraph, 500, "It should ...", false),
      field("actual", "What happened instead?", TextInputStyle.Paragraph, 1000, "Nothing happened and ..."),
    );
}

export const bugReportsFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("bug")
        .setDescription(`Report a bug on ${theme.serverName}`)
        .setContexts(InteractionContextType.Guild)
        .toJSON(),
      async execute(interaction) {
        checkCooldown(interaction.user.id);
        await interaction.showModal(bugForm());
      },
    },
  ],
  components: [
    {
      prefix: "bug",
      async execute(interaction) {
        if (interaction.isButton()) {
          checkCooldown(interaction.user.id);
          await interaction.showModal(bugForm());
        }
      },
    },
    {
      prefix: "bug-form",
      async execute(interaction) {
        if (!interaction.isModalSubmit()) {
          return;
        }
        const member = actingMember(interaction);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        checkCooldown(member.id);
        // set right after the check, before any await, so two forms sent together can't both post
        const now = Date.now();
        // only entries inside the cooldown matter, so the map can't grow with every reporter ever
        for (const [id, at] of lastBugReport) {
          if (now - at >= bugCooldownMs) {
            lastBugReport.delete(id);
          }
        }
        lastBugReport.set(member.id, now);
        try {
          const raw = (id: string) => interaction.fields.getTextInputValue(id).trim();
          // a title of only spaces is empty after trim, and discord refuses a post with no name
          const title = raw("title") || "Bug report";
          // the post is public: member text must not become headings or fake links.
          // cut after escaping, a report full of * doubles in size and could pass the card limit
          // personal info is masked too: the doxx filter never sees a post the bot makes
          const plain = (value: string, max: number) => truncate(cardText(maskText(value)), max);
          const value = (id: string, max: number) => plain(raw(id), max);
          const forum = await interaction.client.channels.fetch(channels.bugReports);
          if (forum?.type !== ChannelType.GuildForum) {
            throw new UserError(`Bug reports are not working right now. ${isOn("tickets") ? "Please open a ticket instead." : "Please tell a staff member."}`);
          }
          const open = forum.availableTags.find((tag) => tag.name === forumTags.open);
          const thread = await forum.threads.create({
            name: truncate(maskText(title), 100),
            autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
            appliedTags: open ? [open.id] : [],
            reason: `Bug report by ${member.user.tag}`,
            message: {
              components: [
                card(accents.red).addTextDisplayComponents(
                  text(
                    [
                      `## ${plain(title, 200)}`,
                      `Reported by <@${member.id}>`,
                      `**Where:** ${value("where", 100)}`,
                      "### What they did",
                      value("steps", 1000),
                      ...(raw("expected") ? ["### What should happen", value("expected", 500)] : []),
                      "### What happened instead",
                      value("actual", 1000),
                      "",
                      "-# Add screenshots or a video in this post.",
                    ].join("\n"),
                  ),
                ),
              ],
              flags: cardFlags,
              allowedMentions: { users: [member.id] },
            },
          });
          await interaction.editReply(`Thanks! Your report is in ${thread.url}`);
        } catch (error) {
          // nothing got posted, so they can try again right away
          lastBugReport.delete(member.id);
          throw error;
        }
      },
    },
  ],
};

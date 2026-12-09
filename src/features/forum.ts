// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type ForumChannel,
  type ThreadChannel,
} from "discord.js";
import { accents, card, cardFlags, text } from "../cards.ts";
import { groupTagIds } from "../forumTags.ts";
import { channels, forumTags, rankNames } from "../guild.ts";
import { actingMember, onTeam, requireAdmin } from "../permissions.ts";
import { UserError, type Feature } from "../types.ts";

interface Status {
  label: string;
  group: string[];
  close: boolean;
  accent: number;
  message: string;
}

const ideaGroup = [forumTags.planned, forumTags.done, forumTags.declined];

const ideaStatuses: Record<string, Status> = {
  planned: { label: forumTags.planned, group: ideaGroup, close: false, accent: accents.blue, message: "It is on our list." },
  done: { label: forumTags.done, group: ideaGroup, close: true, accent: accents.green, message: "Thanks, it is in." },
  declined: {
    label: forumTags.declined,
    group: ideaGroup,
    close: true,
    accent: accents.red,
    message: "Thanks. We decided not to do this one.",
  },
};

const forumStatuses: Record<string, Record<string, Status>> = {
  [channels.bugReports]: {
    done: {
      label: forumTags.fixed,
      group: [forumTags.open, forumTags.fixed],
      close: true,
      accent: accents.green,
      message: "Thanks for the report, it is fixed.",
    },
  },
  [channels.feedback]: ideaStatuses,
};

const markHint = `Use /mark inside a post in <#${channels.bugReports}> or <#${channels.feedback}>.`;

async function forumPost(
  interaction: ChatInputCommandInteraction,
  forumIds: string[],
  hint: string,
): Promise<{ thread: ThreadChannel; forum: ForumChannel }> {
  const thread = interaction.channel;
  if (!thread?.isThread() || thread.parentId === null || !forumIds.includes(thread.parentId)) {
    throw new UserError(hint);
  }
  const forum = await interaction.client.channels.fetch(thread.parentId);
  if (forum?.type !== ChannelType.GuildForum) {
    throw new UserError("The forum is not available.");
  }
  return { thread, forum };
}

function tagId(forum: ForumChannel, name: string): string {
  const tag = forum.availableTags.find((item) => item.name === name);
  if (!tag) {
    throw new UserError(`The tag ${name} is missing in this forum.`);
  }
  return tag.id;
}

function withTag(applied: readonly string[], remove: string[], add: string): string[] {
  return [...applied.filter((id) => !remove.includes(id)), add].slice(-5);
}

export const forumFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("solved")
        .setDescription("Mark this help post as solved and archive it")
        .setContexts(InteractionContextType.Guild)
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        const { thread, forum } = await forumPost(
          interaction,
          [channels.help],
          `Use /solved inside a post in <#${channels.help}>.`,
        );
        const staff = thread.permissionsFor(actor).has(PermissionFlagsBits.ManageThreads) || onTeam(actor);
        if (thread.ownerId !== actor.id && !staff) {
          throw new UserError("Only the author of the post or staff can mark it as solved.");
        }
        const solved = tagId(forum, forumTags.solved);
        await interaction.reply({
          components: [
            card(accents.green).addTextDisplayComponents(
              text(
                `### Solved\nSolved by <@${actor.id}>. This post is now marked solved and archived.\n` +
                  `Problem back? Make a new post in <#${channels.help}>.`,
              ),
            ),
          ],
          flags: cardFlags,
          allowedMentions: { parse: [] },
        });
        await thread.setAppliedTags(withTag(thread.appliedTags, [solved], solved), `Solved by ${actor.user.tag}`);
        await thread.setArchived(true, `Solved by ${actor.user.tag}`);
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("mark")
        .setDescription(`${rankNames.admin} and up: set the status of the bug report or feedback post you are in`)
        .setContexts(InteractionContextType.Guild)
        // shown to Manage Server like the other admin commands; requireAdmin does the real check.
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addStringOption((option) =>
          option
            .setName("status")
            .setDescription("New status")
            .setRequired(true)
            .addChoices(
              { name: forumTags.planned, value: "planned" },
              { name: `${forumTags.done} (${forumTags.fixed} in bug reports)`, value: "done" },
              { name: forumTags.declined, value: "declined" },
            ),
        )
        .addStringOption((option) =>
          option.setName("note").setDescription("Optional note for the author").setMaxLength(500),
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        requireAdmin(actor, "/mark");
        const parentId = interaction.channel?.isThread() ? interaction.channel.parentId : null;
        const available = parentId ? forumStatuses[parentId] : undefined;
        if (!parentId || !available) {
          throw new UserError(markHint);
        }
        const choice = interaction.options.getString("status", true);
        const status = available[choice];
        if (!status) {
          throw new UserError(
            `${forumTags[choice as keyof typeof forumTags] ?? choice} is not a status here. In this forum: ${Object.values(available)
              .map((item) => item.label)
              .join(", ")}.`,
          );
        }
        const { thread, forum } = await forumPost(interaction, [parentId], markHint);
        const group = groupTagIds(forum.availableTags, status.group);
        const chosen = tagId(forum, status.label);
        const note = interaction.options.getString("note");
        await interaction.reply({
          components: [
            card(status.accent).addTextDisplayComponents(
              text(
                `### ${status.label}\nMarked as **${status.label}** by <@${actor.id}>. ${status.message}` +
                  (note ? `\n> ${note.replaceAll("\n", "\n> ")}` : "") +
                  (status.close ? "\nThis post is now archived." : ""),
              ),
            ),
          ],
          flags: cardFlags,
          allowedMentions: { parse: [] },
        });
        await thread.setAppliedTags(withTag(thread.appliedTags, group, chosen), `${status.label} by ${actor.user.tag}`);
        if (status.close) {
          await thread.setArchived(true, `${status.label} by ${actor.user.tag}`);
        }
      },
    },
  ],
};

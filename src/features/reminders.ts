// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  DiscordAPIError,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type Client,
} from "discord.js";
import { card, cardFlags, text, timestamp, truncate } from "../cards.ts";
import { all, changes, one, run } from "../db.ts";
import { parseDuration, timeSpan } from "../duration.ts";
import { brief, every } from "../events.ts";
import { locale, timeZone } from "../guild.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";

/** /remind: a dm when the time comes. closed dms: a ping in the channel with a button only that member can open */
run(`CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  text TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  posted_at INTEGER
)`);
run("CREATE INDEX IF NOT EXISTS reminders_due ON reminders (due_at)");
// autocomplete asks on every key press
run("CREATE INDEX IF NOT EXISTS reminders_user ON reminders (user_id)");

const perMember = 25;
const longest = 365 * 86_400_000;
// a ping in the channel waits this long for its button, then the reminder goes
const buttonKeptMs = 7 * 86_400_000;

interface Reminder {
  id: number;
  user_id: string;
  channel_id: string;
  text: string;
  due_at: number;
  created_at: number;
}

/** checks a new reminder. returns when it's due */
export function reminderDue(input: string, now: number, count: number): number {
  const ms = parseDuration(input);
  if (ms === null) throw new UserError("Write the time like `30m`, `2h`, `1d` or `1w2d`.");
  if (ms > longest) throw new UserError("Reminders can be up to a year away.");
  if (count >= perMember) throw new UserError(`You have ${perMember} reminders already. Cancel one with \`/remind cancel\`, or press **Show my reminder** on ones posted in a channel.`);
  return now + ms;
}

const reminderCard = (row: Reminder) =>
  card(theme.color).addTextDisplayComponents(text(`## ⏰ Reminder\n${row.text}\n-# You set this ${timestamp(row.created_at)} in <#${row.channel_id}>.`));

async function deliver(client: Client, row: Reminder): Promise<void> {
  try {
    const user = await client.users.fetch(row.user_id);
    await user.send({ components: [reminderCard(row)], flags: cardFlags });
    changes("DELETE FROM reminders WHERE id = ?", row.id);
    return;
  } catch (error) {
    // a network drop isn't "dms closed": a ping now could double a dm that got through, so wait for the next round
    if (!(error instanceof DiscordAPIError) && Date.now() - row.due_at < 86_400_000) return;
    // dms closed or the account is gone: try the channel instead
  }
  try {
    const channel = await client.channels.fetch(row.channel_id);
    if (!channel?.isSendable()) {
      console.error(`Reminder ${row.id} could not be delivered (DMs closed, channel gone), dropped`);
      changes("DELETE FROM reminders WHERE id = ?", row.id);
      return;
    }
    // one ping per member at a time: 25 reminders a minute apart would be 25 posts in a public channel.
    // the button from the last 10 minutes shows this one too, an older one may be gone or scrolled away
    // stamped with the ping's own time, or each one that joins would keep the window open for good
    const ping = one<{ at: number | null }>("SELECT MAX(posted_at) AS at FROM reminders WHERE user_id = ? AND posted_at > ?", row.user_id, Date.now() - 10 * 60_000)?.at;
    if (ping) {
      run("UPDATE reminders SET posted_at = ? WHERE id = ?", ping, row.id);
      return;
    }
    // the text stays behind the button: a reminder must not post something past the personal-info guard
    await channel.send({
      components: [
        card(theme.color).addTextDisplayComponents(text(`<@${row.user_id}> your reminder is here. Your DMs are closed, so press the button to see it.`)),
        new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`remind-show:${row.id}`).setStyle(ButtonStyle.Primary).setLabel("Show my reminder")),
      ],
      flags: cardFlags,
      allowedMentions: { users: [row.user_id] },
    });
    run("UPDATE reminders SET posted_at = ? WHERE id = ?", Date.now(), row.id);
  } catch (error) {
    // a network drop or a discord outage isn't an answer: try again next round, for up to a day
    if (!(error instanceof DiscordAPIError) && Date.now() - row.due_at < 86_400_000) return;
    console.error(`Reminder ${row.id} could not be delivered, dropped`, brief(error));
    changes("DELETE FROM reminders WHERE id = ?", row.id);
  }
}

const mine = (userId: string) => all<Reminder>("SELECT * FROM reminders WHERE user_id = ? AND posted_at IS NULL ORDER BY due_at", userId);
// ones already pinged in a channel still wait for their button, so they count toward the 25 too
const countOf = (userId: string) => one<{ n: number }>("SELECT COUNT(*) AS n FROM reminders WHERE user_id = ?", userId)?.n ?? 0;
const dueLabel = (at: number) => new Date(at).toLocaleString(locale, { timeZone, dateStyle: "short", timeStyle: "short" });

export const remindersFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("remind")
        .setDescription("Reminders, sent to you by DM")
        .setContexts(InteractionContextType.Guild)
        .addSubcommand((sub) =>
          sub
            .setName("me")
            .setDescription("Set a reminder")
            .addStringOption((option) => option.setName("in").setDescription("When, like 30m, 2h, 1d or 1w").setRequired(true).setMaxLength(20))
            .addStringOption((option) => option.setName("text").setDescription("What to remind you of").setRequired(true).setMaxLength(500)),
        )
        .addSubcommand((sub) => sub.setName("list").setDescription("Your reminders"))
        .addSubcommand((sub) =>
          sub
            .setName("cancel")
            .setDescription("Cancel a reminder")
            .addIntegerOption((option) => option.setName("which").setDescription("Which one").setRequired(true).setAutocomplete(true)),
        )
        .toJSON(),
      async autocomplete(interaction) {
        await interaction.respond(
          mine(interaction.user.id)
            .slice(0, 25)
            .map((row) => ({ name: truncate(`${dueLabel(row.due_at)}: ${row.text}`, 100), value: row.id })),
        );
      },
      async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const userId = interaction.user.id;
        if (sub === "me") {
          // a closed dm sends the ping to this channel, so it must be one the member can write in
          const write = interaction.channel?.isThread() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
          if (!interaction.memberPermissions?.has(write)) throw new UserError("Set reminders in a channel you can write in.");
          const due = reminderDue(interaction.options.getString("in", true), Date.now(), countOf(userId));
          const body = interaction.options.getString("text", true).trim();
          run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at) VALUES (?, ?, ?, ?, ?)", userId, interaction.channelId, body, due, Date.now());
          await interaction.reply({ content: `Got it. I'll remind you ${timestamp(due)} by DM.`, flags: MessageFlags.Ephemeral });
          return;
        }
        if (sub === "list") {
          const rows = mine(userId);
          const lines = rows.map((row) => `- ${timestamp(row.due_at)}: ${truncate(row.text, 120)}`);
          await interaction.reply({
            components: [card(theme.color).addTextDisplayComponents(text(rows.length > 0 ? `## Your reminders\n${lines.join("\n")}` : "You have no reminders. Set one with `/remind me`."))],
            flags: cardFlags | MessageFlags.Ephemeral,
          });
          return;
        }
        // only the member's own: the id comes from them, so the user_id check is what keeps others' safe
        if (changes("DELETE FROM reminders WHERE id = ? AND user_id = ?", interaction.options.getInteger("which", true), userId) === 0) {
          throw new UserError("That reminder isn't yours or is already gone. Pick one from the list.");
        }
        await interaction.reply({ content: "Reminder cancelled.", flags: MessageFlags.Ephemeral });
      },
    },
  ],
  components: [
    {
      prefix: "remind-show",
      async execute(interaction, [id = ""]) {
        if (!interaction.isButton()) return;
        const pressed = one<Reminder>("SELECT * FROM reminders WHERE id = ?", Number(id));
        if (pressed && pressed.user_id !== interaction.user.id) throw new UserError("This reminder is for someone else.");
        // every reminder that waits behind a button, a few at a time
        const found = all<Reminder>("SELECT * FROM reminders WHERE user_id = ? AND posted_at IS NOT NULL ORDER BY due_at LIMIT 6", interaction.user.id);
        const rows = found.slice(0, 5);
        if (rows.length === 0) throw new UserError(`This reminder is gone (they're kept for ${timeSpan(buttonKeptMs)}).`);
        const more = found.length > 5 ? [text("-# More are waiting, press the button again.")] : [];
        await interaction.reply({ components: [...rows.map(reminderCard), ...more], flags: cardFlags | MessageFlags.Ephemeral });
        for (const row of rows) changes("DELETE FROM reminders WHERE id = ?", row.id);
      },
    },
  ],
  register(client) {
    every(30_000, "reminders", async () => {
      changes("DELETE FROM reminders WHERE posted_at IS NOT NULL AND posted_at < ?", Date.now() - buttonKeptMs);
      for (const row of all<Reminder>("SELECT * FROM reminders WHERE posted_at IS NULL AND due_at <= ? ORDER BY due_at LIMIT 20", Date.now())) {
        await deliver(client, row);
      }
    });
  },
};

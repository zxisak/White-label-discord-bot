// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { Events, InteractionContextType, MessageFlags, SlashCommandBuilder, type Client, type Message, type PartialMessage } from "discord.js";
import { accents, card, cardFlags, text, timestamp } from "../cards.ts";
import { all, changes, getValue, one, run, setValue } from "../db.ts";
import { dayKey, decide, hourLabel, keyTime, nextDayStart } from "../dailyDay.ts";
import { every, listen } from "../events.ts";
import { channels, dayStartHour, timeZone } from "../guild.ts";
import { refreshCard, registerCard, type ManagedCard } from "../managedCards.ts";
import { actingMember, isStaff } from "../permissions.ts";
import { asciiDigits } from "../pii.ts";
import { markQuietDelete } from "../quietDelete.ts";
import type { Feature } from "../types.ts";

// daily count: one number per day, forever counting up. The first person to post today's number gets the check mark;
// everything else posted that day is removed. A day nobody counts just waits (no skip, no reset). Staff can talk.
run(
  "CREATE TABLE IF NOT EXISTS daily_count (day INTEGER PRIMARY KEY, day_key TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, message_id TEXT NOT NULL, at INTEGER NOT NULL)",
);

interface Claim {
  day: number;
  day_key: string;
  user_id: string;
  message_id: string;
}

// "0" is a counter whose data was removed with /forget
const who = (userId: string): string => (userId === "0" ? "someone" : `<@${userId}>`);
const latest = (): Claim | undefined => one<Claim>("SELECT day, day_key, user_id, message_id FROM daily_count ORDER BY day DESC LIMIT 1");

const countCard: ManagedCard = {
  key: "daily-count",
  channelId: channels.counting,
  pin: true,
  async render() {
    const now = Date.now();
    const last = latest();
    const next = (last?.day ?? 0) + 1;
    const today =
      // >= like decide(): a later day start can put the last claim a day ahead
      last && keyTime(last.day_key) >= keyTime(dayKey(now))
        ? `Today's Day **${last.day}** was counted by ${who(last.user_id)} ✅\nNext: Day **${next}** ${timestamp(nextDayStart(now))}`
        : `Today's number: **${next}**`;
    return {
      components: [
        card(accents.blue).addTextDisplayComponents(
          text(
            "## Daily Count\nOne number per day. The first person to post today's number gets the ✅.\n\n" +
              `${today}\n\n-# A new day starts at ${hourLabel(dayStartHour)} (${timeZone} time). Everything else posted here is removed. \`/count\` shows who has won the most days.`,
          ),
        ),
      ],
      files: [],
    };
  },
};

// one short note at a time: a crowd racing at the day start must not make the bot flood the channel.
let lastNote = 0;
async function remove(message: Message, note: string): Promise<void> {
  // a late or wrong number would flood message-logs at every day start. anything else stays logged, it can be evidence
  if (/^\p{Nd}+$/u.test(message.content.trim()) && message.attachments.size === 0 && message.stickers.size === 0) {
    markQuietDelete(message.id);
  }
  await message.delete().catch(() => undefined);
  if (Date.now() - lastNote < 5000 || !message.channel.isSendable()) {
    return;
  }
  lastNote = Date.now();
  const sent = await message.channel.send({
    components: [card(accents.blue).addTextDisplayComponents(text(`<@${message.author.id}> ${note}`))],
    flags: cardFlags,
    allowedMentions: { parse: [] },
  });
  setTimeout(() => void sent.delete().catch(() => undefined), 10_000).unref();
}

async function onMessage(message: Message): Promise<void> {
  if (message.channelId !== channels.counting || message.author.bot || message.system || !message.inGuild()) {
    return;
  }
  // staff may talk here; a number from staff plays by the same rules as everyone.
  if (message.member && isStaff(message.member) && !/^\p{Nd}+$/u.test(message.content.trim())) {
    return;
  }
  // the time the post was sent, not when the bot read it: a post from 17:59:59 never counts for the next day.
  const now = message.createdTimestamp;
  const today = dayKey(now);
  const last = latest();
  const decided = decide(last, today, message.content);
  // just the number: a picture or sticker riding on the winning post would stay up all day
  const { result, next } = decided.result === "claim" && (message.attachments.size > 0 || message.stickers.size > 0) ? { ...decided, result: "wrong" as const } : decided;
  const taken = (claim: Claim): string =>
    `Day **${claim.day}** was already counted today by ${who(claim.user_id)}. Come back ${timestamp(nextDayStart(now))} for Day **${claim.day + 1}**!`;
  if (result === "taken" && last) {
    await remove(message, taken(last));
    return;
  }
  // synchronous check-and-insert (no await before it), and UNIQUE keys: two posts at once can't both win.
  if (result === "wrong" || changes("INSERT OR IGNORE INTO daily_count (day, day_key, user_id, message_id, at) VALUES (?, ?, ?, ?, ?)", next, today, message.author.id, message.id, now) === 0) {
    // the insert lost to someone who already won today: they posted the right number, just too late
    const winner = result === "wrong" ? undefined : one<Claim>("SELECT day, day_key, user_id, message_id FROM daily_count WHERE day_key = ?", today);
    await remove(message, winner ? taken(winner) : `Today's number is **${next}**. Only that number counts here.`);
    return;
  }
  await message.react("✅").catch(() => undefined);
  await refreshCard(message.client, "daily-count");
}

// today's winning post deleted or edited is replaced by the bot's own record, so nobody can erase the day.
// older days live on in the database and /count; a channel purge must not repost every past day.
function todaysClaim(messageId: string): Claim | undefined {
  const last = latest();
  return last && last.message_id === messageId && keyTime(last.day_key) >= keyTime(dayKey(Date.now())) ? last : undefined;
}

async function protect(client: Client, ids: string[]): Promise<void> {
  for (const id of ids) {
    const claim = todaysClaim(id);
    if (!claim) {
      continue;
    }
    const channel = await client.channels.fetch(channels.counting).catch(() => null);
    if (!channel?.isSendable()) {
      return;
    }
    const sent = await channel.send({
      components: [card(accents.blue).addTextDisplayComponents(text(`✅ **Day ${claim.day}** was counted first by <@${claim.user_id}>.`))],
      flags: cardFlags,
      allowedMentions: { parse: [] },
    });
    run("UPDATE daily_count SET message_id = ? WHERE day = ?", sent.id, claim.day);
  }
}

async function onEdit(old: Message | PartialMessage, message: Message | PartialMessage): Promise<void> {
  if (message.channelId !== channels.counting) {
    return;
  }
  const claim = todaysClaim(message.id);
  const full = message.partial ? await message.fetch().catch(() => null) : message;
  // staff may edit their chat here, but a winning post is checked like anyone's
  if (!full || full.author.bot || (full.member && isStaff(full.member) && !claim)) {
    return;
  }
  // a pin, a thread started on it or a link preview is an update too, only a real change of the post counts
  const changed = old.partial
    ? full.editedTimestamp !== null && Date.now() - full.editedTimestamp < 60_000
    : old.content !== full.content || old.attachments.size !== full.attachments.size;
  if (!changed) {
    return;
  }
  // only today's claim with just its number may stay; an old number edited into chat or an ad goes
  // (the delete event posts the bot's record for today's)
  if (!claim || asciiDigits(full.content.trim()) !== String(claim.day) || full.attachments.size > 0) {
    await full.delete().catch(() => undefined);
  }
}

export const dailyCountFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("count")
        .setDescription("Daily count: who has won the most days")
        .setContexts(InteractionContextType.Guild)
        .toJSON(),
      async execute(interaction) {
        const member = actingMember(interaction);
        const top = all<{ user_id: string; wins: number }>(
          "SELECT user_id, COUNT(*) AS wins FROM daily_count WHERE user_id <> '0' GROUP BY user_id ORDER BY wins DESC, MIN(day) ASC LIMIT 10",
        );
        const mine = one<{ wins: number }>("SELECT COUNT(*) AS wins FROM daily_count WHERE user_id = ?", member.id)?.wins ?? 0;
        const days = latest()?.day ?? 0;
        await interaction.reply({
          components: [
            card(accents.blue).addTextDisplayComponents(
              text(
                `## Daily Count\nDays counted so far: **${days}**\n\n` +
                  (top.length ? top.map((row, i) => `**${i + 1}.** <@${row.user_id}> · ${row.wins} ${row.wins === 1 ? "day" : "days"}`).join("\n") : "Nobody has counted a day yet.") +
                  `\n\nYou: **${mine}** ${mine === 1 ? "day" : "days"}`,
              ),
            ),
          ],
          flags: cardFlags | MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      },
    },
  ],
  register(client) {
    registerCard(countCard);
    listen(client, Events.MessageCreate, async (message) => onMessage(message));
    listen(client, Events.MessageUpdate, async (old, message) => onEdit(old, message));
    listen(client, Events.MessageDelete, async (message) => protect(client, [message.id]));
    listen(client, Events.MessageBulkDelete, async (messages) => protect(client, [...messages.keys()]));
    // at the day start the card switches to the new day's number.
    client.once(Events.ClientReady, () => {
      every(60_000, "daily count day change", async () => {
        const today = dayKey(Date.now());
        if (getValue("dailycount:card-day") !== today) {
          if (await refreshCard(client, "daily-count")) {
            setValue("dailycount:card-day", today);
          }
        }
      });
    });
  },
};

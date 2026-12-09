// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  AttachmentBuilder,
  ChannelType,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  Events,
  type Attachment,
  type Client,
  type Message,
  type MessageReaction,
  type PartialMessage,
  type PartialMessageReaction,
} from "discord.js";
import { card, cardFlags, cardText, text, truncate } from "../cards.ts";
import { closeCut } from "../truncate.ts";
import { config } from "../config.ts";
import { all, getValue, one, run, setValue } from "../db.ts";
import { every, listen, brief } from "../events.ts";
import { channels, isOn, locale, optionalIds, roles } from "../guild.ts";
import { theme } from "../theme.ts";
import type { Feature } from "../types.ts";
import { membersLoaded } from "./join.ts";
import { pings, weeklyTop } from "./levels.ts";
import { gulagRecord } from "../gulagStore.ts";
import { isRaidMember } from "../raidGuard.ts";
import { keyTime, previousWeekKey } from "../dailyDay.ts";

// starboard: 5 stars (not counting the author's own) reposts a message in the starboard channel.
const STARS_NEEDED = 5;
const STAR_IMAGE_MAX = 8 * 1024 * 1024;
run("CREATE TABLE IF NOT EXISTS starboard (message_id TEXT PRIMARY KEY, star_message_id TEXT NOT NULL)");
// who wrote it, so a ban takes their posts off the board too (older rows have none)
if (!one("SELECT 1 FROM pragma_table_info('starboard') WHERE name = 'author_id'")) {
  run("ALTER TABLE starboard ADD COLUMN author_id TEXT");
}

// one star update at a time per message, so two stars at once can't post it twice.
const starQueue = new Map<string, Promise<void>>();
// a run that hasn't started yet reads the newest count anyway, so star spam can't pile up runs (each one costs api calls)
const starWaiting = new Set<string>();
function queueStars(reaction: MessageReaction | PartialMessageReaction): Promise<void> {
  // other emoji must not take a waiting run's place, the star that comes in meanwhile would be lost
  if (reaction.emoji.name !== "⭐") {
    return Promise.resolve();
  }
  const id = reaction.message.id;
  if (starWaiting.has(id)) {
    return starQueue.get(id) ?? Promise.resolve();
  }
  starWaiting.add(id);
  const next = (starQueue.get(id) ?? Promise.resolve()).then(() => {
    starWaiting.delete(id);
    return stars(reaction);
  }).catch((error: unknown) => console.error("Starboard failed", brief(error)));
  starQueue.set(id, next);
  void next.finally(() => {
    if (starQueue.get(id) === next) {
      starQueue.delete(id);
    }
  });
  return next;
}

async function stars(reaction: MessageReaction | PartialMessageReaction): Promise<void> {
  if (reaction.emoji.name !== "⭐") {
    return;
  }
  const full = reaction.partial ? await reaction.fetch() : reaction;
  const message = full.message.partial ? await full.message.fetch() : full.message;
  if (message.guildId !== config.guildId || message.author.bot || message.channelId === channels.starboard) {
    return;
  }
  // only messages normal members can already see: never staff chats, private threads, tickets or age-restricted channels.
  const channel = message.channel;
  if (
    channel.isDMBased() ||
    channel.type === ChannelType.PrivateThread ||
    (channel.isThread() ? channel.parent?.nsfw === true : "nsfw" in channel && channel.nsfw) ||
    !channel.permissionsFor(roles.member)?.has(PermissionFlagsBits.ViewChannel)
  ) {
    return;
  }
  const saved = one<{ star_message_id: string }>("SELECT star_message_id FROM starboard WHERE message_id = ?", message.id);
  // not on the board and under 5 stars even counting the author and bots: nothing to do, skip the user fetch
  if (!saved && full.count < STARS_NEEDED) {
    return;
  }
  // jailed and held-back accounts can't push a post onto the board, the same as they get no xp
  const count =
    full.count === 0
      ? 0
      : (await full.users.fetch()).filter((user) => !user.bot && user.id !== message.author.id && !gulagRecord(user.id) && !isRaidMember(user.id)).size;
  // nobody stars it any more: off the board, no "⭐ 0" post left up
  if (saved && count === 0) {
    await unstar(message.client, message.id);
    return;
  }
  const board = await message.client.channels.fetch(channels.starboard);
  if (!board?.isTextBased() || !board.isSendable()) {
    return;
  }
  const image = message.attachments.find((file) => file.contentType?.startsWith("image/"));
  if (saved) {
    const posted = await board.messages.fetch(saved.star_message_id).catch(() => null);
    if (!posted) {
      return;
    }
    // the copy from the first post is kept as is; older posts without one get it now
    const kept = image ? posted.attachments.find((file) => file.name.startsWith("star.")) : undefined;
    const copy = image && !kept ? await copyImage(image) : null;
    await posted.edit({
      components: render(message, count, picture(image, kept?.name ?? copy?.name), image),
      // attachment:// only finds files this edit lists, so the kept copy is listed again
      // no picture any more (edited out): the old copy goes too
      ...(copy ? { files: [copy.file] } : kept ? { attachments: [kept] } : !image ? { attachments: [] } : {}),
      flags: cardFlags,
      allowedMentions: { parse: [] },
    });
    return;
  }
  if (count >= STARS_NEEDED) {
    // a banned or gone author's post was taken off the board, a late star must not put it back
    if (!(message.guild?.members.cache.has(message.author.id) || (await message.guild?.members.fetch(message.author.id).catch(() => null)))) {
      return;
    }
    const copy = image ? await copyImage(image) : null;
    const posted = await board.send({
      components: render(message, count, picture(image, copy?.name), image),
      files: copy ? [copy.file] : [],
      flags: cardFlags,
      allowedMentions: { parse: [] },
    });
    run("INSERT OR IGNORE INTO starboard (message_id, star_message_id, author_id) VALUES (?, ?, ?)", message.id, posted.id, message.author.id);
  }
}

// discord's image links stop working after about a day, so the starboard post carries its own copy
async function copyImage(image: Attachment): Promise<{ file: AttachmentBuilder; name: string } | null> {
  if (image.size > STAR_IMAGE_MAX) {
    return null;
  }
  try {
    const response = await fetch(image.url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
    if (!response.ok || Number(response.headers.get("content-length") ?? 0) > STAR_IMAGE_MAX) {
      return null;
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > STAR_IMAGE_MAX) {
      return null;
    }
    const name = `star.${/\.(png|jpe?g|gif|webp)$/iu.exec(image.name)?.[1]?.toLowerCase() ?? "png"}`;
    return { file: new AttachmentBuilder(data, { name }), name };
  } catch (error) {
    console.error("Starboard image copy failed", brief(error));
    return null;
  }
}

// a starred message deleted (for example for breaking rules) must not stay public on the starboard.
async function unstar(client: Client, messageId: string): Promise<void> {
  const saved = one<{ star_message_id: string }>("SELECT star_message_id FROM starboard WHERE message_id = ?", messageId);
  if (!saved) {
    return;
  }
  const board = await client.channels.fetch(channels.starboard).catch(() => null);
  if (!board?.isTextBased()) {
    run("DELETE FROM starboard WHERE message_id = ?", messageId);
    return;
  }
  // the row goes only once the post is gone: it's the only way to find the post again
  const remove = () =>
    board.messages.delete(saved.star_message_id).then(
      () => void run("DELETE FROM starboard WHERE message_id = ?", messageId),
      (error: { code?: number }) => {
        if (error.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
        run("DELETE FROM starboard WHERE message_id = ?", messageId);
      },
    );
  await remove().catch((error: unknown) => {
    // /forget drops the row anyway, so one more try in a minute
    console.error("Starboard post delete failed, trying again in a minute", brief(error));
    setTimeout(() => {
      remove().catch((again: unknown) => console.error("Starboard post delete failed again", brief(again)));
    }, 60_000).unref();
  });
}

/** takes down every starboard repost of one member (a ban, /forget) */
export async function unstarAuthor(client: Client, userId: string): Promise<void> {
  // a star run still posting has no row yet, so its repost would stay up: wait for every run first (they never reject)
  await Promise.all(starQueue.values());
  for (const { message_id } of all<{ message_id: string }>("SELECT message_id FROM starboard WHERE author_id = ?", userId)) {
    await queueUnstar(client, message_id);
  }
}

// an edited starred message: the starboard copy gets the new text, same path as a star change
async function restar(message: Message | PartialMessage): Promise<void> {
  if (!one("SELECT 1 FROM starboard WHERE message_id = ?", message.id)) {
    return;
  }
  const full = message.partial ? await message.fetch() : message;
  const reaction = full.reactions.cache.find((r) => r.emoji.name === "⭐");
  if (reaction) {
    await queueStars(reaction);
  }
}

/** after a star run still posting, or its insert would put a deleted or cleared post back on the board */
const queueUnstar = (client: Client, id: string): Promise<void> => (starQueue.get(id) ?? Promise.resolve()).then(() => unstar(client, id));

/** the post's own copy, or discord's link when the copy failed (that link dies after a day, better than no picture) */
function picture(image: Attachment | undefined, copyName: string | undefined): string | null {
  return copyName ? `attachment://${copyName}` : (image?.url ?? null);
}

// the copy sits in the bot's own card: a member's fake [Jump to message](link) or # heading must show as typed
const starText = (content: string): string => cardText(content, true);

function render(message: Message, count: number, imageUrl: string | null, image: Attachment | undefined) {
  const container = card(0xf1c40f).addTextDisplayComponents(
    text(
      `### ⭐ ${count} · <#${message.channelId}>\n<@${message.author.id}>\n` +
        (message.content ? `${closeCut(truncate(starText(message.content), 1500))}\n` : "") +
        `\n[Jump to message](${message.url})`,
    ),
  );
  if (imageUrl) {
    // the member's own alt text comes along for screen readers
    const alt = image?.description ? truncate(image.description, 1024) : undefined;
    container.addMediaGalleryComponents((gallery) => gallery.addItems((item) => (alt ? item.setDescription(alt) : item).setURL(imageUrl).setSpoiler(image?.spoiler ?? false)));
  }
  return [container];
}

// weekly top chatters: weeks end Sunday at the day start in guild.json's timeZone; the week that just ended is posted once,
// also later if the bot was offline then. #1 gets the weekly role (if set) until the next post.
let weeklyWarned = false;

async function weekly(client: Client): Promise<void> {
  const ended = previousWeekKey(Date.now());
  const posted = getValue("weekly:posted");
  if (!posted) {
    setValue("weekly:posted", ended); // first start: begin with the week that is running now
    return;
  }
  // an earlier day start in guild.json can step back to a week that's already posted
  if (keyTime(posted) >= keyTime(ended)) {
    return;
  }
  // without a channel to post in, the work below would run again every 10 minutes for nothing
  const channel = await client.channels.fetch(channels.levels).catch(() => null);
  if (!channel?.isSendable()) {
    if (!weeklyWarned) console.warn("Weekly top chatters: the bot can't post in channels.levels, so nothing is posted");
    weeklyWarned = true;
    return;
  }
  const guild = await client.guilds.fetch(config.guildId);
  // right after startup the member cache is still filling; once loaded, discord keeps it complete
  if (!membersLoaded()) await guild.members.fetch();
  // people who left are off the board, so off the medals too. jail and raid hold keep their own role lists, and a held
  // account shouldn't be cheered on or pinged either
  const top = weeklyTop(ended, 20)
    .filter((row) => guild.members.cache.has(row.user_id) && !gulagRecord(row.user_id) && !isRaidMember(row.user_id))
    .slice(0, 3);
  const winner = top[0] ? guild.members.cache.get(top[0].user_id) : undefined;
  // the weekly crown only has a role once guild.json names one (roles.weeklyYapper)
  const crown = optionalIds.weeklyYapperRole;
  if (crown) {
    for (const member of guild.members.cache.filter((m) => m.roles.cache.has(crown)).values()) {
      if (member.id !== winner?.id) {
        await member.roles.remove(crown, "Weekly top chatter changed").catch((error: unknown) => console.error("Weekly crown could not be taken", brief(error)));
      }
    }
    if (winner && !winner.roles.cache.has(crown)) {
      await winner.roles.add(crown, "Weekly top chatter").catch((error: unknown) => console.error("Weekly crown could not be given", brief(error)));
    }
  }
  const medals = ["🥇", "🥈", "🥉"];
  await channel.send({
    components: [
      card(0xf1c40f).addTextDisplayComponents(
        text(
          `## 🏆 Top chatters this week\n` +
            (top.length
              ? top.map((row, i) => `${medals[i]} <@${row.user_id}> · ${row.xp.toLocaleString(locale)} XP`).join("\n") +
                (winner ? `\n\n<@${winner.id}> is this week's ${crown ? `<@&${crown}>` : "top chatter"}! Chat and hang out in voice to take the crown next week.` : "")
              : "Nobody earned XP this week."),
        ),
      ),
    ],
    flags: cardFlags,
    allowedMentions: { users: top.flatMap((row) => pings(row.user_id)) }, // /levelping off: named, not pinged
  });
  setValue("weekly:posted", ended); // only after the post went out, so a failure is retried
}

export const funFeature: Feature = {
  register(client) {
    listen(client, Events.MessageReactionAdd, async (reaction) => queueStars(reaction));
    listen(client, Events.MessageReactionRemove, async (reaction) => queueStars(reaction));
    listen(client, Events.MessageUpdate, async (_old, message) => restar(message));
    listen(client, Events.MessageDelete, async (message) => queueUnstar(client, message.id));
    // staff clearing the stars takes it off the board, same as everyone taking theirs back
    listen(client, Events.MessageReactionRemoveAll, async (message) => queueUnstar(client, message.id));
    listen(client, Events.MessageReactionRemoveEmoji, async (reaction) => {
      if (reaction.emoji.name === "⭐") await queueUnstar(client, reaction.message.id);
    });
    // a banned member's starred posts must not stay up on the board
    listen(client, Events.GuildBanAdd, async (ban) => unstarAuthor(client, ban.user.id));
    listen(client, Events.MessageBulkDelete, async (messages) => {
      for (const id of messages.keys()) {
        await queueUnstar(client, id);
      }
    });
    client.once(Events.ClientReady, () => {
      // the weekly top chatters come from the levels xp, so they need levels on
      if (isOn("levels")) every(10 * 60_000, `weekly top chatters (${theme.serverName})`, () => weekly(client));
    });
  },
};

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { FileBuilder, type ActionRowBuilder, type AttachmentBuilder, type ButtonBuilder, type Client, type ContainerBuilder, type TextDisplayBuilder } from "discord.js";
import { card, cardFlags, text, truncate } from "./cards.ts";
import { closeCut } from "./truncate.ts";
import { all, run } from "./db.ts";
import { channels } from "./guild.ts";

// message-logs holds copies of deleted messages and pictures, so the bot deletes its own posts there after 30 days
run(`CREATE TABLE IF NOT EXISTS log_posts (
  message_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  posted_at INTEGER NOT NULL
)`);
run("CREATE INDEX IF NOT EXISTS log_posts_posted_at ON log_posts (posted_at)");

interface LogPost {
  message_id: string;
  channel_id: string;
  posted_at: number;
}

export function oldLogPosts(before: number, limit: number): LogPost[] {
  return all<LogPost>("SELECT message_id, channel_id, posted_at FROM log_posts WHERE posted_at < ? ORDER BY posted_at LIMIT ?", before, limit);
}

export function forgetLogPost(messageId: string): void {
  run("DELETE FROM log_posts WHERE message_id = ?", messageId);
}

/** posts ready-made log components; pings never go off from a log. */
export async function sendLog(
  client: Client,
  channelId: string,
  components: (ContainerBuilder | TextDisplayBuilder | ActionRowBuilder<ButtonBuilder>)[],
  files: AttachmentBuilder[] = [],
): Promise<void> {
  // a deleted log channel must not turn the action being logged (a jail, a release) into an error
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isSendable()) {
    console.error("Log channel is not available");
    return;
  }
  // no send permission or discord down: same, the action already happened. only the code, the error holds the log text
  const sent = await channel.send({ components, flags: cardFlags, allowedMentions: { parse: [] }, files }).catch((error: { code?: number | string }) => {
    console.error(`Log post failed (discord error ${error.code ?? "unknown"})`);
    return null;
  });
  if (!sent) {
    return;
  }
  if (channelId === channels.messageLogs) {
    run("INSERT OR IGNORE INTO log_posts (message_id, channel_id, posted_at) VALUES (?, ?, ?)", sent.id, channelId, sent.createdTimestamp);
  }
}

export async function modLog(
  client: Client,
  accent: number,
  title: string,
  body: string,
  files: AttachmentBuilder[] = [],
  // staff-logs by default; message-logs and member-logs for the busy everyday logs
  channelId: string = channels.modLog,
): Promise<void> {
  // discord takes 4000 characters per box, a longer log would be lost whole so it gets cut. a cut inside a code block
  // must close it, or the member text after it would render as markdown (links)
  const box = card(accent).addTextDisplayComponents(text(closeCut(truncate(`### ${title}\n${body}`, 3900))));
  // card-style messages hide attachments unless a file block points at them (ticket transcripts, bulk deletes)
  for (const file of files) {
    if (file.name) {
      box.addFileComponents(new FileBuilder().setURL(`attachment://${file.name}`));
    }
  }
  await sendLog(client, channelId, [box], files);
}

export function userLine(id: string, tag?: string | null): string {
  return tag ? `<@${id}> (\`${tag}\`, \`${id}\`)` : `<@${id}> (\`${id}\`)`;
}

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { RESTJSONErrorCodes, type Client } from "discord.js";
import { all, run } from "./db.ts";
import { channels } from "./guild.ts";

const retentionMs = 7 * 24 * 60 * 60 * 1000;

export function pruneWelcomes(now: number): void {
  run("DELETE FROM welcome_messages WHERE created_at < ?", now - retentionMs);
}

export function storeWelcome(userId: string, messageId: string): void {
  run("INSERT INTO welcome_messages (user_id, message_id, created_at) VALUES (?, ?, ?)", userId, messageId, Date.now());
}

/** deletes their welcome cards, returns how many are gone */
export async function deleteWelcome(client: Client, userId: string): Promise<number> {
  const rows = all<{ message_id: string }>("SELECT message_id FROM welcome_messages WHERE user_id = ?", userId);
  if (rows.length === 0) {
    return 0;
  }
  const channel = await client.channels.fetch(channels.welcome).catch(() => null);
  if (!channel?.isTextBased()) {
    return 0;
  }
  let deleted = 0;
  for (const row of rows) {
    // the row is the only way to find the card again, so it stays when the delete fails
    const gone = await channel.messages.delete(row.message_id).then(
      () => true,
      (error: { code?: number }) => error.code === RESTJSONErrorCodes.UnknownMessage,
    );
    if (gone) {
      run("DELETE FROM welcome_messages WHERE message_id = ?", row.message_id);
      deleted += 1;
    }
  }
  return deleted;
}

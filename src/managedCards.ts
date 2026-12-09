// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AttachmentBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  RESTJSONErrorCodes,
  type ActionRowBuilder,
  type ButtonBuilder,
  type Client,
  type ContainerBuilder,
} from "discord.js";
import { cardFlags } from "./cards.ts";
import { config } from "./config.ts";
import { all, one, run } from "./db.ts";
import { brief } from "./events.ts";

interface CardFile {
  name: string;
  data: Buffer;
}

interface RenderedCard {
  components: (ContainerBuilder | ActionRowBuilder<ButtonBuilder>)[];
  files: CardFile[];
}

export interface ManagedCard {
  key: string;
  channelId: string;
  pin?: boolean;
  render(client: Client): Promise<RenderedCard | null>;
}

interface StoredCard {
  channel_id: string;
  message_id: string;
  hash: string;
}

const registry = new Map<string, ManagedCard>();
const queues = new Map<string, Promise<boolean>>();

export function assetFile(name: string): CardFile | null {
  if (!existsSync(join(config.assetsDir, name))) {
    return null;
  }
  return { name, data: readFileSync(join(config.assetsDir, name)) };
}

export function headerGallery(file: CardFile, description: string): MediaGalleryBuilder {
  return new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(`attachment://${file.name}`).setDescription(description),
  );
}

function hashOf(rendered: RenderedCard): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(rendered.components.map((component) => component.toJSON())));
  for (const file of rendered.files) {
    hash.update(file.name);
    hash.update(file.data);
  }
  return hash.digest("hex");
}

// a hidden channel stays in the cache, so missing access only shows up on fetch or delete: the owner deletes that card by hand
const noAccess = (key: string, channelId: string, stale = false): void =>
  console.warn(
    stale
      ? `Card ${key}: the bot can't see channel ${channelId}. Give it View Channel there and it removes the card itself on the next start`
      : `Card ${key}: the bot can't see channel ${channelId} where its old copy is, delete that card by hand`,
  );

async function sync(client: Client, card: ManagedCard): Promise<void> {
  const rendered = await card.render(client);
  if (!rendered) {
    return;
  }
  const hash = hashOf(rendered);
  const stored = one<StoredCard>("SELECT channel_id, message_id, hash FROM cards WHERE key = ?", card.key);
  const channel = await client.channels.fetch(card.channelId);
  if (!channel?.isTextBased() || !channel.isSendable() || channel.isDMBased()) {
    throw new Error(`Channel ${card.channelId} of card ${card.key} is not available`);
  }
  // its channel changed in guild.json: the old card would keep working buttons. only "gone" counts as done,
  // any other error skips this sync so the row still points at the old card and the next one tries again
  if (stored && stored.channel_id !== card.channelId) {
    const old = await client.channels.fetch(stored.channel_id).catch((error: { code?: number }) => {
      if (error.code === RESTJSONErrorCodes.MissingAccess) noAccess(card.key, stored.channel_id);
      if (error.code === RESTJSONErrorCodes.UnknownChannel || error.code === RESTJSONErrorCodes.MissingAccess) return null;
      throw error;
    });
    if (old?.isTextBased()) {
      await old.messages.delete(stored.message_id).catch((error: { code?: number }) => {
        if (error.code === RESTJSONErrorCodes.MissingAccess) noAccess(card.key, stored.channel_id);
        else if (error.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
      });
    }
  }
  const messageId = stored?.channel_id === card.channelId ? stored.message_id : undefined;
  // only Unknown Message means the card was deleted; other errors must not post a duplicate.
  const existing = messageId
    ? await channel.messages.fetch(messageId).catch((error: { code?: number }) => {
        if (error.code === RESTJSONErrorCodes.UnknownMessage) {
          return null;
        }
        throw error;
      })
    : null;
  // unchanged and still there: nothing to do. A card someone deleted is posted again.
  if (existing && stored?.hash === hash && stored.channel_id === card.channelId) {
    return;
  }
  const payload = {
    components: rendered.components,
    files: rendered.files.map((file) => new AttachmentBuilder(file.data, { name: file.name })),
    flags: cardFlags,
    allowedMentions: { parse: [] },
  } as const;
  let messageIdNow: string;
  if (existing) {
    await existing.edit({ ...payload, attachments: [] });
    messageIdNow = existing.id;
  } else {
    const sent = await channel.send(payload);
    if (card.pin) {
      await sent.pin().catch((error: unknown) => console.error(`Could not pin card ${card.key}`, brief(error)));
    }
    messageIdNow = sent.id;
  }
  run(
    "INSERT OR REPLACE INTO cards (key, channel_id, message_id, hash, updated_at) VALUES (?, ?, ?, ?, ?)",
    card.key,
    card.channelId,
    messageIdNow,
    hash,
    Date.now(),
  );
  console.log(`Card ${card.key} ${existing ? "updated" : "posted"} (${messageIdNow})`);
}

export function registerCard(card: ManagedCard): void {
  registry.set(card.key, card);
}

export function refreshCard(client: Client, key: string): Promise<boolean> {
  const card = registry.get(key);
  if (!card) {
    return Promise.resolve(false);
  }
  const previous = queues.get(key) ?? Promise.resolve(true);
  const next = previous
    .catch(() => false)
    .then(() => sync(client, card))
    .then(() => true)
    .catch((error: unknown) => {
      console.error(`Card ${key} sync failed`, brief(error));
      return false;
    });
  queues.set(key, next);
  return next;
}

/** stored cards no feature registered this run: their feature was turned off since they were posted */
export function staleCardKeys(stored: readonly string[], registered: { has(key: string): boolean }): string[] {
  return stored.filter((key) => !registered.has(key));
}

// a card of a turned-off feature would keep buttons that answer nothing, so it goes
async function removeStaleCards(client: Client): Promise<void> {
  const stored = all<{ key: string; channel_id: string; message_id: string }>("SELECT key, channel_id, message_id FROM cards");
  const stale = new Set(staleCardKeys(stored.map((card) => card.key), registry));
  for (const card of stored.filter((row) => stale.has(row.key))) {
    try {
      let hidden = false;
      const channel = await client.channels.fetch(card.channel_id).catch((error: { code?: number }) => {
        hidden = error.code === RESTJSONErrorCodes.MissingAccess;
        if (error.code === RESTJSONErrorCodes.UnknownChannel || hidden) return null;
        throw error;
      });
      if (channel?.isTextBased()) {
        await channel.messages.delete(card.message_id).catch((error: { code?: number }) => {
          hidden = error.code === RESTJSONErrorCodes.MissingAccess;
          if (error.code !== RESTJSONErrorCodes.UnknownMessage && !hidden) throw error;
        });
      }
      // kept: turned on again, sync would post a second card while this one's buttons still work
      if (hidden) {
        noAccess(card.key, card.channel_id, true);
        continue;
      }
      run("DELETE FROM cards WHERE key = ?", card.key);
      console.log(`Card ${card.key} removed, its feature is off`);
    } catch (error) {
      // kept in the table, the next start tries again
      console.error(`Could not remove card ${card.key}`, brief(error));
    }
  }
}

export async function refreshAllCards(client: Client): Promise<void> {
  await removeStaleCards(client);
  for (const key of registry.keys()) {
    await refreshCard(client, key);
  }
}

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  type Client,
} from "discord.js";
import { card, cardFlags, cardText, text, truncate } from "../cards.ts";
import { root } from "../config.ts";
import { getValue, setValue } from "../db.ts";
import { brief, every } from "../events.ts";
import { streams } from "../guild.ts";
import type { Feature } from "../types.ts";

/**
 * stream alerts from guild.json "streams": new youtube videos (the public feed, no key) and twitch channels going live
 * (needs private/twitch.json from the owner's own twitch developer app).
 * AGENT-ASK(streams)
 * Ask: are there creators to announce (the server's own channel, members who stream)? youtube, twitch or both?
 *   Which channel should the alerts go to, and should they ping a role (one members can pick in a role menu)?
 * Then: youtube needs each channel's id, which starts with UC: open the channel page, View page source, search for
 *   "channel/UC" (an @handle is not enough). twitch needs the login names and the owner's own app: dev.twitch.tv/console
 *   (their twitch account needs two-step login), Register Your Application, any name, OAuth Redirect URL
 *   http://localhost, category Chat Bot, then New Secret. The owner saves {"clientId": "...", "clientSecret": "..."} as
 *   private/twitch.json; you never need to see it. Fill in streams in guild.json and restart.
 */

const youtubeEveryMs = 15 * 60_000; // the feed is cached for 15 minutes, asking more often finds nothing new
const twitchEveryMs = 2 * 60_000;
// a video that shows up late in the feed is still news, one from last week isn't
const freshMs = 3 * 86_400_000;
const agent = { "User-Agent": "discord-bot-stream-alerts" };

export interface FeedEntry {
  id: string;
  title: string;
  author: string;
  link: string;
  published: number;
}

const entity: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (value: string): string =>
  value.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/giu, (whole, hex?: string, dec?: string, name?: string) => {
    if (hex || dec) {
      const code = Number.parseInt(hex ?? dec ?? "", hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return entity[name?.toLowerCase() ?? ""] ?? whole;
  });

/** the entries of a youtube atom feed. only what an alert needs, anything odd is skipped */
export function parseFeed(xml: string): FeedEntry[] {
  const out: FeedEntry[] = [];
  for (const [, body = ""] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gu)) {
    const id = /<yt:videoId>([\w-]{6,20})<\/yt:videoId>/u.exec(body)?.[1];
    const link = /<link rel="alternate" href="(https:\/\/www\.youtube\.com\/[^"]+)"/u.exec(body)?.[1];
    const published = Date.parse(/<published>([^<]+)<\/published>/u.exec(body)?.[1] ?? "");
    if (!id || !link || Number.isNaN(published)) continue;
    out.push({
      id,
      title: decode(/<title>([^<]*)<\/title>/u.exec(body)?.[1] ?? ""),
      author: decode(/<author>\s*<name>([^<]*)<\/name>/u.exec(body)?.[1] ?? ""),
      link: decode(link),
      published,
    });
  }
  return out;
}

/** which entries to post, oldest first, and the ids to remember. the first look at a channel posts nothing */
export function newVideos(seen: string[] | undefined, entries: FeedEntry[], now: number): { post: FeedEntry[]; remember: string[] } {
  const remember = [...new Set([...entries.map((entry) => entry.id), ...(seen ?? [])])].slice(0, 50);
  if (!seen) return { post: [], remember };
  const known = new Set(seen);
  const post = entries.filter((entry) => !known.has(entry.id) && now - entry.published < freshMs).sort((a, b) => a.published - b.published);
  return { post, remember };
}

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, { headers: { ...agent, ...headers }, signal: AbortSignal.timeout(15_000) });
}

const failing = new Set<string>();
/** one log line when a source starts failing and one when it works again, not one every check */
function trouble(source: string, problem: string | null): void {
  if (problem && !failing.has(source)) console.warn(`Stream alerts: ${source} failed (${problem}), trying again later`);
  if (!problem && failing.delete(source)) console.log(`Stream alerts: ${source} works again`);
  if (problem) failing.add(source);
}

async function post(client: Client, line: string, title: string, url: string, image: string): Promise<void> {
  const channel = await client.channels.fetch(streams.channel);
  if (!channel?.isSendable()) throw new Error(`streams.channel ${streams.channel} is not a channel the bot can post in`);
  const ping = streams.pingRole ? `<@&${streams.pingRole}> ` : "";
  const body = card()
    .addTextDisplayComponents(text(`${ping}${line}\n**${truncate(cardText(title), 200)}**`))
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(image)));
  await channel.send({
    components: [body, new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel("Watch"))],
    flags: cardFlags,
    // titles are someone else's text: only the alert role is pinged
    allowedMentions: { roles: streams.pingRole ? [streams.pingRole] : [] },
  });
}

async function feedIds(url: string): Promise<FeedEntry[] | null> {
  const response = await get(url);
  return response.ok ? parseFeed(await response.text()) : null;
}

async function checkYoutube(client: Client): Promise<void> {
  for (const channelId of streams.youtube) {
    // the uploads playlist feed (UU...) is faster than the channel feed, and UULV... lists only live streams
    const playlist = channelId.slice(2);
    try {
      const uploads = await feedIds(`https://www.youtube.com/feeds/videos.xml?playlist_id=UU${playlist}`);
      // a 404 has happened for days at a time on youtube's side, so it means "later", never "channel gone"
      if (!uploads) {
        trouble(`youtube ${channelId}`, "no feed");
        continue;
      }
      const key = `stream-yt:${channelId}`;
      const stored = getValue(key);
      // an empty first answer would make the next check post the last 3 days
      if (!stored && uploads.length === 0) {
        trouble(`youtube ${channelId}`, null);
        continue;
      }
      const { post: fresh, remember } = newVideos(stored ? (JSON.parse(stored) as string[]) : undefined, uploads, Date.now());
      const lives = fresh.length > 0 ? new Set((await feedIds(`https://www.youtube.com/feeds/videos.xml?playlist_id=UULV${playlist}`).catch(() => null))?.map((entry) => entry.id)) : new Set<string>();
      for (const video of fresh) {
        const what = lives.has(video.id) ? "is live on YouTube" : video.link.includes("/shorts/") ? "posted a Short" : "posted a new video";
        await post(client, `## ${cardText(video.author || "A channel")} ${what}`, video.title, video.link, `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`);
        // saved per post: when a later one fails, this one isn't posted twice
        const seen = JSON.parse(getValue(key) ?? "[]") as string[];
        setValue(key, JSON.stringify([video.id, ...seen].slice(0, 50)));
      }
      setValue(key, JSON.stringify(remember));
      // only now: a feed that answers while every post fails isn't working
      trouble(`youtube ${channelId}`, null);
    } catch (error) {
      trouble(`youtube ${channelId}`, brief(error).split("\n")[0] ?? "error");
    }
  }
}

interface TwitchKeys {
  clientId: string;
  clientSecret: string;
}

/** the owner's twitch app from private/twitch.json. never logged */
function twitchKeys(): TwitchKeys | null {
  const file = resolve(root, "private", "twitch.json");
  if (!existsSync(file)) return null;
  try {
    const keys = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, "")) as Partial<TwitchKeys>;
    return typeof keys.clientId === "string" && typeof keys.clientSecret === "string" ? { clientId: keys.clientId, clientSecret: keys.clientSecret } : null;
  } catch {
    return null;
  }
}

export interface TwitchStream {
  id: string;
  user_login: string;
  user_name: string;
  title: string;
  game_name: string;
  thumbnail_url: string;
}

/** the streams to announce: live now and not announced yet (one stream id is one alert, a restart doesn't repeat it) */
export function newStreams(live: TwitchStream[], announced: (login: string) => string | undefined): TwitchStream[] {
  return live.filter((stream) => stream.id && announced(stream.user_login.toLowerCase()) !== stream.id);
}

let token = "";
async function checkTwitch(client: Client, keys: TwitchKeys): Promise<void> {
  try {
    if (!token) {
      const response = await fetch("https://id.twitch.tv/oauth2/token", {
        method: "POST",
        headers: agent,
        body: new URLSearchParams({ client_id: keys.clientId, client_secret: keys.clientSecret, grant_type: "client_credentials" }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        trouble("twitch", response.status === 400 || response.status === 403 ? "private/twitch.json has a wrong clientId or clientSecret" : `sign-in ${response.status}`);
        return;
      }
      token = ((await response.json()) as { access_token?: string }).access_token ?? "";
    }
    const query = streams.twitch.map((login) => `user_login=${encodeURIComponent(login)}`).join("&");
    const response = await get(`https://api.twitch.tv/helix/streams?first=100&${query}`, { Authorization: `Bearer ${token}`, "Client-Id": keys.clientId });
    // app tokens can't be refreshed: a 401 means get a new one next time
    if (response.status === 401) token = "";
    if (!response.ok) {
      trouble("twitch", `status ${response.status}`);
      return;
    }
    const live = ((await response.json()) as { data?: TwitchStream[] }).data ?? [];
    for (const stream of newStreams(live, (login) => getValue(`stream-tw:${login}`))) {
      const game = stream.game_name ? ` (${cardText(stream.game_name)})` : "";
      await post(client, `## ${cardText(stream.user_name)} is live on Twitch${game}`, stream.title, `https://www.twitch.tv/${stream.user_login}`, stream.thumbnail_url.replace("{width}x{height}", "640x360"));
      setValue(`stream-tw:${stream.user_login.toLowerCase()}`, stream.id);
    }
    trouble("twitch", null);
  } catch (error) {
    trouble("twitch", brief(error).split("\n")[0] ?? "error");
  }
}

export const streamsFeature: Feature = {
  register(client) {
    if (streams.youtube.length > 0) every(youtubeEveryMs, "youtube alerts", () => checkYoutube(client));
    if (streams.twitch.length === 0) return;
    const keys = twitchKeys();
    if (!keys) {
      console.warn("Stream alerts: twitch names are in guild.json but private/twitch.json is missing or broken, so twitch is skipped (AGENTS.md, AGENT-ASK streams)");
      return;
    }
    every(twitchEveryMs, "twitch alerts", () => checkTwitch(client, keys));
  },
};

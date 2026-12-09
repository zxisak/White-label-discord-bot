// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { exampleGuild } from "./fakeGuild.ts";

// the shape youtube's feed has (checked 8 Dec 2026), with a short and an escaped title
const feed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
 <yt:channelId>AAAAAAAAAAAAAAAAAAAAAA</yt:channelId>
 <title>Uploads</title>
 <entry>
  <id>yt:video:abcDEF12345</id>
  <yt:videoId>abcDEF12345</yt:videoId>
  <yt:channelId>UCAAAAAAAAAAAAAAAAAAAAAA</yt:channelId>
  <title>Tom &amp; Jerry &#39;live&#39; &lt;3</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=abcDEF12345"/>
  <author><name>Some Channel</name><uri>https://www.youtube.com/channel/UCAAAAAAAAAAAAAAAAAAAAAA</uri></author>
  <published>2026-12-07T19:09:01+00:00</published>
  <updated>2026-12-07T19:10:00+00:00</updated>
 </entry>
 <entry>
  <id>yt:video:short000001</id>
  <yt:videoId>short000001</yt:videoId>
  <title>A short</title>
  <link rel="alternate" href="https://www.youtube.com/shorts/short000001"/>
  <author><name>Some Channel</name></author>
  <published>2026-12-06T10:00:00+00:00</published>
 </entry>
 <entry><title>broken, no id</title></entry>
</feed>`;

test("youtube feed entries are read, titles decoded, broken entries skipped", async () => {
  const { parseFeed } = await import("../features/streams.ts");
  const entries = parseFeed(feed);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    id: "abcDEF12345",
    title: "Tom & Jerry 'live' <3",
    author: "Some Channel",
    link: "https://www.youtube.com/watch?v=abcDEF12345",
    published: Date.parse("2026-12-07T19:09:01+00:00"),
  });
  assert.ok(entries[1]?.link.includes("/shorts/"));
});

test("the first look posts nothing, later only new and recent videos, oldest first", async () => {
  const { parseFeed, newVideos } = await import("../features/streams.ts");
  const entries = parseFeed(feed);
  const now = Date.parse("2026-12-08T00:00:00Z");
  const first = newVideos(undefined, entries, now);
  assert.deepEqual(first.post, []);
  assert.deepEqual(first.remember, ["abcDEF12345", "short000001"]);
  assert.deepEqual(newVideos(first.remember, entries, now).post, []);
  assert.deepEqual(newVideos([], entries, now).post.map((entry) => entry.id), ["short000001", "abcDEF12345"]);
  // a week later the same "new" video is old news
  assert.deepEqual(newVideos([], entries, now + 7 * 86_400_000).post, []);
});

test("a twitch stream is announced once, a new stream of the same channel again", async () => {
  const { newStreams } = await import("../features/streams.ts");
  const stream = (id: string, login: string) => ({ id, user_login: login, user_name: login, title: "t", game_name: "", thumbnail_url: "" });
  const announced = new Map([["someone", "111"]]);
  const live = [stream("111", "Someone"), stream("222", "other"), stream("333", "someone2")];
  assert.deepEqual(newStreams(live, (login) => announced.get(login)).map((entry) => entry.id), ["222", "333"]);
  assert.deepEqual(newStreams([stream("112", "someone")], (login) => announced.get(login)).map((entry) => entry.id), ["112"]);
});

test("stream settings: bad youtube ids, twitch names, @everyone as ping role and a missing channel stop the start", () => {
  const guild = exampleGuild();
  guild.streams = { channel: "", pingRole: guild.guildId, youtube: ["@somehandle"], twitch: ["no spaces allowed"] };
  const dir = mkdtempSync(join(tmpdir(), "bot-streams-"));
  writeFileSync(join(dir, "guild.json"), JSON.stringify(guild));
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("../guild.ts", import.meta.url).href)})`], {
    env: { ...process.env, BOT_GUILD_FILE: join(dir, "guild.json") },
    encoding: "utf8",
  });
  for (const key of ["streams.youtube", "streams.twitch", "streams.pingRole"]) assert.ok(run.stderr.includes(key), `${key} not named in: ${run.stderr}`);
  guild.streams = { channel: "", youtube: ["UCAAAAAAAAAAAAAAAAAAAAAA"], twitch: [] };
  writeFileSync(join(dir, "guild.json"), JSON.stringify(guild));
  const missing = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("../guild.ts", import.meta.url).href)})`], {
    env: { ...process.env, BOT_GUILD_FILE: join(dir, "guild.json") },
    encoding: "utf8",
  });
  assert.match(missing.stderr, /streams\.channel \(a channel id/u);
});

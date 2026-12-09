// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("an app post the poster deleted first gets one card that says so, a second event none", async () => {
  const guildFile = exampleGuild();
  guildFile.moderation = { ...(guildFile.moderation as object), doxxMode: "enforce" };
  useGuild(guildFile);
  const { removeProxiedPii } = await import("../features/doxx.ts");
  const { channels } = await import("../guild.ts");
  const logs: string[] = [];
  const client = {
    channels: {
      fetch: async () => ({
        isSendable: () => true,
        isThread: () => false,
        send: async (payload: { components: { toJSON(): { components: { content: string }[] } }[] }) => (logs.push(payload.components[0]!.toJSON().components[0]!.content), { id: "1", createdTimestamp: 0 }),
      }),
    },
  };
  const gone = Object.assign(new Error("Unknown Message"), { code: 10008 });
  const message = {
    id: "900000000000000077",
    channelId: channels.general,
    channel: { isThread: () => false },
    author: { username: "[app](https://evil.example)" },
    delete: async () => Promise.reject(gone),
  };
  await removeProxiedPii(client as never, message as never, "his ip 93.184.216.34", "523456789012345678");
  await removeProxiedPii(client as never, message as never, "his ip 93.184.216.34", "523456789012345678");
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /Already deleted\./u);
  // the app's name can't carry a link
  assert.doesNotMatch(logs[0]!, /(?<!\\)\[app\]/u);
});

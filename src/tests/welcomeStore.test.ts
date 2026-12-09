// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import type { Client } from "discord.js";

test("a welcome card that failed to delete keeps its row, a gone one loses it", async () => {
  const { all } = await import("../db.ts");
  await import("../features/index.ts");
  const { deleteWelcome, storeWelcome } = await import("../welcomeStore.ts");
  const user = "111111111111111111";
  storeWelcome(user, "1"); // deleted
  storeWelcome(user, "2"); // already gone (10008)
  storeWelcome(user, "3"); // no permission
  const channel = {
    isTextBased: () => true,
    messages: {
      delete: async (id: string) => {
        if (id === "2") throw Object.assign(new Error("gone"), { code: 10008 });
        if (id === "3") throw Object.assign(new Error("no"), { code: 50013 });
      },
    },
  };
  const client = { channels: { fetch: async () => channel } } as unknown as Client;
  assert.equal(await deleteWelcome(client, user), 2);
  assert.deepEqual(all<{ message_id: string }>("SELECT message_id FROM welcome_messages WHERE user_id = ?", user).map((row) => row.message_id), ["3"]);
});

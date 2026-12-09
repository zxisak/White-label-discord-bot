// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

test("with newsOnlyDm left out, the news-only button gives nobody the Member role", async () => {
  const guild = exampleGuild();
  delete guild.newsOnlyDm;
  useGuild(guild);
  const { joinFeature } = await import("../features/join.ts");
  const { UserError } = await import("../types.ts");
  const handler = joinFeature.components?.find((entry) => entry.prefix === "news-full");
  assert.ok(handler);
  const added: string[] = [];
  const member = { id: "600000000000000003", roles: { cache: new Map(), add: async (id: string) => void added.push(id) } };
  const press = {
    isButton: () => true,
    user: { id: member.id },
    message: { createdTimestamp: Date.now() },
    client: { guilds: { fetch: async () => ({ members: { fetch: async () => member } }) } },
    update: async () => undefined,
  } as never;
  await assert.rejects(handler.execute(press, []), UserError);
  assert.deepEqual(added, []);
});

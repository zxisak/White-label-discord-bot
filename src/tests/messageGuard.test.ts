// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import type { Embed } from "discord.js";

test("an app's rich embed is read, a link preview isn't", async () => {
  const { embedText } = await import("../features/messageGuard.ts");
  const embed = (type: string, parts: Record<string, unknown>) => ({ data: { type }, fields: [], ...parts }) as unknown as Embed;
  const rich = embed("rich", { title: "t", description: "his ip 93.184.216.34", fields: [{ name: "n", value: "v" }] });
  const preview = embed("link", { description: "a site's own text" });
  assert.deepEqual(embedText([rich, preview]), ["t", "his ip 93.184.216.34", "n", "v"]);
});

test("an app's buttons, select options and text displays are all read", async () => {
  const { appLabels } = await import("../features/messageGuard.ts");
  const row = { type: 1, components: [{ type: 2, label: "Call +49 1512 3456789", custom_id: "a" }, { type: 3, placeholder: "p", options: [{ label: "o", value: "v", description: "d" }] }] };
  assert.deepEqual(appLabels([row, { type: 10, content: "t" }]), ["Call +49 1512 3456789", "p", "o", "d", "t"]);
});

test("an app's post in the honeypot channel is still checked, and an edit with the same hits isn't noted twice", async () => {
  const { removeProxiedPii } = await import("../features/doxx.ts");
  const { channels } = await import("../guild.ts");
  let logs = 0;
  const client = { channels: { fetch: async () => (logs++, null) } };
  const message = { id: "900000000000000001", channelId: channels.honeypot, channel: { isThread: () => false }, author: { username: "app" }, delete: async () => undefined };
  await removeProxiedPii(client as never, message as never, "his ip 93.184.216.34", "523456789012345678");
  await removeProxiedPii(client as never, message as never, "his ip 93.184.216.34 (edited)", "523456789012345678");
  assert.equal(logs, 1);
});

test("an app reply is the installer's, with whoever pressed it, never a server app's or the bot's own", async () => {
  const { appUsers } = await import("../features/messageGuard.ts");
  const { ApplicationIntegrationType } = await import("discord.js");
  const reply = (owners: Record<number, string>, presser: string, bot = true, app = "app") =>
    ({ author: { bot }, applicationId: app, interactionMetadata: { user: { id: presser }, authorizingIntegrationOwners: owners } }) as never;
  const user = { [ApplicationIntegrationType.UserInstall]: "installer" };
  assert.deepEqual(appUsers(reply(user, "installer"), "self"), { runBy: "installer", presser: "installer" });
  // a member pressing a staff member's app: both are known, so both must be staff for a note only
  assert.deepEqual(appUsers(reply(user, "member"), "self"), { runBy: "installer", presser: "member" });
  assert.deepEqual(appUsers(reply({ ...user, [ApplicationIntegrationType.GuildInstall]: "guild" }, "member"), "self"), {});
  assert.deepEqual(appUsers(reply(user, "member", true, "self"), "self"), {});
  assert.deepEqual(appUsers(reply(user, "member", false), "self"), {});
  assert.deepEqual(appUsers({ author: { bot: true }, applicationId: "app", interactionMetadata: null } as never, "self"), {});
});

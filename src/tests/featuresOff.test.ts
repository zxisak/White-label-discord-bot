// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("every optional feature name in guild.ts is a real feature, and off leaves it out", async () => {
  const guild = exampleGuild();
  guild.off = ["polls", "promo"];
  guild.channels.polls = "";
  guild.roles.polls = "";
  useGuild(guild);
  const { allFeatures, features } = await import("../features/index.ts");
  const { optionalFeatures } = await import("../guild.ts");
  for (const name of optionalFeatures) assert.ok(name in allFeatures, `${name} is not in features/index.ts`);
  assert.ok(!features.includes(allFeatures.polls) && !features.includes(allFeatures.promo) && features.includes(allFeatures.levels));
  const { commandsCardTexts } = await import("../features/commandsCard.ts");
  const card = commandsCardTexts().join("\n");
  assert.ok(!card.includes("/poll") && !card.includes("/promo") && !card.includes("<#>"), card);
});

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import type { Guild } from "discord.js";
import { config } from "./config.ts";
import { brief } from "./events.ts";

/** leaves any server that isn't the one in guild.json: every id and setting the bot has belongs to that one */
export async function leaveIfStray(guild: Guild): Promise<void> {
  if (guild.id === config.guildId) {
    return;
  }
  try {
    await guild.leave();
    // an unavailable server (discord outage) has no name
    console.warn(`Left server ${guild.name ?? "unknown"} (${guild.id}): it isn't the server in guild.json`);
  } catch (error) {
    console.error(`Could not leave server ${guild.name ?? "unknown"} (${guild.id})`, brief(error));
  }
}

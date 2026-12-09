// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { guildId } from "./guild.ts";
import { readToken } from "./login.ts";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// the token never goes in a file that gets shared: private/ is left out of every zip and of git
export const config = {
  token: readToken(root),
  guildId,
  stateDir: process.env.BOT_STATE_DIR || resolve(root, "state"),
  assetsDir: resolve(root, "assets"),
} as const;

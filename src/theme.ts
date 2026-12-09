// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { brand } from "./guild.ts";

/** the community's name, the bot's name and the card color. all three come from "brand" in guild.json */
export const theme = {
  serverName: brand.serverName,
  botName: brand.botName,
  color: brand.color,
} as const;

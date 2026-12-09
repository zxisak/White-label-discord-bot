// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type GuildMember } from "discord.js";
import { card, cardFlags, text } from "./cards.ts";
import { one, run } from "./db.ts";
import { accounts } from "./guild.ts";
import { theme } from "./theme.ts";

// discord member <-> their account on accounts.platform. filled by the account linking flow in features/links.ts, once the owner has it built
run(`CREATE TABLE IF NOT EXISTS account_links (
  discord_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE,
  account_name TEXT NOT NULL,
  linked_at INTEGER NOT NULL
)`);

export const linkButtonId = "account-link";

/** the account a member linked, if any */
export function linkedAccount(discordId: string): { account_id: string; account_name: string } | undefined {
  return one("SELECT account_id, account_name FROM account_links WHERE discord_id = ?", discordId);
}

/** the "Link my ... account" button, answered in features/links.ts */
export function linkButtonRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(linkButtonId).setStyle(ButtonStyle.Primary).setLabel(`Link my ${accounts.platform} account`),
  );
}

/** with linking off everyone counts as linked, so nothing nags people about a step that doesn't exist yet */
export function isVerified(member: GuildMember): boolean {
  return !accounts.linking || linkedAccount(member.id) !== undefined;
}

// a private DM with the button; closed DMs are fine (the public steps still work)
export async function sendLinkDm(member: GuildMember, title: string, intro: string): Promise<void> {
  if (!accounts.linking) {
    return;
  }
  await member
    .send({
      components: [
        card(theme.color).addTextDisplayComponents(text(`## ${title}\n${intro}\n\nPress **Link my ${accounts.platform} account** to start.`)),
        linkButtonRow(),
      ],
      flags: cardFlags,
    })
    .catch(() => undefined);
}

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { MessageFlags, SlashCommandBuilder } from "discord.js";
import { card, cardFlags, store, text, theme, type Feature } from "../src/kit.ts";

/**
 * a small add-on to copy from: /coinflip, and how often you won. the _ at the start keeps it off,
 * a copy named coinflip.ts would load on the next start. ADDONS.md has the rules
 */
const saved = store("coinflip");

export const addon: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder().setName("coinflip").setDescription("Flip a coin").toJSON(),
      async execute(interaction) {
        const heads = Math.random() < 0.5;
        // the member's id goes last in the key, so /forget clears it
        const key = `heads:${interaction.user.id}`;
        const count = (saved.get<number>(key) ?? 0) + (heads ? 1 : 0);
        saved.set(key, count);
        await interaction.reply({
          components: [card(theme.color).addTextDisplayComponents(text(`**${heads ? "Heads" : "Tails"}!** You've flipped heads ${count} time${count === 1 ? "" : "s"}.`))],
          flags: cardFlags | MessageFlags.Ephemeral,
        });
      },
    },
  ],
};

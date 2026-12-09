// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { MessageFlags, SlashCommandBuilder } from "discord.js";
import { theme } from "../theme.ts";
import type { Feature } from "../types.ts";

export const pingFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("ping")
        .setDescription(`Check that ${theme.botName} is online`)
        .toJSON(),
      async execute(interaction) {
        await interaction.reply({
          content: `Pong! ${theme.botName} is online (${interaction.client.ws.ping} ms).`,
          flags: MessageFlags.Ephemeral,
        });
      },
    },
  ],
};

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { Events } from "discord.js";
import { accents, card, cardFlags, text } from "../cards.ts";
import { config } from "../config.ts";
import { getValue, setValue } from "../db.ts";
import { listen } from "../events.ts";
import { modLog, userLine } from "../modLog.ts";
import { channels } from "../guild.ts";
import { theme } from "../theme.ts";
import type { Feature } from "../types.ts";

// thanks a member in chat when they start boosting
export const boostFeature: Feature = {
  register(client) {
    listen(client, Events.GuildMemberUpdate, async (before, after) => {
      if (after.guild.id !== config.guildId || after.user.bot || before.partial) {
        return;
      }
      const key = `boost:${after.id}`;
      // boost ended: Discord takes the Booster role away itself; staff get a note.
      if (before.premiumSince && !after.premiumSince) {
        setValue(key, "");
        await modLog(client, accents.grey, "Boost ended", `Member: ${userLine(after.id, after.user.tag)}\nDiscord removed their Booster role.`);
        return;
      }
      if (before.premiumSince || !after.premiumSince) {
        return;
      }
      // one thank-you per boost start, even if Discord sends the update twice.
      const since = String(after.premiumSinceTimestamp);
      if (getValue(key) === since) {
        return;
      }
      setValue(key, since);
      await modLog(client, accents.green, "New boost", `Member: ${userLine(after.id, after.user.tag)}`);
      const channel = await client.channels.fetch(channels.general);
      if (channel?.isSendable()) {
        await channel.send({
          components: [
            card(theme.color).addTextDisplayComponents(
              text(`## Thanks for boosting!\n<@${after.id}> just boosted **${theme.serverName}**. Thank you for supporting the server!`),
            ),
          ],
          flags: cardFlags,
          allowedMentions: { users: [after.id] },
        });
      }
      // AGENT-ASK(booster-perks)
      // Ask: do server boosters get anything (a role, a badge, something in the game)? How do they claim it?
      //   Extra xp for boosting? that's xpBoosters.boosting in guild.json (1 = none).
      // Then: say it in the thank-you card above. Only promise what really happens. Nothing? leave the card as is.
      //   Discord posts its own boost message too: offer to turn that off (Server Settings, system messages) if this card is enough.
    });
  },
};

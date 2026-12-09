// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { createInterface } from "node:readline";
import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  PermissionFlagsBits,
  Routes,
  type Guild,
  type Interaction,
} from "discord.js";
import { config } from "./config.ts";
import { closeDb } from "./db.ts";
import { stopBackups } from "./features/backup.ts";
import { brief, sleep } from "./events.ts";
import { loginRetryable, loginWait, type GatewayInfo } from "./login.ts";
import { featureName, features } from "./features/index.ts";
import { isOn } from "./guild.ts";
import { leaveIfStray } from "./homeOnly.ts";
import { layoutProblems } from "./layoutCheck.ts";
import { belowStaff, staffPowers } from "./permissions.ts";
import { theme } from "./theme.ts";
import { UserError } from "./types.ts";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.Reaction, Partials.User],
  // safety net: a send that forgets its own allowedMentions pings nobody
  allowedMentions: { parse: [] },
  // warn every 500 failed requests: Discord blocks the bot's IP for a while after 10,000 in 10 minutes.
  rest: { invalidRequestWarningInterval: 500 },
});
client.setMaxListeners(40);
client.rest.on("invalidRequestWarning", (info) => console.warn(`Discord: ${info.count} failed requests in the last 10 minutes`));
// discord.js also reports the short waits it plans for itself, a raid clean-up would print hundreds of those
client.rest.on("rateLimited", (info) => {
  if (info.global || info.timeToReset > 5_000) console.warn(`Discord rate limit on ${info.route}, waiting ${info.timeToReset} ms`);
});

const chatCommands = new Map(
  features.flatMap((feature) => feature.chatCommands ?? []).map((command) => [command.data.name, command]),
);
const userCommands = new Map(
  features.flatMap((feature) => feature.userCommands ?? []).map((command) => [command.data.name, command]),
);
const components = new Map(
  features.flatMap((feature) => feature.components ?? []).map((handler) => [handler.prefix, handler]),
);

async function registerCommands(applicationId: string): Promise<void> {
  // one bulk update for every guild command, so removed ones go away too
  const body = [...[...chatCommands.values()].map((command) => command.data), ...[...userCommands.values()].map((command) => command.data)];
  await client.rest.put(Routes.applicationGuildCommands(applicationId, config.guildId), { body });
  console.log(`Registered ${body.length} guild command(s)`);
}

async function dispatch(interaction: Interaction): Promise<void> {
  // a copy still waiting for its server (a test copy on the live token) must not answer the live one's members.
  // dms stay, appeal buttons are pressed there
  if (!started || (interaction.guildId !== null && interaction.guildId !== config.guildId)) return;
  if (interaction.isAutocomplete()) {
    await chatCommands.get(interaction.commandName)?.autocomplete?.(interaction);
    return;
  }
  if (interaction.isChatInputCommand()) {
    await chatCommands.get(interaction.commandName)?.execute(interaction);
    return;
  }
  if (interaction.isUserContextMenuCommand()) {
    await userCommands.get(interaction.commandName)?.execute(interaction);
    return;
  }
  if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) {
    const [prefix = "", ...args] = interaction.customId.split(":");
    const handler = components.get(prefix);
    if (handler) {
      await handler.execute(interaction, args);
    } else {
      // a button of a feature turned off in guild.json or from an old version: say so instead of discord's "interaction failed"
      await interaction.reply({ content: "This button doesn't work any more: its feature is turned off or the bot was updated.", flags: MessageFlags.Ephemeral });
    }
  }
}

function describe(interaction: Interaction): string {
  if (interaction.isCommand()) {
    return `/${interaction.commandName}`;
  }
  return "customId" in interaction ? interaction.customId : interaction.type.toString();
}

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    await dispatch(interaction);
  } catch (error) {
    if (!(error instanceof UserError)) {
      console.error(`Interaction ${describe(interaction)} failed`, brief(error));
    }
    if (!interaction.isRepliable()) {
      return;
    }
    const reply = {
      content: error instanceof UserError ? error.message : `Something went wrong. Try again in a minute. Still broken? ${isOn("tickets") ? "Open a ticket." : "Ask a staff member."}`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    } as const;
    try {
      if (interaction.isCommand() && interaction.deferred && !interaction.replied) {
        // a public defer would keep "thinking..." forever, so the error takes its place
        await interaction.editReply({ content: reply.content, allowedMentions: reply.allowedMentions });
      } else if (interaction.replied || interaction.deferred) {
        await interaction.followUp(reply);
      } else {
        await interaction.reply(reply);
      }
    } catch (replyError) {
      console.error("Could not send the error reply", brief(replyError));
    }
  }
});

let started = false;
function start(guild: Guild, applicationId: string): void {
  if (started) return;
  started = true;
  const me = guild.members.me;
  // during a discord outage the server shows up unavailable, with no channels to check
  const problems = !guild.available
    ? []
    : layoutProblems(
        (id) => guild.channels.cache.get(id)?.type,
        (id) => guild.roles.cache.has(id),
        (id) => {
          const channel = guild.channels.cache.get(id);
          return channel && "availableTags" in channel ? channel.availableTags.map((tag) => tag.name) : [];
        },
        (id) => {
          const role = guild.roles.cache.get(id);
          return {
            aboveStaff: role !== undefined && !belowStaff(guild, role),
            powers: role !== undefined && (role.permissions.bitfield & staffPowers) !== 0n,
            // by position: editable is also false when the bot only lacks Manage Roles, warned about once below
            aboveBot: role !== undefined && !!me && (role.managed || role.comparePositionTo(me.roles.highest) >= 0),
          };
        },
      );
  if (me && !me.permissions.has(PermissionFlagsBits.ManageRoles)) console.warn("The bot has no Manage Roles permission: it can't give or take any role");
  if (!guild.available) console.warn("The server is unavailable (a Discord outage?), so guild.json wasn't checked against it this start");
  if (problems.length > 0) console.warn(`guild.json ids that don't match the server (fix them and restart):\n- ${problems.join("\n- ")}`);
  // only once the home server is found: a wrong guildId must not make the bot leave the real one
  for (const other of client.guilds.cache.values()) {
    void leaveIfStray(other);
  }
  client.on(Events.GuildCreate, (joined) => void leaveIfStray(joined));
  registerCommands(applicationId).catch((error: unknown) => console.error("Command registration failed", brief(error)));
  // features start only once the server is there, their timers and cards need it
  for (const feature of features) {
    // one feature that throws must not leave the ones after it unstarted
    try {
      feature.register?.(client);
    } catch (error) {
      console.error(`${featureName.get(feature) ?? "A feature"} failed to start`, brief(error));
    }
  }
  // their start-up work hangs on ready, which already went by. each one runs on its own: emit() would stop at the
  // first that throws, and the ones after it (the help card last) would never start
  const waiting = client.rawListeners(Events.ClientReady) as ((ready: Client<true>) => unknown)[];
  client.removeAllListeners(Events.ClientReady);
  for (const listener of waiting) {
    try {
      Promise.resolve(listener.call(client, client as Client<true>)).catch((error: unknown) => console.error("A start-up step failed", brief(error)));
    } catch (error) {
      console.error("A start-up step failed", brief(error));
    }
  }
}

client.once(Events.ClientReady, (ready) => {
  console.log(`${theme.botName} logged in as ${ready.user.tag}`);
  const guild = ready.guilds.cache.get(config.guildId);
  if (guild) {
    start(guild, ready.application.id);
    return;
  }
  // no exit: hosts restart a stopped bot, and every start is a login (discord resets the token after about 1000 a day)
  console.error(`[${theme.botName}] The bot isn't in the server from guildId in guild.json. Invite it (SETUP.md), or fix the id and restart. Waiting for the invite.`);
  client.on(Events.GuildCreate, (joined) => {
    if (joined.id === config.guildId) {
      console.log(`${theme.botName} was added to the server, starting`);
      start(joined, ready.application.id);
    }
  });
});

client.on(Events.Error, (error) => console.error("Client error", brief(error)));
// a token reset or an intent turned off in the portal: discord.js stops reconnecting and only says so here,
// the process would sit there offline. stopping lets the host restart it and show the error
client.on(Events.ShardDisconnect, (event) => {
  console.error(`Discord closed the connection for good (code ${event.code}): check the token and the intents in the Developer Portal`);
  // the same pause as a failed login: a host restarting at once would use up the day's logins
  void sleep(90_000).then(() => shutdown("disconnected", 1));
});
process.on("unhandledRejection", (error) => console.error("Unhandled rejection", brief(error)));
// node's own crash print can hold request details; this one is short and still closes the database
process.on("uncaughtException", (error) => {
  console.error("Crashed", brief(error));
  void shutdown("crash", 1);
});

let stopping: Promise<void> | undefined;
function shutdown(reason: string, code = 0): Promise<void> {
  stopping ??= (async () => {
    console.log(`Shutting down (${reason})`);
    consoleInput.close();
    process.stdin.pause();
    try {
      // a copy cut off by the exit would leave a half file with the raw message text
      await stopBackups()?.catch(() => undefined);
      await client.destroy();
    } finally {
      closeDb();
      process.exit(code);
    }
  })();
  return stopping;
}

const consoleInput = createInterface({ input: process.stdin, terminal: false });
consoleInput.on("line", (line) => {
  const command = line.trim().toLowerCase();
  if (command === "stop" || command === "shutdown") void shutdown("console");
});
// on, not once: a second signal while a backup finishes must not kill it halfway
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// a host that starts before its network is up shouldn't need a hand restart. the wait happens on a plain api call:
// a failed client.login tears parts of the client down for good, so that one runs once
client.rest.setToken(config.token);
let gateway: GatewayInfo | undefined;
for (let attempt = 1; attempt < 5; attempt += 1) {
  const error = await client.rest.get(Routes.gatewayBot()).then((info) => ((gateway = info as GatewayInfo), null), (failure: unknown) => failure);
  if (!error || !loginRetryable(error)) break;
  const wait = 5_000 * 3 ** (attempt - 1);
  console.error(`[${theme.botName}] Can't reach Discord yet, trying again in ${wait / 1000} s`);
  await sleep(wait);
}
const saveLogins = loginWait(gateway);
if (saveLogins > 0) {
  console.error(`[${theme.botName}] Only a few Discord logins left today (a restart loop?). Waiting ${Math.ceil(saveLogins / 60_000)} min, so Discord doesn't reset the token.`);
  await sleep(saveLogins);
}
try {
  await client.login(config.token);
} catch {
  // never print SDK errors here: they can contain request details.
  console.error(
    `[${theme.botName}] Discord login failed. Check the token (private/discord.token or DISCORD_TOKEN), that the Server Members and Message Content intents are on in the Developer Portal, and that the host can reach discord.com. Stopping in 90 s.`,
  );
  // the host restarts a stopped bot: right away, a wrong setting would use up the day's logins in an hour
  await sleep(90_000);
  process.exit(1);
}

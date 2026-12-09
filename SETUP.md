# Setting up White Label Bot

**Easiest way:** open this folder in an AI coding assistant (Claude Code, Codex, Cursor, Copilot, Gemini CLI) and
say "help me set up the bot". It reads `AGENTS.md`, asks you simple questions about your community, and does most of
the setup with you. The steps below are the same thing by hand.

## What you need

- A bot host: a company that runs the bot for you day and night (usually a few dollars a month). Don't run it on
  your own PC. Pick one that supports Node.js 24.17 or newer and keeps your files after a restart.
- Node.js 24.17 or newer on your PC too, if you or your assistant will change the code (`node -v` shows it). Then
  run `npm ci` in this folder once (it downloads about 100 MB of packages).
- Owner or admin rights on your Discord server.

## 1. Make the bot on Discord

1. Go to https://discord.com/developers/applications and press **New Application**. Give it your bot's name.
2. Open the **Bot** tab.
3. Turn on **Server Members Intent** and **Message Content Intent**. Save. (Fine for a bot in one server; Discord
   asks bots in many servers to apply for these.)
   Turn off **Public Bot** too, so only you can add it to a server (if Discord refuses, first set
   **Installation → Install Link** to None). It only works in the one server from `guild.json` and leaves any other.
4. Press **Reset Token** and copy the token. Treat it like a password: anyone with it controls your bot. If it ever
   gets out (pasted in a chat, uploaded somewhere), press **Reset Token** again right away and put the new one in.
5. Put the token in your host's `DISCORD_TOKEN` setting. On your PC, make a folder `private` in this folder with a
   text file `discord.token` in it, and paste the token as the only line. Never share it or put it on GitHub.
   Notepad may save it as `discord.token.txt`: turn on File Explorer → View → File name extensions and remove the
   `.txt`. Once the bot is invited (step 2), `node tools/discord.ts servers` on your PC lists your server if the
   token works (it needs `npm ci` first).

## 2. Invite it to your server

1. Open **OAuth2 → URL Generator**. Tick `bot` and `applications.commands`.
2. Under bot permissions tick: Manage Roles, Manage Channels, Manage Server, Manage Events, Manage Threads,
   Manage Messages, Manage Nicknames, Kick Members, Ban Members, Moderate Members, View Audit Log, Create Invite,
   View Channels, Send Messages, Send Messages in Threads, Create Public Threads, Create Private Threads, Embed Links,
   Attach Files, Read Message History, Add Reactions, Pin Messages.
3. Open the link at the bottom and pick your server.
4. In **Server Settings → Roles**, drag the bot's role above every role it should give or take (Member, Jail, staff
   ranks, level roles, ping roles). Discord won't let a bot touch roles above its own. Keep your staff ranks above
   look-only roles (booster, level, role menu, color): the bot compares ranks by role order. Don't give the bot or a
   staff rank Administrator.
5. Ping roles (events, giveaways, polls, stream alerts) need **Allow anyone to @mention this role** turned on, or the
   bot's pings reach nobody.

## 3. Fill in guild.json

1. Copy `guild.example.json` and name the copy `guild.json`.
2. In Discord, turn on **User Settings → Advanced → Developer Mode**.
3. Right click your server icon → **Copy Server ID**, paste it as `guildId`.
4. For each channel and role, right click it → **Copy ID** and paste it in place of `PASTE_CHANNEL_ID` /
   `PASTE_ROLE_ID`. Missing a channel or role? Make it first.
   - `bugReports`, `feedback` and `help` must be **forum** channels. Give them these tags: bug reports `Open` and
     `Fixed`; feedback `Planned`, `Done` and `Declined`; help `Solved`. The bot lists missing tags at start.
   - `tickets` must be a normal text channel.
   - A staff rank your server doesn't have (`developer`, `headAdmin`, `headMod`, `srMod`, `trialMod`, `helper`,
     `trialHelper`, `builder`, `trialBuilder`) stays `""`. Don't reuse the Member role for a rank (the bot refuses to
     start with mix-ups like that, and says which field).
   - Discord shows the mod commands to roles with Timeout Members and the admin ones to Manage Server: give those
     to your Moderator and Admin ranks.
   - Don't want a feature? Add its name to `off`, like `"off": ["polls", "giveaways"]`, and leave the channels and
     roles only it uses as `""`. The names and which keys each one frees are in `AGENTS.md` section 7.
     `partnerships` can always be `""`. `recruiting`, `recruitingReview`, `staffChangelog` and `help` stay
     required: other parts use them.
   - Level roles and the weekly role need roles of their own (the bot takes them away again), and the jail, tickets
     and counting channels need channels of their own.
   - No level roles? Change `levelRoles` to `{}`.
5. Set `brand` (your community's name, the bot's name, a card color), `timeZone` (a name like `America/New_York`, or `UTC`) and `phoneRegion` (your members' main
   country, like `US` or `GB`, for phone numbers written without a country code).
6. Add your `links` (up to 5, like `{ "label": "Our website", "url": "https://..." }`; the welcome card shows the
   first 4 when you set `websiteUrl`). If your members have accounts somewhere else (Roblox, Minecraft, Steam), put
   its name in `accounts.platform`.
7. Leave `moderation` on `observe` for the first week. The spam, raid and name guards then only tell staff what they
   would have done. Switch to `enforce` once that looks right. The guards only read text: personal info in a
   picture, in voice chat or in a display name gets past them, so staff still need to look. `raidJoins` is how many joins in one minute start
   raid mode (8; raise it if a stream can bring more real people at once).
8. Set up **Server Settings → Onboarding** so new members who want the full server get the Member role. The bot
   doesn't give it at join. Your chat and voice channels should deny @everyone and allow Member.
9. Optional: `roleMenus` (roles members pick themselves), `streams` (YouTube and Twitch alerts), `dayStartHour`,
   `locale`, `forumTags` and `rankNames` (your own words). Left out, they keep their defaults. Twitch alerts also
   need `private/twitch.json` from your own Twitch developer app (`src/features/streams.ts` says how).

`AGENTS.md` section 7 explains every field.

## 4. Start it

Some things work from the first start, whatever the moderation mode:
- AutoMod rules block slurs, scam links and other servers' invites, and time out mention spam (10 minutes) and
  scams (1 hour). If you already have spam, slur or mention-spam AutoMod rules, the bot takes them over: it renames
  them and sets its own actions, and keeps your presets, allowed words and exempt roles and channels. A rule you
  turn off in Discord comes back on at the next start. Put `automod` in `off` to skip all this (rules it already
  made stay in Discord until you delete them). Their alerts go to staff-logs and show the blocked message in full:
  Discord writes them, so the bot can't hide personal info in them.
- Everyone can see the honeypot channel and members can post in it. Anyone who isn't staff and posts there goes to
  Jail. Always use a new, empty channel for it.
- The bot posts its cards in the recruiting (applications), commands, counting, honeypot, levels, tickets and role
  menu channels.

On your host: upload everything except `node_modules`, `private`, `state` (and other `state` folders), `notes`,
`guild.test.json` and `.git`. Set the install command to
`npm ci --omit=dev`, the start file to `bot.js`, and the token in `DISCORD_TOKEN`. Then start it. No field for your
own variable? Upload only `private/discord.token` with the host's file manager instead (and `private/twitch.json` or
`private/addons/` when you use them). Can't change the install
command? The host's own `npm install` is fine.

Run only one copy at a time: not on your PC while the host runs it (members get double replies and cards get posted
twice). To try changes first, use a separate test server and a separate test bot with its own token.

If something in `guild.json` is wrong, the bot says which field and stops. Fix it and start again. IDs that don't
match the server (deleted channel, wrong kind of channel, missing forum tags) are listed in the console after it logs
in. `guild.json` is only read at start: restart the bot after every change. Started before you invited it? It
says so and waits, then starts by itself once you invite it.

## 5. Check it works

- `/ping` answers.
- `/help` shows the command list.
- `/links` shows your links (if you kept `links` on).

## Moving to another server

One copy of the bot runs in one server. To take your setup to a different server (a new community, a fresh
start), give your AI assistant this section and your old `guild.json`.

1. In the old server, `/release` everyone in jail you want back and end raid mode (`/raid end`): once the bot
   leaves, it can't let them out. Then stop the bot and download the whole `state` folder (the newest backup can be
   a day old). Keep the old `guild.json` too. Its AutoMod rules, honeypot channel and cards stay in the old
   server: delete them there if that server carries on.
2. Copy `guild.json` and put the new server's id in `guildId`. Once it starts, the bot leaves every other server,
   the old one too. To keep both running, make a second bot (step 1) and a second copy of this folder.
3. Match every channel and role id: the AI asks you which new channel or role takes each old one's place. Use `""`
   or turn the feature off for what the new server doesn't have.
4. Restyle what you like: `brand` (server name, bot name, color), texts, language, time zone, rank names, role
   menus, streams and links (AGENTS.md section 7 lists every field). Banners go in `assets` (`header_welcome.png`, `header_polls.png`,
   `header_tickets.png`, `header_commands.png`). Add-ons in
   `addons` carry over as they are, and the AI can reword them.
5. Start with an empty `state` folder, invite the bot to the new server (step 2) and start it. The bot posts its
   cards fresh. Saved replies (`/reply`), the name list and invite labels are in the old database: with the bot
   stopped, the AI can copy those rows over from the old `state/bot.sqlite`, or you add them again. Levels, warnings and tickets
   belong to the old server's members and stay behind, unless you ask for them.
6. Check it works (step 5). At the start the bot also lists any id in `guild.json` that doesn't match the server.

## Your data

Everything the bot keeps (levels, warnings, tickets) is in the `state` folder where it runs, with a daily backup in
`state/backups` (last 7 days). Nothing is sent anywhere else. Download the newest file from `state/backups` now and
then. Before moving hosts, stop the bot and download the whole `state` folder: the newest backup can be a day old.

To restore a backup: stop the bot, delete `state/bot.sqlite-wal` and `state/bot.sqlite-shm` if they're there, copy
the backup over `state/bot.sqlite`, and start the bot.

Discord's developer terms ask apps to have a privacy policy. `AGENTS.md` section 11 lists what the bot keeps and for
how long; put a short policy online and paste its link in the Developer Portal (General Information → Privacy Policy
URL). When a member asks for their data to be removed, run `/forget` with their user ID (the daily backups keep it
for up to 7 more days).

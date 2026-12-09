# White Label Bot

A Discord bot for any community, with your name and colors: levels and XP, tickets, staff applications, giveaways,
polls, events, role menus, saved replies, reminders, YouTube and Twitch alerts, moderation (warnings, jail, cases,
AutoMod, spam and raid guards, personal-info guard), daily count, starboard and backups. One bot for one server.

- **Getting it:** press **Code → Download ZIP** on this page and unzip it.
- **Setting it up:** open the unzipped folder in an AI coding assistant (Claude Code, Codex, Cursor, Copilot, Gemini CLI)
  and say "help me set up the bot". It reads `AGENTS.md`, asks you about your community and sets things up with you.
  If your assistant doesn't pick it up by itself, tell it: "read AGENTS.md first". By hand: `SETUP.md`.
- **Changing it:** `AGENTS.md`. The spots the assistant fills in by asking you are marked `AGENT-ASK` in the code.
  New things go in `addons/` (`ADDONS.md`), so they stay apart from the bot's own code.

You need a Discord server you run, and a bot host with Node.js 24.17 or newer (`SETUP.md` explains). No outside
services: your members' data stays where the bot runs. Stream alerts only read YouTube and Twitch.

Shared as is: no support, and issues and pull requests aren't answered. Updates may come now and then, so check
this page once in a while. New features in an update start on: add any you don't want to `off` in `guild.json`. The news-only DM is off
unless `newsOnlyDm` is `true`. Found a security problem? Fix it in your copy (your assistant can help), and don't post
the details in public.

Built with AI help.

Copyright (C) 2026 zxisak. Free software under the GNU General Public License v3.0 only: you may use, change and
share it, and if you share a changed copy, share its source under the same license. See `LICENSE`. The bundled
Inter font has its own license (`assets/fonts/inter-LICENSE.txt`).

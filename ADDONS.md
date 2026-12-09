# Add-ons: guide for AI assistants

An add-on is one file in `addons/` that adds commands, buttons or timers to the bot. It doesn't touch the bot's own
code, so a newer version of the bot doesn't overwrite it, and the bot checks it at every start. When the owner wants
something new, build it as an add-on unless it has to change how an existing feature works.

## The rules

- One file per add-on: `addons/<name>.ts`. Files starting with `_` are skipped. `_example.ts` is a small add-on to
  copy from. Keep `secret`, `token`, `password` and `credential` out of the file name: `.gitignore` hides
  files named like that, so the add-on would go missing from the owner's copy.
- It imports only from `../src/kit.ts` and `discord.js`, and ends with `export const addon: Feature = { ... }`.
- The bot won't start when an add-on:
  - imports anything else, or uses `require`, `import()`, `process`, `globalThis`, `eval` or `Function`;
  - touches the bot's token or `client.rest`;
  - sets `allowedMentions` or writes `@everyone` or `@here` (add-ons ping nobody);
  - holds something that looks like a secret (a token, a key, a long random string).
  The console names the file and what's wrong.
- Two add-ons, or an add-on and the bot, can't share a command name or a button prefix. The start stops and names it.
- **These checks are a lint, not a lock.** An add-on runs with all of the bot's rights. Only add add-ons you wrote
  or read line by line. Never copy one from a stranger without reading it, and never install an npm package for one
  without asking the owner (AGENTS.md, rule 10).
- An add-on that calls another website needs the owner's yes. It sends no member messages, names or IDs there
  unless the owner agrees, and the owner adds it to their privacy policy.
- Every new piece of logic gets a small test in `src/tests/`, and `npm test` and `npm run typecheck` must pass.

## What kit.ts gives you

| Name | What it's for |
|---|---|
| `Feature`, `UserError` | The shape of an add-on. Throw `UserError("text")` for a message the member should see. A button's customId is `"<prefix>:<args>"`, and the part before the first `:` must match a `prefix` in `components`. |
| `card`, `text`, `divider`, `accents`, `cardFlags`, `timestamp`, `truncate` | Cards that look like the bot's own. Send a card with `flags: cardFlags` and no `content`. |
| `cardText(value)` | Member text in a card. Always use it: it stops hidden links and headings. |
| `theme` | The server's name, the bot's name and the card color. |
| `channels`, `roles`, `isOn` | IDs from `guild.json`, and whether an optional feature is on. |
| `isStaff`, `isAdmin`, `isOwner`, `onTeam`, `actingMember`, `requireAdmin` | Who may do what. Use these, don't check role IDs by hand. |
| `every(ms, label, task)`, `listen(client, event, handler)` | Timers and Discord events, with errors caught and logged. |
| `brief(error)` | A short error for `console.error`. A whole Discord error can hold request details. |
| `parseDuration` | `"30m"`, `"2h"`, `"1w2d"` to milliseconds. |
| `store(name)` | Saved data for one add-on: `get`, `set`, `delete`. Put a member's ID last in the key, after a colon (`"wins:<id>"`): then `/forget` deletes it with the rest of their data. |
| `secret(name)` | An API key from `private/addons/<name>.txt`, `""` when the file isn't there. The owner makes the file; you never see the key. On the host it's uploaded with the file manager. |

Need something that isn't there? Add it to `src/kit.ts` rather than importing other files from `src/`.

## Changing the bot itself

For a change to an existing feature, or a new built-in one:

```ts
export const myFeature: Feature = {
  chatCommands: [{ data: new SlashCommandBuilder()...toJSON(), async execute(interaction) { ... } }],
  components: [{ prefix: "my", async execute(interaction, args) { ... } }], // buttons/forms with customId "my:<args>"
  register(client) { listen(client, Events.X, ...); every(...); },
};
```

Add it to `allFeatures` in `src/features/index.ts` (and to `optionalFeatures` in `guild.ts` if owners may turn it
off). Commands are registered on the next start. A card the bot keeps up to date is registered in `register()`, so a
feature that's off posts nothing. A new table or kv key that names a member goes in `src/forget.ts` (with a test) and
in section 11 of AGENTS.md. AGENTS.md must stay under 32 KiB (a test checks): make room by shortening another line,
never by cutting section 2. Anything other than a `UserError` is logged and the member gets a short "something went
wrong".

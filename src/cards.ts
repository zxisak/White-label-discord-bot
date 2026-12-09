// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  AttachmentBuilder,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  escapeMarkdown,
} from "discord.js";
import { config } from "./config.ts";
import { theme } from "./theme.ts";
import { truncate } from "./truncate.ts";

const keepStyle = {
  codeBlock: false, inlineCode: false, bold: false, italic: false, underline: false, strikethrough: false, spoiler: false,
  codeBlockContent: false, inlineCodeContent: false, bulletedList: false, numberedList: false, heading: true,
  // the member's own \* and \_ stay as typed, doubled they'd show a backslash and the italics they escaped
  escape: false,
};

/** member text for a bot card: no headings, no link that hides where it goes. style keeps bold, lists and such.
 * discord.js only escapes the first masked link on a line, so every [ is escaped, even inside code: guessing where
 * discord's code ends wrong would let a link through. "\\[" typed in what discord.js took for code would be an escaped
 * backslash and a live [, so a [ always ends up behind an odd number of backslashes. plain text does the same for every `:
 * discord.js leaves one or two of a run of 4 or 5 bare, and those start inline code that eats what comes after
 * its heading escape misses headings after a quote or a list, after a tab, and -# subtext */
export const cardText = (value: string, style = false): string =>
  escapeMarkdown(value, style ? keepStyle : { heading: true })
    .replace(/^((?:[ \t>]|(?:[*+-]|\d+\.)[ \t])*)(#{1,3}|-#)(?=\s)/gmu, "$1\\$2")
    .replace(style ? /(?<!\\)(\\*)(\[)/gu : /(?<!\\)(\\*)([[`])/gu, (all: string, slashes: string, mark: string) =>
      slashes.length % 2 === 1 ? all : `${slashes}\\${mark}`,
    );

export const accents = {
  brand: theme.color,
  green: 0x4fc1a6,
  gold: 0xe8b04a,
  red: 0xe5534b,
  blue: 0x5fa8ff,
  grey: 0x7d8590,
} as const;

export const cardFlags = MessageFlags.IsComponentsV2;

export function text(content: string): TextDisplayBuilder {
  return new TextDisplayBuilder().setContent(content);
}

export function divider(large = false): SeparatorBuilder {
  return new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(large ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);
}

export function card(accent?: number): ContainerBuilder {
  const container = new ContainerBuilder();
  return accent === undefined ? container : container.setAccentColor(accent);
}

// optional banner from assets/ (header_welcome.png, header_polls.png, header_tickets.png, header_commands.png).
// without the file the card is text-only.
export function headerImage(file: string, description: string) {
  if (!existsSync(join(config.assetsDir, file))) {
    return null;
  }
  return {
    file: new AttachmentBuilder(join(config.assetsDir, file), { name: file }),
    gallery: new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder()
        .setURL(`attachment://${file}`)
        .setDescription(description),
    ),
  };
}

export { truncate };

export function codeBlock(value: string, max = 1500): string {
  const safe = truncate(value, max).replaceAll("```", "'''");
  return safe.length > 0 ? `\`\`\`\n${safe}\n\`\`\`` : "*(no text)*";
}

export function timestamp(ms: number, style: "R" | "f" | "F" | "d" = "R"): string {
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

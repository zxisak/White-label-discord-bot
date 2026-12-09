// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  type ContainerBuilder,
} from "discord.js";
import { headerImage, accents, card, divider, text, timestamp, truncate } from "./cards.ts";
import { theme } from "./theme.ts";
import { config } from "./config.ts";
import { roles } from "./guild.ts";
import { durations, letters, type Poll, type Tally } from "./polls.ts";

export const headerFile = "header_polls.png";
export const imageDir = join(config.stateDir, "poll-images");

const titles: Record<Poll["format"], string> = {
  poll: "📊┃Poll",
  trivia: "🧠┃Trivia",
  qotd: "💬┃Question of the day",
};

export interface TriviaReveal {
  correctVoters: number;
  fastest: string[];
}

export interface PollView {
  mode: "preview" | "live" | "final";
  ping?: boolean;
  reveal?: TriviaReveal;
  threadUrl?: string | null;
}

interface RenderedPoll {
  container: ContainerBuilder;
  files: AttachmentBuilder[];
}

function gallery(file: string, description: string): MediaGalleryBuilder {
  return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${file}`).setDescription(description));
}

function bar(share: number): string {
  const filled = Math.max(0, Math.min(10, Math.round(share * 10)));
  return `${"▰".repeat(filled)}${"▱".repeat(10 - filled)}`;
}

export function percent(count: number, total: number): number {
  return total === 0 ? 0 : Math.round((count / total) * 100);
}

function resultsVisible(poll: Poll, view: PollView): boolean {
  return view.mode === "final" || (!poll.hidden && poll.format !== "trivia");
}

function answerLines(poll: Poll, tally: Tally, view: PollView): string {
  const showResults = resultsVisible(poll, view);
  const top = Math.max(0, ...tally.counts);
  return poll.answers
    .map((answer, index) => {
      const count = tally.counts[index] ?? 0;
      let mark = "";
      if (view.mode === "final" && poll.format === "trivia" && poll.correct === index) {
        mark = "  ✅";
      } else if (view.mode === "final" && poll.format !== "trivia" && top > 0 && count === top) {
        mark = "  🏆";
      }
      const head = `**${letters[index]}**  ${answer}${mark}`;
      if (!showResults) {
        return head;
      }
      return `${head}\n\`${bar(tally.voters === 0 ? 0 : count / tally.voters)}\`  ${percent(count, tally.voters)}%  (${count})`;
    })
    .join("\n");
}

function footer(poll: Poll, tally: Tally, view: PollView): string {
  const parts = [`${tally.voters} ${tally.voters === 1 ? "voter" : "voters"}`];
  if (poll.answers.length > 0) {
    parts.push(poll.multiple ? "several answers allowed" : "one answer");
  }
  if (view.mode === "final" && poll.closedAt) {
    parts.push(`closed ${timestamp(poll.closedAt, "f")}`);
  } else if (view.mode === "live" && poll.closesAt) {
    parts.push(`closes ${timestamp(poll.closesAt, "R")}`);
  } else {
    parts.push(`runs ${durations.find((entry) => entry.ms === poll.durationMs)?.label ?? "24 hours"}`);
  }
  parts.push(`#${poll.id} by <@${poll.authorId}>`);
  const hiddenNote = view.mode !== "final" && poll.answers.length > 0 && !resultsVisible(poll, view) ? "\n-# Results show when it closes." : "";
  return `-# ${parts.join(" · ")}${hiddenNote}`;
}

function revealText(poll: Poll, tally: Tally, reveal: TriviaReveal): string {
  const lines: string[] = [];
  if (poll.correct !== null) {
    lines.push(`**The answer: ${letters[poll.correct]}**  ${poll.answers[poll.correct] ?? ""}`);
  }
  if (poll.explanation) {
    lines.push(poll.explanation);
  }
  const summary = [`${reveal.correctVoters} of ${tally.voters} got it right (${percent(reveal.correctVoters, tally.voters)}%)`];
  if (reveal.fastest.length > 0) {
    summary.push(`fastest: ${reveal.fastest.map((id) => `<@${id}>`).join(", ")}`);
  }
  lines.push(`-# ${summary.join(" · ")}`);
  return lines.join("\n");
}

function voteRows(poll: Poll, view: PollView): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  if (view.mode !== "final" && poll.answers.length > 0) {
    for (let start = 0; start < poll.answers.length; start += 5) {
      const row = new ActionRowBuilder<ButtonBuilder>();
      poll.answers.slice(start, start + 5).forEach((answer, offset) => {
        const index = start + offset;
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(`poll-vote:${poll.id}:${index}`)
            .setLabel(truncate(`${letters[index]}  ${answer}`, 40))
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(view.mode === "preview"),
        );
      });
      rows.push(row);
    }
  }
  if (poll.format === "qotd" && view.threadUrl) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(view.threadUrl).setLabel(view.mode === "final" ? "Read the answers" : "Answer in the thread"),
      ),
    );
  }
  return rows;
}

export function renderPoll(poll: Poll, tally: Tally, view: PollView): RenderedPoll {
  const header = headerImage(headerFile, `${theme.serverName} polls`);
  const files = header ? [header.file] : [];
  const container = card(view.mode === "final" ? accents.grey : accents.brand);
  if (header) {
    container.addMediaGalleryComponents(header.gallery);
  }
  const intro = [view.ping ? `<@&${roles.polls}>` : "", `## ${titles[poll.format]}`, `### ${poll.question}`].filter(Boolean).join("\n");
  container.addTextDisplayComponents(text(intro));
  // a host move from a backup alone has no poll-images folder: post without the picture instead of failing every tick
  if (poll.image && existsSync(join(imageDir, poll.image))) {
    files.push(new AttachmentBuilder(join(imageDir, poll.image), { name: poll.image }));
    container.addMediaGalleryComponents(gallery(poll.image, "Image of the poll"));
  }
  container.addSeparatorComponents(divider());
  if (poll.answers.length > 0) {
    container.addTextDisplayComponents(text(answerLines(poll, tally, view)));
  } else {
    container.addTextDisplayComponents(
      text(view.mode === "final" ? "The answers are in the thread below this card." : "Answer in the thread below this card, everyone can read along."),
    );
  }
  if (view.mode === "final" && poll.format === "trivia" && view.reveal) {
    container.addSeparatorComponents(divider()).addTextDisplayComponents(text(revealText(poll, tally, view.reveal)));
  }
  container.addSeparatorComponents(divider()).addTextDisplayComponents(text(footer(poll, tally, view)));
  const rows = voteRows(poll, view);
  if (rows.length > 0) {
    container.addActionRowComponents(...rows);
  }
  return { container, files };
}

export function controlRow(poll: Poll): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`poll-post:${poll.id}`).setLabel("Post now").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`poll-schedule:${poll.id}`).setLabel("Schedule").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`poll-edit:${poll.id}`).setLabel("Edit").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`poll-discard:${poll.id}`).setLabel("Discard").setStyle(ButtonStyle.Danger),
  );
}

export function manageRow(poll: Poll): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`poll-close:${poll.id}`).setLabel("Close now").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`poll-delete:${poll.id}`).setLabel("Delete").setStyle(ButtonStyle.Danger),
  );
}

export function noticeCard(accent: number, body: string): ContainerBuilder {
  return card(accent).addTextDisplayComponents(text(body));
}

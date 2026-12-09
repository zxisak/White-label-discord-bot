// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Canvas = typeof import("@napi-rs/canvas");

const font = resolve(dirname(fileURLToPath(import.meta.url)), "..", "assets", "fonts", "inter-latin-800-normal.woff2");
let ready: Promise<Canvas | null> | undefined;

/** canvas is a native module: load it once and check the font, null means use the plain card instead */
function canvasLib(): Promise<Canvas | null> {
  ready ??= import("@napi-rs/canvas")
    .then((lib) => {
      if (!lib.GlobalFonts.registerFromPath(font, "LevelCard")) {
        throw new Error(`font not loaded: ${font}`);
      }
      return lib;
    })
    .catch((error: unknown) => {
      console.error("Level-up picture off, using the card:", error instanceof Error ? error.message : error);
      return null;
    });
  return ready;
}

// discord shows the png at its pixel size, so this is the real size in chat
const PAD = 11;
const AVATAR = 56;
const TITLE = "800 29px LevelCard";
const LEVELS = "800 24px LevelCard";

/**
 * two colors for a new gradient every level-up: a random hue and a neighbour 40 to 100 degrees on.
 * dark enough (35% light) that the white text always reads.
 */
export function gradientColors(random: () => number = Math.random): [string, string] {
  const hue = Math.floor(random() * 360);
  const next = (hue + 40 + Math.floor(random() * 60)) % 360;
  return [`hsl(${hue}, 70%, 35%)`, `hsl(${next}, 70%, 35%)`];
}

/**
 * the level-up picture: round avatar on the left, "Level-up!" and "4 • 5" next to it on a rounded box
 * with a new gradient each time. null when canvas can't run here. a broken avatar just leaves a plain circle.
 */
export async function drawLevelUp(avatar: Buffer | null, from: number, level: number, colors = gradientColors()): Promise<Buffer | null> {
  const lib = await canvasLib();
  if (!lib) {
    return null;
  }
  const levels = `${from} • ${level}`;
  const measure = lib.createCanvas(1, 1).getContext("2d");
  measure.font = TITLE;
  const titleWidth = measure.measureText("Level-up!").width;
  measure.font = LEVELS;
  const levelsWidth = measure.measureText(levels).width;
  const textLeft = PAD + AVATAR + PAD;
  const textWidth = Math.max(titleWidth, levelsWidth);
  const width = Math.ceil(textLeft + textWidth + PAD + 3);
  const height = AVATAR + PAD * 2;

  const canvas = lib.createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, colors[0]);
  gradient.addColorStop(1, colors[1]);
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.roundRect(0, 0, width, height, 9);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(PAD + AVATAR / 2, height / 2, AVATAR / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = "#3498db";
  ctx.fill();
  if (avatar) {
    try {
      ctx.clip();
      ctx.drawImage(await lib.loadImage(avatar), PAD, PAD, AVATAR, AVATAR);
    } catch {
      // not an image we can read: the plain circle stays
    }
  }
  ctx.restore();

  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "center";
  const middle = textLeft + textWidth / 2;
  ctx.font = TITLE;
  // the font is latin only: a translation in another script needs a font for it in assets/fonts
  ctx.fillText("Level-up!", middle, height / 2 - 2);
  ctx.font = LEVELS;
  ctx.fillText(levels, middle, height / 2 + 25);
  return canvas.toBuffer("image/png");
}

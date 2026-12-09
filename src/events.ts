// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import type { Client, ClientEvents } from "discord.js";

// never log whole error objects: discord.js REST errors carry the interaction token (url) and message text (requestBody).
export const brief = (error: unknown): string => error instanceof Error ? (error.stack ?? error.message) : String(error);

export function listen<Event extends keyof ClientEvents>(
  client: Client,
  event: Event,
  handler: (...args: ClientEvents[Event]) => Promise<void>,
): void {
  client.on(event, (...args: ClientEvents[Event]) => {
    handler(...args).catch((error: unknown) => {
      console.error(`Handler for ${String(event)} failed`, brief(error));
    });
  });
}

export function every(ms: number, label: string, task: () => Promise<void>): void {
  // a slow discord can make one tick outlast the interval, two at once would double pings and xp
  let running = false;
  const tick = () => {
    if (running) {
      return;
    }
    running = true;
    const started = Date.now();
    task()
      .catch((error: unknown) => {
        console.error(`Scheduled task ${label} failed`, brief(error));
      })
      .finally(() => {
        running = false;
        // skipped ticks are silent otherwise, so a stuck discord or a huge job shows up in the log
        if (Date.now() - started > 5 * ms) {
          console.warn(`Scheduled task ${label} took ${Math.round((Date.now() - started) / 1000)} s`);
        }
      });
  };
  setInterval(tick, ms).unref();
  tick();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

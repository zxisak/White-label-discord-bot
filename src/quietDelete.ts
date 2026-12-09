// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { run } from "./db.ts";

const quietMs = 5 * 60 * 1000;
const quiet = new Map<string, number>();

export function markQuietDelete(messageId: string): void {
  const now = Date.now();
  for (const [id, until] of quiet) {
    if (until < now) {
      quiet.delete(id);
    }
  }
  quiet.set(messageId, now + quietMs);
  run("DELETE FROM messages WHERE id = ?", messageId);
}

export function isQuietDelete(messageId: string): boolean {
  const until = quiet.get(messageId);
  return until !== undefined && until >= Date.now();
}

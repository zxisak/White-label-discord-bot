// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
/** ids of the group tags the forum really has, so one missing tag doesn't break /mark */
export const groupTagIds = (available: readonly { id: string; name: string }[], names: readonly string[]): string[] =>
  available.filter((tag) => names.includes(tag.name)).map((tag) => tag.id);

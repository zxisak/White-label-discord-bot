// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import type {
  AutocompleteInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  ModalSubmitInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
  RESTPostAPIContextMenuApplicationCommandsJSONBody,
  StringSelectMenuInteraction,
  UserContextMenuCommandInteraction,
} from "discord.js";

interface ChatCommand {
  data: RESTPostAPIChatInputApplicationCommandsJSONBody;
  execute(interaction: ChatInputCommandInteraction): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction): Promise<void>;
}

interface UserCommand {
  data: RESTPostAPIContextMenuApplicationCommandsJSONBody;
  execute(interaction: UserContextMenuCommandInteraction): Promise<void>;
}

export type ComponentInteraction =
  | ButtonInteraction
  | StringSelectMenuInteraction
  | ModalSubmitInteraction;

interface ComponentHandler {
  prefix: string;
  execute(interaction: ComponentInteraction, args: string[]): Promise<void>;
}

export interface Feature {
  chatCommands?: ChatCommand[];
  userCommands?: UserCommand[];
  components?: ComponentHandler[];
  register?(client: Client): void;
}

export class UserError extends Error {}

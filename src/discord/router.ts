// Routes slash commands and message components to the static registries.
import type { Interaction } from "discord.js";
import { type Command, commands } from "../commands/index.ts";
import type { Config } from "../config.ts";
import type { MessageKey } from "../i18n.ts";
import { components } from "../interactions/index.ts";
import { logger } from "../logger.ts";
import type { BotContext } from "./context.ts";
import { checkPermission, isExpiredInteraction, type PermissionSubject, type Repliable, replyEphemeral } from "./guards.ts";
import { suggestSongs } from "./suggestions.ts";
import type { Translate } from "./text.ts";

export interface RouterContext {
  t: Translate;
  config: Pick<Config, "allowedRoles">;
}

interface RoutedInteraction extends PermissionSubject, Repliable {
  user: { tag: string };
  channel: object | null;
  guild: { name: string } | null;
}

export interface CommandView extends RoutedInteraction {
  commandName: string;
  // `/name option:value ...`, as discord.js formats it.
  toString(): string;
}

export interface ComponentView extends RoutedInteraction {
  customId: string;
}

interface CommandRoute<I, C> {
  execute(interaction: I, ctx: C): Promise<void>;
}

interface ComponentRoute<I, C> {
  prefix: string;
  handle(interaction: I, ctx: C): Promise<void>;
}

function channelName(channel: object | null): string {
  return channel && "name" in channel && typeof channel.name === "string" ? channel.name : "unknown";
}

interface Failure {
  label: string;
  errorKey: MessageKey;
}

// Handler errors never escape: an expired interaction is logged, anything else gets an error reply.
async function runGuarded(interaction: Repliable, ctx: RouterContext, failure: Failure, run: () => Promise<void>): Promise<void> {
  const { label, errorKey } = failure;
  try {
    await run();
  } catch (error) {
    if (isExpiredInteraction(error)) {
      logger.warn(`Interaction expired for ${label}`);
      return;
    }
    logger.error(`Error handling ${label}:`, error);
    await replyEphemeral(interaction, ctx.t(errorKey)).catch(() => {});
  }
}

export async function routeCommand<I extends CommandView, C extends RouterContext>(
  interaction: I,
  ctx: C,
  registry: ReadonlyMap<string, CommandRoute<I, C>>,
): Promise<void> {
  const command = registry.get(interaction.commandName);
  if (!command) return;
  if (!(await checkPermission(interaction, ctx))) return;
  logger.cmd(`${interaction.toString()} by ${interaction.user.tag} in #${channelName(interaction.channel)} (Guild: ${interaction.guild?.name})`);
  await runGuarded(interaction, ctx, { label: `/${interaction.commandName}`, errorKey: "ERROR_COMMAND_EXECUTION" }, () => command.execute(interaction, ctx));
}

export async function routeComponent<I extends ComponentView, C extends RouterContext>(
  interaction: I,
  ctx: C,
  registry: readonly ComponentRoute<I, C>[],
): Promise<void> {
  if (!(await checkPermission(interaction, ctx))) return;
  const [prefix] = interaction.customId.split(":");
  const handler = registry.find((candidate) => candidate.prefix === prefix);
  if (!handler) return;
  await runGuarded(interaction, ctx, { label: `component ${interaction.customId}`, errorKey: "BUTTON_ERROR" }, () => handler.handle(interaction, ctx));
}

const commandsByName: ReadonlyMap<string, Command> = new Map(commands.map((command) => [command.data.name, command]));

export async function routeInteraction(interaction: Interaction, ctx: BotContext): Promise<void> {
  if (interaction.isChatInputCommand()) await routeCommand(interaction, ctx, commandsByName);
  else if (interaction.isButton() || interaction.isStringSelectMenu()) await routeComponent(interaction, ctx, components);
  // Only /play has suggestions. Discord refuses late ones, and that person is typing on anyway.
  else if (interaction.isAutocomplete()) await suggestSongs(interaction, ctx).catch((error: unknown) => logger.debug("Could not send song suggestions:", error));
}

// Registers the slash commands: to DEV_GUILD_ID when set (instant, for development), else globally.
// A dev guild also empties the global set so the commands do not show twice there.
import { Routes } from "discord.js";
import type { Command } from "../commands/index.ts";
import { logger } from "../logger.ts";

// The slice of discord.js REST this needs; client.rest satisfies it once logged in.
export interface CommandRest {
  put(route: `/${string}`, options: { body: unknown }): Promise<unknown>;
}

export function deployTarget(applicationId: string, devGuildId: string | undefined): { route: `/${string}`; scope: string } {
  if (devGuildId) return { route: Routes.applicationGuildCommands(applicationId, devGuildId), scope: `to guild ${devGuildId}` };
  return { route: Routes.applicationCommands(applicationId), scope: "globally" };
}

export async function deployCommands(
  rest: CommandRest,
  applicationId: string,
  commands: readonly Pick<Command, "data">[],
  devGuildId: string | undefined,
): Promise<void> {
  const seen = new Set<string>();
  const body: unknown[] = [];
  for (const { data } of commands) {
    if (seen.has(data.name)) {
      logger.warn(`Duplicate command name "${data.name}", skipping.`);
      continue;
    }
    seen.add(data.name);
    body.push(data.toJSON());
  }

  const { route, scope } = deployTarget(applicationId, devGuildId);
  try {
    logger.info(`Refreshing ${body.length} application (/) commands ${scope}.`);
    const registered = await rest.put(route, { body });
    logger.info(`Successfully registered ${Array.isArray(registered) ? registered.length : 0} application (/) commands ${scope}.`);
    if (devGuildId) {
      await rest.put(Routes.applicationCommands(applicationId), { body: [] });
      logger.info("Cleared the global application (/) commands.");
    }
  } catch (error) {
    logger.error("Failed to deploy commands:", error);
  }
}

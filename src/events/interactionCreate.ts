import { routeInteraction } from "../discord/router.ts";
import { defineEvent } from "./define.ts";

export const interactionCreate = defineEvent({
  name: "interactionCreate",
  execute: (ctx, interaction) => routeInteraction(interaction, ctx),
});

// A bundle-time macro: webPanel.ts imports it with { type: "macro" }, so it runs while Bun builds or loads that file, and
// only the JavaScript it returns reaches the binary. The panel's browser code is type-checked on its own, against the DOM
// (src/api/panel/tsconfig.json); importing it as a module, even as text, would put it in the bot's type check.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function panelScript(): string {
  const source = readFileSync(join(import.meta.dir, "panel", "panel.ts"), "utf8");
  return new Bun.Transpiler({ loader: "ts" }).transformSync(source);
}

import { readFileSync } from "node:fs";
import { join } from "node:path";

// Bundle-time macro: the transpiled browser script is embedded so the compiled binary needs no source files.
export function panelScript(): string {
  const source = readFileSync(join(import.meta.dir, "panel", "panel.ts"), "utf8");
  return new Bun.Transpiler({ loader: "ts" }).transformSync(source);
}

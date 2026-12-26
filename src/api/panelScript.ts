import { readFileSync } from "node:fs";
import { join } from "node:path";

// Bundle-time macro: each transpiled browser script is embedded so the compiled binary needs no source files.
export function panelScript(name: string): string {
  const source = readFileSync(join(import.meta.dir, "panel", `${name}.ts`), "utf8");
  return new Bun.Transpiler({ loader: "ts" }).transformSync(source);
}

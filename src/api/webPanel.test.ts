import { describe, expect, test } from "bun:test";
import en from "../../locales/en.json";
import es from "../../locales/es.json";
import it from "../../locales/it.json";
import ptBR from "../../locales/pt-BR.json";
import tr from "../../locales/tr.json";
import { LOCALES, type Locale } from "../i18n.ts";
import { type PanelFile, panelFiles, panelResponse, renderPage } from "./webPanel.ts";

const RAW: Record<Locale, Record<string, string>> = { en, es, tr, it, "pt-BR": ptBR };
const MODULES = ["panel", "api", "data", "diagnostics", "dom", "effects", "history", "home", "listen", "live", "mascot", "places", "play", "pose", "queue", "room", "route", "shared", "sidebar", "stats", "transport"];
const STRINGS_BLOCK = /<script id="panel-strings" type="application\/json">([\s\S]*?)<\/script>/;
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; frame-src https://www.youtube-nocookie.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function embeddedStrings(html: string): Record<string, Record<string, string>> {
  const match = STRINGS_BLOCK.exec(html);
  if (!match?.[1]) throw new Error("missing panel strings block");
  return JSON.parse(match[1]) as Record<string, Record<string, string>>;
}

function panelKeys(messages: Record<string, string>): string[] {
  return Object.keys(messages)
    .filter((key) => key.startsWith("PANEL_"))
    .sort();
}

describe("panel locales", () => {
  test("every locale defines every PANEL_ key with non-empty text", () => {
    const enKeys = panelKeys(RAW.en);
    expect(enKeys.length).toBeGreaterThan(50);
    for (const key of [
      "PANEL_TITLE",
      "PANEL_SIGN_IN_TITLE",
      "PANEL_PLAY_TITLE",
      "PANEL_ERROR_OTHER_VOICE_CHANNEL",
      "PANEL_ERROR_CHANNEL_NOT_JOINABLE",
      "PANEL_ERROR_LAVALINK_ERROR",
      "PANEL_ERROR_UNREACHABLE",
    ]) {
      expect(enKeys).toContain(key);
    }
    for (const locale of LOCALES) {
      const messages = RAW[locale];
      expect(panelKeys(messages)).toEqual(enKeys);
      for (const key of enKeys) expect(messages[key]?.trim().length ?? 0).toBeGreaterThan(0);
    }
  });
});

const textOf = (file: PanelFile): string => (typeof file.body === "string" ? file.body : "");

test("the panel uses every PANEL_ string, and only strings that exist", () => {
  const files = [...panelFiles("en", () => "Groovy Cat").values()].map((file) => textOf(file).replace(STRINGS_BLOCK, ""));
  const used = new Set(files.join("\n").match(/PANEL_[A-Z0-9_]+/g));
  used.delete("PANEL_");
  expect([...used].sort()).toEqual(panelKeys(RAW.en));
});

describe("renderPage", () => {
  test("embeds all five locales and uses the requested locale for the page", () => {
    const html = renderPage("pt-BR", "Groovy Cat");
    expect(html).toContain('<html lang="pt-BR">');
    expect(html).toContain('href="/panel.css"');
    expect(html).toContain('<script type="module" src="/panel.js">');
    const strings = embeddedStrings(html);
    expect(Object.keys(strings)).toEqual([...LOCALES]);
    for (const locale of LOCALES) {
      expect(typeof strings[locale]?.PANEL_TITLE).toBe("string");
      expect(strings[locale]?.PANEL_TITLE).toBe(RAW[locale].PANEL_TITLE?.replace("{0}", "Groovy Cat"));
    }
    const defaults = renderPage("en", "Groovy Cat");
    expect(defaults).toContain('<html lang="en">');
    expect(Object.keys(embeddedStrings(defaults))).toEqual([...LOCALES]);
  });

  test("escapes script breakouts and replacement patterns in embedded strings", () => {
    const nasty = "</script><script>alert(1)</script> $& $' $` $1 \u2028\u2029";
    const html = renderPage("en", "Groovy Cat", { en: { PANEL_TITLE: nasty }, es: { PANEL_TITLE: nasty } });
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script>");
    expect(html).toContain("$&");
    expect(embeddedStrings(html).en?.PANEL_TITLE).toBe(nasty);
    expect(embeddedStrings(html).es?.PANEL_TITLE).toBe(nasty);
  });
});

describe("the bot's name in the page", () => {
  test("is in the title, the sign-in screen, the header and the panel title", () => {
    const html = renderPage("en", "Groovy Cat");
    expect(html).toContain("<title>Groovy Cat</title>");
    expect(html.match(/alt="">(?:<\/span>)?Groovy Cat<\/span>/g)).toHaveLength(2);
    expect(embeddedStrings(html).es?.PANEL_TITLE).toBe("Panel de control de Groovy Cat");
  });

  test("is plain text, whatever it holds", () => {
    const name = `<img src=x>$&" </script> __PANEL_STRINGS__ __BOT_NAME__`;
    const html = renderPage("en", name);
    expect(html).toContain(`<title>${Bun.escapeHTML(name)}</title>`);
    expect(html).not.toContain("<img src=x>");
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(embeddedStrings(html).en?.PANEL_TITLE).toBe(`${name} Control Panel`);
  });
});

describe("panelFiles", () => {
  test("serves the page, styles and browser script", () => {
    const files = panelFiles("es", () => "Groovy Cat");
    expect([...files.keys()]).toEqual(["/", "/panel.css", "/logo.webp", ...MODULES.map((name) => `/${name}.js`)]);
    const page = files.get("/");
    const css = files.get("/panel.css");
    const script = files.get("/panel.js");
    expect(page?.type).toBe("text/html; charset=utf-8");
    expect(css?.type).toBe("text/css; charset=utf-8");
    expect(script?.type).toBe("text/javascript; charset=utf-8");
    expect(page?.body).toBe(renderPage("es", "Groovy Cat"));
    expect(css ? textOf(css).length : 0).toBeGreaterThan(100);
    expect(script ? textOf(script).length : 0).toBeGreaterThan(100);
    expect(script?.body).toContain("PANEL_TITLE");
  });

  test("every module a script imports is served next to it", () => {
    const files = panelFiles("en", () => "Groovy Cat");
    const scripts = [...files].filter(([path]) => path.endsWith(".js"));
    const imports = scripts.flatMap(([, file]) => new Bun.Transpiler({ loader: "js" }).scanImports(textOf(file)));
    expect(imports.length).toBeGreaterThan(0);
    for (const { path } of imports) expect(files.has(path.replace("./", "/"))).toBe(true);
  });
});

describe("panelResponse", () => {
  test("sets the strict CSP and safety headers on every panel file", async () => {
    const files = panelFiles("en", () => "Groovy Cat");
    for (const file of files.values()) {
      const response = panelResponse(file);
      expect(response.headers.get("content-type")).toBe(file.type);
      expect(response.headers.get("content-security-policy")).toBe(CSP);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.bytes()).toEqual(await new Response(file.body).bytes());
    }
  });
});

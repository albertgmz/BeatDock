import en from "../../locales/en.json";
import es from "../../locales/es.json";
import it from "../../locales/it.json";
import ptBR from "../../locales/pt-BR.json";
import tr from "../../locales/tr.json";
import { LOCALES, type Locale } from "../i18n.ts";
import indexHtml from "./panel/index.html" with { type: "text" };
import logoPath from "./panel/logo.webp" with { type: "file" };
import panelCss from "./panel/panel.css" with { type: "text" };
import { panelScript } from "./panelScript.ts" with { type: "macro" };

export interface PanelFile {
  body: string | Blob;
  type: string;
}

const RAW: Record<Locale, Record<string, string>> = { en, es, tr, it, "pt-BR": ptBR };
// The macro runs while bundling and only takes constant arguments, so each script has its own call.
const SCRIPTS = {
  "/panel.js": panelScript("panel"),
  "/api.js": panelScript("api"),
  "/data.js": panelScript("data"),
  "/diagnostics.js": panelScript("diagnostics"),
  "/dom.js": panelScript("dom"),
  "/effects.js": panelScript("effects"),
  "/history.js": panelScript("history"),
  "/home.js": panelScript("home"),
  "/listen.js": panelScript("listen"),
  "/live.js": panelScript("live"),
  "/mascot.js": panelScript("mascot"),
  "/places.js": panelScript("places"),
  "/play.js": panelScript("play"),
  "/pose.js": panelScript("pose"),
  "/queue.js": panelScript("queue"),
  "/room.js": panelScript("room"),
  "/route.js": panelScript("route"),
  "/shared.js": panelScript("shared"),
  "/sidebar.js": panelScript("sidebar"),
  "/stats.js": panelScript("stats"),
  "/transport.js": panelScript("transport"),
};

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; frame-src https://www.youtube-nocookie.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function panelStrings(strings: Record<string, Record<string, string>>): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const locale of LOCALES) {
    const messages = strings[locale] ?? {};
    result[locale] = Object.fromEntries(Object.entries(messages).filter(([key]) => key.startsWith("PANEL_")));
  }
  return result;
}

const DEFAULT_STRINGS = panelStrings(RAW);

// JSON in a script data block: escape `<` so no string can close the tag.
function embeddedStrings(strings: Record<string, Record<string, string>>, name: string): string {
  return JSON.stringify(panelStrings(strings), (key, value: unknown) =>
    key === "PANEL_TITLE" && typeof value === "string" ? value.replace("{0}", () => name) : value,
  )
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function renderPage(locale: Locale, name: string, strings?: Record<string, Record<string, string>>): string {
  const values: Record<string, string> = {
    __PANEL_LOCALE__: locale,
    __PANEL_STRINGS__: embeddedStrings(strings ?? DEFAULT_STRINGS, name),
    __BOT_NAME__: Bun.escapeHTML(name),
  };
  // One pass, so a name that looks like a placeholder stays text; a function, so `$&` does too.
  return indexHtml.replace(/__(?:PANEL_LOCALE|PANEL_STRINGS|BOT_NAME)__/g, (placeholder) => values[placeholder] ?? placeholder);
}

export function panelFiles(locale: Locale, name: () => string): ReadonlyMap<string, PanelFile> {
  const files = new Map<string, PanelFile>();
  // Rendered on each read, so a renamed bot needs no restart.
  files.set("/", {
    get body() {
      return renderPage(locale, name());
    },
    type: "text/html; charset=utf-8",
  });
  files.set("/panel.css", { body: panelCss, type: "text/css; charset=utf-8" });
  files.set("/logo.webp", { body: Bun.file(logoPath), type: "image/webp" });
  for (const [path, body] of Object.entries(SCRIPTS)) files.set(path, { body, type: "text/javascript; charset=utf-8" });
  return files;
}

export function panelResponse(file: PanelFile): Response {
  return new Response(file.body, {
    headers: {
      "content-type": file.type,
      "content-security-policy": CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-cache",
    },
  });
}

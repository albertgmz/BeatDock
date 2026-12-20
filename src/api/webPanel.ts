// The web panel: a page, its stylesheet and its script, served without the API token, which none of them holds.
// The page asks for the token and keeps it in the browser; every request it makes goes through the API's bearer check.
import en from "../../locales/en.json";
import { type Locale, type MessageKey, translate } from "../i18n.ts";
import page from "./panel/index.html" with { type: "text" };
import style from "./panel/panel.css" with { type: "text" };
import { panelScript } from "./panelScript.ts" with { type: "macro" };

export interface PanelFile {
  body: string;
  type: string;
}

// Only the panel's own script and stylesheet run, it only talks to its own origin, and no other site may frame it.
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src https:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const PANEL_KEYS = Object.keys(en).filter((key): key is MessageKey => key.startsWith("PANEL_"));

function panelStrings(locale: Locale): Record<string, string> {
  return Object.fromEntries(PANEL_KEYS.map((key) => [key, translate(locale, key)]));
}

// The strings go in a JSON block the script reads. "<" is escaped, so no string can close that block.
export function renderPage(locale: Locale, strings: Record<string, string> = panelStrings(locale)): string {
  const json = JSON.stringify(strings).replaceAll("<", "\\u003c");
  return page.replace("{{LANG}}", () => locale).replace("{{STRINGS}}", () => json);
}

// By path. The script is TypeScript, transpiled by the panelScript macro: the panel needs no build step of its own.
export function panelFiles(locale: Locale): ReadonlyMap<string, PanelFile> {
  return new Map([
    ["/", { body: renderPage(locale), type: "text/html; charset=utf-8" }],
    ["/panel.css", { body: style, type: "text/css; charset=utf-8" }],
    ["/panel.js", { body: panelScript(), type: "text/javascript; charset=utf-8" }],
  ]);
}

export function panelResponse(file: PanelFile): Response {
  return new Response(file.body, {
    headers: {
      "content-type": file.type,
      "content-security-policy": CONTENT_SECURITY_POLICY,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-cache",
    },
  });
}

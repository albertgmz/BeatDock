// Text shown in Discord: translation with escaped arguments, markdown escaping, truncation.
import { escapeMarkdown } from "discord.js";
import { type Locale, type MessageKey, translate } from "../i18n.ts";
import type { Args } from "../player/actions.ts";

// String args are track or user text, so they are escaped; null is a missing title.
// For surfaces that do not render markdown (presence, select menus) call translate() directly.
export type Translate = (key: MessageKey, ...args: Args) => string;

const MAX_LINK_URL_LENGTH = 2048;

// escapeMarkdown leaves these alone; they open masked links and block quotes.
const LINK_AND_QUOTE = /[[\]()>]/g;
// Discord shows a backslash before a parenthesis literally inside a link label; only "](" can complete a link there.
const LABEL_LINK_AND_QUOTE = /[[\]>]|(?<=\])\(/g;

function escapeFormatting(text: string): string {
  return escapeMarkdown(text, { heading: true, bulletedList: true, numberedList: true });
}

export function escapeText(text: string): string {
  return escapeFormatting(text).replace(LINK_AND_QUOTE, "\\$&");
}

export function translator(locale: Locale): Translate {
  return (key, ...args) => {
    const shown = args.map((arg) => {
      if (arg === null) return translate(locale, "UNKNOWN_TITLE");
      return typeof arg === "string" ? escapeText(arg) : arg;
    });
    return translate(locale, key, ...shown);
  };
}

// http(s) only; parentheses are encoded so the URL cannot close the masked link early.
export function safeLinkUrl(uri: unknown): string | null {
  if (typeof uri !== "string" || !URL.canParse(uri)) return null;
  const url = new URL(uri);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const href = url.href.replaceAll("(", "%28").replaceAll(")", "%29");
  return href.length <= MAX_LINK_URL_LENGTH ? href : null;
}

export function markdownLink(label: string, uri: unknown): string {
  const url = safeLinkUrl(uri);
  return url ? `[${escapeFormatting(label).replace(LABEL_LINK_AND_QUOTE, "\\$&")}](${url})` : escapeText(label);
}

export function truncateText(text: string | null | undefined, maxLength = 30): string {
  if (!text) return "Unknown";
  if (text.length <= maxLength) return text;
  return `${text.substring(0, maxLength - 1)}…`;
}

// Truncates before escaping so an escape sequence is never cut in half.
export function escapeTruncated(text: string, maxLength: number): string {
  let limit = maxLength;
  let escaped = escapeText(truncateText(text, limit));
  while (escaped.length > maxLength && limit > 1) {
    limit -= Math.max(1, Math.floor((escaped.length - maxLength) / 2));
    escaped = escapeText(truncateText(text, Math.max(1, limit)));
  }
  return escaped;
}

export function formatDuration(ms: number): string {
  const seconds = Math.floor((ms / 1000) % 60);
  const minutes = Math.floor((ms / (1000 * 60)) % 60);
  const hours = Math.floor(ms / (1000 * 60 * 60));
  const ss = seconds.toString().padStart(2, "0");
  if (hours > 0) return `${hours}:${minutes.toString().padStart(2, "0")}:${ss}`;
  return `${minutes}:${ss}`;
}

const TITLE_NOISE =
  /\s*[([](official\s*(video|audio|music\s*video|lyric\s*video|visualizer)|lyric\s*video|lyrics?|audio|video|mv|hd|hq|4k|remaster(ed)?|live|ft\.?.*|feat\.?.*|prod\.?.*|visualizer)[)\]]\s*/gi;
const ARTIST_NOISE = /\s*\b(official(?:\s*youtube)?\s*channel|official|vevo|records?|entertainment)\b\s*/gi;
const TOPIC_SUFFIX = /\s*-\s*Topic$/i;

export function cleanTitle(title = ""): string {
  return title.replace(TITLE_NOISE, "").trim();
}

export function cleanArtist(artist = ""): string {
  return artist.replace(TOPIC_SUFFIX, "").replace(ARTIST_NOISE, " ").replace(/\s+/g, " ").trim();
}

export function splitArtistFromTitle(title: string, artist: string): { title: string; artist: string } {
  const match = /^(.+?)\s*[-\u2013\u2014]\s+(.+)$/.exec(title);
  if (match?.[1] && match[2]) return { title: match[2], artist: match[1] };
  return { title, artist };
}

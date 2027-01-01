import { describe, expect, test } from "bun:test";
import en from "../locales/en.json";
import es from "../locales/es.json";
import it from "../locales/it.json";
import ptBR from "../locales/pt-BR.json";
import tr from "../locales/tr.json";
import { isLocale, LOCALES, type Locale, translate } from "./i18n.ts";

const RAW: Record<Locale, Record<string, string>> = { en, es, tr, it, "pt-BR": ptBR };

function placeholders(text: string): string[] {
  return [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();
}

describe("translate", () => {
  test("substitutes positional placeholders", () => {
    expect(translate("en", "SONG_ADDED", "Song")).toBe("Added **Song** to the queue.");
    expect(translate("en", "SEARCH_PAGINATION_FOOTER", 2, 5, 40)).toBe("Page 2/5 • 40 results");
  });

  test("keeps a title with replacement patterns as it is", () => {
    expect(translate("en", "SONG_ADDED", "Cash $& $1 $$")).toContain("Cash $& $1 $$");
  });

  test("leaves placeholders without an argument untouched", () => {
    expect(translate("en", "SONG_ADDED")).toBe("Added **{0}** to the queue.");
  });

  test("uses the requested locale", () => {
    expect(translate("es", "SONG_ADDED", "X")).toBe(es.SONG_ADDED.replace("{0}", "X"));
  });

  test("falls back to English for a locale that is not loaded", () => {
    const unvalidated: string = "xx";
    expect(translate(unvalidated as Locale, "SONG_ADDED", "X")).toBe("Added **X** to the queue.");
  });
});

describe("isLocale", () => {
  test("accepts the five locale codes only", () => {
    for (const locale of LOCALES) expect(isLocale(locale)).toBe(true);
    expect(isLocale("pt")).toBe(false);
    expect(isLocale("EN")).toBe(false);
    expect(isLocale(undefined)).toBe(false);
  });
});

describe("locale parity", () => {
  const enKeys = Object.keys(en).sort();

  for (const locale of LOCALES) {
    test(`${locale} has the same keys and placeholders as en`, () => {
      const messages = RAW[locale];
      expect(Object.keys(messages).sort()).toEqual(enKeys);
      for (const key of enKeys) {
        expect({ key, tokens: placeholders(messages[key] ?? "") }).toEqual({
          key,
          tokens: placeholders(RAW.en[key] ?? ""),
        });
      }
    });
  }
});

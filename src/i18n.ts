import en from "../locales/en.json";
import es from "../locales/es.json";
import it from "../locales/it.json";
import ptBR from "../locales/pt-BR.json";
import tr from "../locales/tr.json";

export const LOCALES = ["en", "es", "tr", "it", "pt-BR"] as const;
export type Locale = (typeof LOCALES)[number];
export type MessageKey = keyof typeof en;

type Messages = Partial<Record<MessageKey, string>>;

const MESSAGES: Record<Locale, Messages> = { en, es, tr, it, "pt-BR": ptBR };

export function isLocale(value: unknown): value is Locale {
  return (LOCALES as readonly unknown[]).includes(value);
}

export function translate(locale: Locale, key: MessageKey, ...args: (string | number)[]): string {
  // Widened on purpose: callers can still pass an unvalidated string cast to Locale.
  const messages: Messages | undefined = MESSAGES[locale];
  // `||` (not `??`) so an empty translation also falls back to English, as in 2.x.
  const template = messages?.[key] || en[key];
  return args.reduce<string>((text, arg, index) => text.replaceAll(`{${index}}`, () => String(arg)), template);
}

// The panel's motion. Everything here is decoration: it reads the page, never the API, and the panel works without it.
import { element, picture } from "./shared.js";

const COUNT_MS = 1200;
const WORD_DELAY_MS = 56;
const MAX_WORD_STEPS = 12;
const TILT_DEG = 9;
const SPARKS = 9;
const BACKDROP_MS = 900;

export const calm = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function buildEqualiser(): HTMLElement {
  const bars = element("span", "eq");
  bars.ariaHidden = "true";
  bars.append(element("b"), element("b"), element("b"), element("b"));
  return bars;
}

// The words move one by one, so a screen reader gets the whole title from a second, hidden copy.
export function splitTitle(node: HTMLElement, text: string): void {
  const words = element("span");
  words.ariaHidden = "true";
  // Inline-block words follow the page direction, which would reverse an Arabic or Hebrew title.
  words.dir = "auto";
  words.append(...text.split(/(\s+)/).map((part) => (part.trim() ? element("span", "word", part) : part)));
  node.replaceChildren(words, element("span", "sr-only", text));
}

export function revealTitle(node: HTMLElement): void {
  if (calm()) return;
  node.querySelectorAll(".word").forEach((word, index) => {
    word.animate([{ opacity: 0, filter: "blur(10px)", transform: "translateY(-14px)" }, {}], {
      duration: 600,
      easing: "ease-out",
      fill: "backwards",
      delay: Math.min(index, MAX_WORD_STEPS) * WORD_DELAY_MS,
    });
  });
}

interface Count {
  value: number | null;
  shown: number;
  text: string;
  frame: number;
}

const counts = new WeakMap<HTMLElement, Count>();

function runCount(visible: HTMLElement, count: Count, target: number, format: (value: number) => string): void {
  const from = count.shown;
  const start = performance.now();
  const step = (now: number): void => {
    const left = Math.max(0, 1 - (now - start) / COUNT_MS);
    count.shown = Math.round(target - (target - from) * Math.min(1, left) ** 4);
    visible.textContent = left > 0 ? format(count.shown) : count.text;
    if (left > 0) count.frame = requestAnimationFrame(step);
  };
  visible.textContent = format(from);
  count.frame = requestAnimationFrame(step);
}

// Counts up to a new value. The same value again, as on most polls, changes nothing.
export function countTo(node: HTMLElement, value: number | null, format: (value: number) => string): void {
  const text = value === null ? "—" : format(value);
  const previous = counts.get(node) ?? { value: null, shown: 0, text: "", frame: 0 };
  if (previous.text === text) return;
  cancelAnimationFrame(previous.frame);
  const visible = element("span", undefined, text);
  visible.ariaHidden = "true";
  node.replaceChildren(visible, element("span", "sr-only", text));
  // In another language the text changes and the value does not.
  const moves = value !== null && value >= 0 && value !== previous.value && !calm();
  const count: Count = { value, shown: moves ? previous.shown : Math.max(0, value ?? 0), text, frame: 0 };
  counts.set(node, count);
  if (moves) runCount(visible, count, value, format);
}

// Slides the mark of a list to its current item. The list must be the offset parent of its items.
export function moveMark(list: HTMLElement): void {
  const current = list.querySelector<HTMLElement>("[aria-current]");
  list.dataset.marked = String(current !== null);
  if (!current) return;
  list.style.setProperty("--mark-x", `${current.offsetLeft}px`);
  list.style.setProperty("--mark-y", `${current.offsetTop}px`);
  list.style.setProperty("--mark-w", `${current.offsetWidth}px`);
  list.style.setProperty("--mark-h", `${current.offsetHeight}px`);
}

// The sizes change with the language, the font and the window, and when the list first shows.
export function followMark(list: HTMLElement): void {
  new ResizeObserver(() => moveMark(list)).observe(list);
}

// Measured on the still holder: the card's own box moves as it tilts.
export function tilt(holder: HTMLElement, card: HTMLElement): void {
  const turn = (x: number, y: number): void => {
    card.style.setProperty("--rx", `${y}deg`);
    card.style.setProperty("--ry", `${x}deg`);
  };
  holder.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || calm()) return;
    const box = holder.getBoundingClientRect();
    turn(((event.clientX - box.left) / box.width - 0.5) * TILT_DEG, (0.5 - (event.clientY - box.top) / box.height) * TILT_DEG);
  });
  holder.addEventListener("pointerleave", () => turn(0, 0));
}

function followPointer(event: PointerEvent): void {
  if (!(event.target instanceof Element)) return;
  const card = event.target.closest<HTMLElement>(".tile");
  if (!card) return;
  const box = card.getBoundingClientRect();
  card.style.setProperty("--x", `${event.clientX - box.left}px`);
  card.style.setProperty("--y", `${event.clientY - box.top}px`);
}

function spark(x: number, y: number, angle: number): void {
  const node = element("i", "spark");
  node.ariaHidden = "true";
  node.style.setProperty("left", `${x}px`);
  node.style.setProperty("top", `${y}px`);
  document.body.append(node);
  const turn = `rotate(${angle}deg)`;
  node.animate(
    [
      { transform: `${turn} translateY(-8px)`, opacity: 1 },
      { transform: `${turn} translateY(-38px) scaleY(.1)`, opacity: 0 },
    ],
    { duration: 480, easing: "ease-out" },
  ).onfinish = () => node.remove();
}

function throwSparks(event: MouseEvent): void {
  if (calm() || !(event.target instanceof Element)) return;
  const button = event.target.closest(".btn-primary, .go");
  if (!button) return;
  const box = button.getBoundingClientRect();
  // A click from the keyboard has no position.
  const byKeyboard = event.detail === 0;
  const x = byKeyboard ? box.left + box.width / 2 : event.clientX;
  const y = byKeyboard ? box.top + box.height / 2 : event.clientY;
  for (let index = 0; index < SPARKS; index++) spark(x, y, (index * 360) / SPARKS);
}

export function startPointerEffects(): void {
  document.addEventListener("pointermove", followPointer, { passive: true });
  document.addEventListener("click", throwSparks);
}

// The cover of the track, blurred, behind the whole page. The old one leaves when the new one has faded in.
export function showBackdrop(holder: HTMLElement, url: string | null): void {
  if (holder.dataset.url === (url ?? "")) return;
  holder.dataset.url = url ?? "";
  const old = [...holder.children];
  const leave = (): void => old.forEach((node) => node.remove());
  const image = picture(url);
  if (!image) return leave();
  image.loading = "eager";
  image.addEventListener("error", leave);
  image.addEventListener("load", () => {
    image.animate([{ opacity: 0 }, {}], { duration: calm() ? 0 : BACKDROP_MS }).onfinish = leave;
  });
  holder.append(image);
}

// A hidden tab stops every animation.
export function pauseWhenHidden(): void {
  document.addEventListener("visibilitychange", () => {
    document.documentElement.dataset.hidden = String(document.visibilityState !== "visible");
  });
}

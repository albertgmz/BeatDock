// Building blocks of the page. Everything on screen is updated in place, so a poll never takes the focus,
// moves the scroll or restarts an animation.
import { revealTitle, splitTitle } from "./effects.js";
import type { Listener } from "./live.js";
import { element, picture, safeUrl, titleText, type TrackView, type Translate } from "./shared.js";

export interface Format {
  t: Translate;
  formatDate: (ts: number) => string;
  formatAgo: (ts: number) => string;
  formatDay: (ts: number) => string;
  formatHour: (hour: number) => string;
  formatNumber: (value: number) => string;
}

export function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

export function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

// An icon says what it does in its accessible name and its tooltip.
export function setLabel(node: HTMLElement, text: string): void {
  if (node.title === text) return;
  node.title = text;
  node.ariaLabel = text;
}

function restoreFocus(container: HTMLElement, key: string): void {
  const target = [...container.querySelectorAll<HTMLElement>("[data-focus-key]")].find((node) => node.dataset.focusKey === key);
  if (target) target.focus({ preventScroll: true });
}

// Nodes that did not change stay attached, so focus, scroll position and a click in progress survive a poll.
export function swapChildren(container: HTMLElement, nodes: Node[]): void {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && container.contains(active) ? active.dataset.focusKey : undefined;
  const previous = [...container.childNodes];
  const next = nodes.map((node, index) => {
    const old = previous[index];
    return old?.isEqualNode(node) ? old : node;
  });
  const kept = new Set<Node>(next);
  for (const old of previous) {
    if (!kept.has(old)) old.remove();
  }
  next.forEach((node, index) => {
    const current = container.childNodes[index] ?? null;
    if (current !== node) container.insertBefore(node, current);
  });
  if (key && document.activeElement !== active) restoreFocus(container, key);
}

export interface Card<T> {
  node: HTMLElement;
  update(value: T): void;
}

export function syncCards<T extends { key: string }, C extends Card<T>>(list: HTMLElement, cards: Map<string, C>, values: T[], build: () => C): void {
  const keys = new Set(values.map((value) => value.key));
  for (const [key, card] of cards) {
    if (keys.has(key)) continue;
    card.node.remove();
    cards.delete(key);
  }
  values.forEach((value, index) => {
    const card = cards.get(value.key) ?? build();
    cards.set(value.key, card);
    card.update(value);
    const current = list.children[index] ?? null;
    if (current !== card.node) list.insertBefore(card.node, current);
  });
}

export function coverUrl(track: TrackView | null | undefined): string | null {
  return safeUrl(track?.artworkUrl, true);
}

// The picture lies over a letter or a note, which stays visible when there is none or it does not load.
export function showCover(node: HTMLElement, url: string | null, fallback = "♫"): void {
  const look = `${fallback} ${url ?? ""}`;
  if (node.dataset.look === look) return;
  node.dataset.look = look;
  node.replaceChildren(fallback, picture(url) ?? "");
}

export function buildCover(url: string | null): HTMLElement {
  const cover = element("span", "cover");
  cover.ariaHidden = "true";
  showCover(cover, url);
  return cover;
}

export function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "♪";
}

export function buildFace(listener: Listener): HTMLElement {
  const face = element("span", listener.deaf ? "avatar deafened" : "avatar", initial(listener.name));
  face.append(picture(listener.avatarUrl) ?? "");
  return face;
}

export function showFaces(node: HTMLElement, listeners: Listener[]): void {
  const faces = JSON.stringify(listeners);
  if (node.dataset.faces === faces) return;
  node.dataset.faces = faces;
  node.replaceChildren(...listeners.map(buildFace));
}

// Titles from YouTube can be very long; those get a smaller size.
const LONG_TITLE = 34;

// The words move in only when the track changes.
export function showTitle(node: HTMLElement, track: TrackView, t: Translate, url: string | null = null): void {
  const text = titleText(track.title, t);
  const look = `${url ?? ""} ${text}`;
  if (node.dataset.look === look) return;
  node.dataset.look = look;
  node.dataset.long = String(text.length > LONG_TITLE);
  const holder = url === null ? node : trackLink(url);
  splitTitle(holder, text);
  if (holder !== node) node.replaceChildren(holder);
  revealTitle(node);
}

export function trackLink(url: string, text = ""): HTMLAnchorElement {
  const link = element("a", "track-title", text);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

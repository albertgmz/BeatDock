// The panel's motion. Everything here is decoration: it reads the page, never the API, and the panel works without it.
import { element } from "./shared.js";

const COUNT_MS = 1200;
const WORD_DELAY_MS = 56;
const MAX_WORD_STEPS = 12;
const TILT_DEG = 9;
const SPARKS = 9;
const FRAME_MS = 32;

const VERTEX = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
const FRAGMENT = `precision highp float;
uniform vec2 size;
uniform float time;
uniform vec3 accent, success;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float layers(vec2 p) { return noise(p) * .6 + noise(p * 2.1 + 3.) * .28 + noise(p * 4.3) * .12; }
void main() {
  vec2 at = gl_FragCoord.xy / size;
  float x = at.x * size.x / size.y;
  float wave = layers(vec2(x * .9 + time * .09, time * .13));
  float edge = .42 + wave * .62;
  float band = smoothstep(0., .42, at.y - edge + .42) * (1. - smoothstep(0., .55, at.y - edge));
  float light = band * (.55 + .45 * layers(vec2(x * 7. + wave * 3., time * .25)));
  vec3 cool = mix(vec3(.12, .36, .95), success, smoothstep(.45, .75, layers(vec2(x * .7 - time * .06, 9.))));
  vec3 color = mix(accent, cool, smoothstep(.25, .8, layers(vec2(x * .6 + time * .05, 4.))));
  gl_FragColor = vec4(color * light, light) * .8;
}`;

const calmQuery = "(prefers-reduced-motion: reduce)";
const calm = (): boolean => window.matchMedia(calmQuery).matches;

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

export function movePill(nav: HTMLElement): void {
  const current = nav.querySelector<HTMLElement>("[aria-current]");
  if (!current) return;
  nav.style.setProperty("--l", `${current.offsetLeft}px`);
  nav.style.setProperty("--w", `${current.offsetWidth}px`);
}

// The sizes change with the language, the font and the window, and when the switch first shows.
export function followPill(nav: HTMLElement): void {
  const observer = new ResizeObserver(() => movePill(nav));
  for (const link of nav.querySelectorAll("a")) observer.observe(link);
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
  const card = event.target.closest<HTMLElement>(".fx, .room");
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
  const button = event.target.closest(".btn-primary");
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

function buildProgram(gl: WebGLRenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "p");
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}

// The theme's colours are written as #rrggbb.
function themeColor(name: string): number[] {
  const hex = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255);
}

function createPainter(canvas: HTMLCanvasElement): { recolor(): void; paint(now: number): void } | null {
  const gl = canvas.getContext("webgl");
  const program = gl && buildProgram(gl);
  if (!gl || !program) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const uniform = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name);
  const [size, time, accent, success] = [uniform("size"), uniform("time"), uniform("accent"), uniform("success")];
  return {
    recolor() {
      gl.uniform3fv(accent, themeColor("--accent"));
      gl.uniform3fv(success, themeColor("--success"));
    },
    paint(now) {
      // Half the resolution is enough for something this soft.
      const [width, height] = [canvas.clientWidth >> 1, canvas.clientHeight >> 1];
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      gl.uniform2f(size, width, height);
      gl.uniform1f(time, now / 1000 + 20);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

// Paints the lights behind the page, or one still picture for somebody who asked for less motion.
// Returns what to call after a theme change. Without WebGL the page keeps its plain background.
export function startAurora(canvas: HTMLCanvasElement): () => void {
  const painter = createPainter(canvas);
  if (!painter) return () => {};
  let frame = 0;
  let last = 0;
  const draw = (now: number): void => {
    if (now - last >= FRAME_MS) {
      last = now;
      painter.paint(now);
    }
    frame = requestAnimationFrame(draw);
  };
  const restart = (): void => {
    cancelAnimationFrame(frame);
    if (document.visibilityState !== "visible") return;
    painter.recolor();
    painter.paint(calm() ? 0 : last);
    if (!calm()) frame = requestAnimationFrame(draw);
  };
  document.addEventListener("visibilitychange", restart);
  window.addEventListener("resize", restart);
  window.matchMedia(calmQuery).addEventListener("change", restart);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", restart);
  restart();
  return restart;
}

// How the mascot moves: numbers for the shader, worked out from the time and what happens around it.
export type Mood = "music" | "sleep" | "awake";

export interface Pose {
  x: number;
  y: number;
  blink: number;
  bob: number;
  smile: number;
  tilt: number;
  talk: number;
}

export interface Motion {
  lookAt(x: number, y: number, now: number): void;
  touch(now: number): void;
  talk(ms: number, now: number): void;
  step(now: number, mood: Mood): Pose;
}

const FRAME_MS = 1000 / 60;
const MAX_STEP_MS = 100;
const WANDER_AFTER_MS = 4000;
const BLINK_MS = 200;
const HAPPY_MS = 1100;
const BEAT_MS = 520;
const MAX_DENSITY = 2;
const MAX_SIDE = 520;

export function canvasSide(cssSize: number, density: number): number {
  return Math.min(MAX_SIDE, Math.round(cssSize * Math.min(MAX_DENSITY, density)));
}

export function stillPose(mood: Mood): Pose {
  return { x: 0, y: 0, blink: mood === "sleep" ? 1 : 0, bob: 0, smile: 0, tilt: 0, talk: 0 };
}

export function createMotion(random: () => number = Math.random): Motion {
  const target = { x: 0, y: 0, seenAt: -Infinity };
  const until = { happy: 0, talk: 0 };
  const at = { x: 0, y: 0, happy: 0, groove: 0, sleepy: 0, talk: 0 };
  let blinkAt = 1500;
  let last: number | null = null;

  // share is what a frame at 60 a second covers, so the pace does not depend on how many are drawn.
  function ease(name: keyof typeof at, goal: number, share: number, frames: number): void {
    at[name] += (goal - at[name]) * (1 - (1 - share) ** frames);
  }

  function wander(now: number): void {
    if (now - target.seenAt <= WANDER_AFTER_MS) return;
    target.x = Math.sin(now / 1900) * 0.35;
    target.y = Math.sin(now / 2700) * 0.12;
  }

  function blinking(now: number): number {
    if (now > blinkAt + BLINK_MS) blinkAt = now + (random() < 0.2 ? 120 : 1800 + random() * 3200);
    const phase = (now - blinkAt) / BLINK_MS;
    return phase > 0 && phase < 1 ? Math.sin(phase * Math.PI) : 0;
  }

  function advance(now: number, mood: Mood): void {
    const frames = Math.min(MAX_STEP_MS, now - (last ?? now)) / FRAME_MS;
    last = now;
    const syllable = now < until.talk ? Math.max(0, Math.sin(now / 62) * 0.6 + Math.sin(now / 97) * 0.5) : 0;
    wander(now);
    ease("x", target.x, 0.09, frames);
    ease("y", target.y, 0.09, frames);
    ease("happy", now < until.happy ? 1 : 0, 0.15, frames);
    ease("groove", mood === "music" ? 1 : 0, 0.06, frames);
    ease("sleepy", mood === "sleep" ? 1 : 0, 0.06, frames);
    ease("talk", syllable, 0.35, frames);
  }

  return {
    lookAt(x, y, now) {
      Object.assign(target, { x, y, seenAt: now });
    },
    touch(now) {
      until.happy = now + HAPPY_MS;
    },
    talk(ms, now) {
      until.talk = now + ms;
    },
    step(now, mood) {
      advance(now, mood);
      const { x, y, happy, groove, sleepy, talk } = at;
      const beat = (now / BEAT_MS) * Math.PI;
      const nod = Math.abs(Math.sin(beat));
      // With music it closes its eyes now and then, to enjoy it.
      const enjoying = groove > 0.5 && now % 9000 > 6200 ? 1 : 0;
      return {
        x: x * (1 - sleepy) + Math.sin(beat / 2) * 0.22 * groove,
        y: y * (1 - sleepy) + (0.05 + nod * 0.2) * groove + 0.22 * sleepy,
        blink: Math.max(blinking(now), happy, sleepy, enjoying),
        smile: Math.max(happy, groove * 0.6),
        tilt: Math.sin(now / 1500) * 0.03 + Math.sin(now / 90) * 0.06 * happy + Math.sin(beat) * 0.13 * groove,
        bob: Math.sin(now / 900) * 0.025 - nod * 0.07 * groove + talk * 0.02,
        talk,
      };
    },
  };
}

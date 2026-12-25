import { describe, expect, test } from "bun:test";
import { canvasSide, createMotion, type Mood } from "./pose.js";

// Two seconds of frames, at 30 a second.
function run(mood: Mood, prepare?: (motion: ReturnType<typeof createMotion>) => void) {
  const motion = createMotion(() => 0.5);
  prepare?.(motion);
  return Array.from({ length: 60 }, (_, index) => motion.step(index * 33, mood));
}

describe("the mascot's movements", () => {
  test("asleep, its eyes are closed and it does not follow the pointer", () => {
    const last = run("sleep", (motion) => motion.lookAt(1, 0, 0)).at(-1);
    expect(last?.blink).toBeGreaterThan(0.95);
    expect(Math.abs(last?.x ?? 1)).toBeLessThan(0.05);
  });

  test("awake, it turns to the pointer and blinks now and then", () => {
    const poses = run("awake", (motion) => motion.lookAt(0.8, -0.4, 0));
    expect(poses.at(-1)?.x).toBeGreaterThan(0.7);
    expect(poses.at(-1)?.y).toBeLessThan(-0.3);
    expect(Math.max(...poses.map((pose) => pose.blink))).toBeGreaterThan(0.5);
    expect(poses.at(-1)?.blink).toBe(0);
  });

  test("with music it moves far more than without", () => {
    const span = (mood: Mood) => {
      const tilts = run(mood).slice(30).map((pose) => pose.tilt);
      return Math.max(...tilts) - Math.min(...tilts);
    };
    expect(span("music")).toBeGreaterThan(span("awake") * 3);
  });

  test("smiles when touched, and moves its mouth only while it talks", () => {
    expect(Math.max(...run("awake", (motion) => motion.touch(0)).map((pose) => pose.smile))).toBeGreaterThan(0.9);
    expect(Math.max(...run("awake").map((pose) => pose.talk))).toBe(0);
    const talking = run("awake", (motion) => motion.talk(1000, 0)).map((pose) => pose.talk);
    expect(Math.max(...talking)).toBeGreaterThan(0.3);
    expect(talking.at(-1)).toBeLessThan(0.05);
  });
});

test("the canvas has at most twice the density and 520 px", () => {
  expect(canvasSide(100, 1)).toBe(100);
  expect(canvasSide(100, 3)).toBe(200);
  expect(canvasSide(400, 2)).toBe(520);
});

import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { type SmokeTarget, smoke } from "./smoke.ts";

let server: Server<undefined> | undefined;

afterEach(async () => {
  await server?.stop(true);
});

interface Bot {
  target: SmokeTarget;
  calls: string[];
}

// The API of a bot whose player obeys every action except the ignored one.
function startBot({ ignores = "", rejects = "", queue = [] as string[] } = {}): Bot {
  const calls: string[] = [];
  let paused = false;
  let positionMs = 0;
  const actions: Record<string, (body: { query?: string; positionMs?: number }) => void> = {
    play: (body) => void queue.push(String(body.query)),
    pause: () => void (paused = true),
    resume: () => void (paused = false),
    seek: (body) => void (positionMs = body.positionMs ?? 0),
    skip: () => void queue.shift(),
    stop: () => void queue.splice(0),
  };
  const view = () => (queue[0] ? { paused, waiting: false, positionMs, track: { title: queue[0] }, queueLength: queue.length - 1 } : null);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      if (request.headers.get("authorization") !== "Bearer secret") return new Response("no", { status: 401 });
      const name = new URL(request.url).pathname.split("/").at(-1) ?? "";
      if (request.method === "GET") return Response.json({ player: view() });
      calls.push(name);
      if (name === rejects && calls.filter((made) => made === name).length === 1) return new Response("no", { status: 409 });
      if (name !== ignores) actions[name]?.((await request.json()) as object);
      return Response.json({ ok: true });
    },
  });
  return { calls, target: { url: `http://127.0.0.1:${server.port}/api/v1`, token: "secret", guildId: "1", channelId: "2", timeoutMs: 50 } };
}

describe("smoke", () => {
  test("goes through every action and leaves nothing playing", async () => {
    const { target, calls } = startBot();
    const lines: string[] = [];
    await smoke(target, (line) => lines.push(line));
    expect(calls).toEqual(["play", "play", "pause", "resume", "seek", "skip", "stop"]);
    expect(lines).toHaveLength(7);
  });

  test("fails on an action the player does not obey, and still stops the music", async () => {
    const { target, calls } = startBot({ ignores: "pause" });
    await expect(smoke(target, () => undefined)).rejects.toThrow("pause: the player never got there");
    expect(calls).toEqual(["play", "play", "pause", "stop"]);
  });

  test("a refused first play stops nothing: the bot belongs to someone else", async () => {
    const { target, calls } = startBot({ rejects: "play" });
    await expect(smoke(target, () => undefined)).rejects.toThrow("play answered 409");
    expect(calls).toEqual(["play"]);
  });

  test("a final stop that fails is tried once more", async () => {
    const { target, calls } = startBot({ rejects: "stop" });
    await expect(smoke(target, () => undefined)).rejects.toThrow("stop answered 409");
    expect(calls.slice(-2)).toEqual(["stop", "stop"]);
  });

  test("touches nothing while the bot is in use", async () => {
    const { target, calls } = startBot({ queue: ["Their song"] });
    await expect(smoke(target, () => undefined)).rejects.toThrow("already in a voice channel");
    expect(calls).toEqual([]);
  });

  test("fails with the answer of a rejected request", async () => {
    const { target } = startBot();
    await expect(smoke({ ...target, token: "wrong" }, () => undefined)).rejects.toThrow("answered 401");
  });
});

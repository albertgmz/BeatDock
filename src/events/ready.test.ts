import { afterEach, describe, expect, mock, test } from "bun:test";
import { createLavalink, type Lavalink } from "../lavalink/manager.ts";
import { type FakeLavalink, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { whenLavalinkAvailable } from "./ready.ts";

const USER = { id: "123456789012345678", username: "BeatDockTest" };

let lavalink: Lavalink | undefined;
let fake: FakeLavalink | undefined;

afterEach(async () => {
  for (const node of [...(lavalink?.manager.nodeManager.nodes.values() ?? [])]) node.destroy();
  await fake?.stop();
  lavalink = undefined;
  fake = undefined;
});

async function localLavalink(): Promise<Lavalink> {
  fake = await startFakeLavalink();
  lavalink = await createLavalink(
    { lavalink: { mode: "local", host: "127.0.0.1", port: fake.port, password: fake.password }, publicNodeHostAllowlist: [] },
    { sendToShard: () => undefined, retryDelayMs: 50 },
  );
  return lavalink;
}

function nextConnect(target: Lavalink): Promise<unknown> {
  return new Promise((resolve) => target.manager.nodeManager.once("connect", resolve));
}

describe("whenLavalinkAvailable", () => {
  test("runs at once when Lavalink is already connected", async () => {
    const target = await localLavalink();
    const connected = nextConnect(target);
    await target.start(USER);
    await connected;
    const run = mock(() => undefined);

    whenLavalinkAvailable(target, run);

    expect(run).toHaveBeenCalledTimes(1);
  });

  test("waits for the first connect when Lavalink is not up yet, and runs only once", async () => {
    const target = await localLavalink();
    const run = mock(() => undefined);

    whenLavalinkAvailable(target, run);
    expect(run).not.toHaveBeenCalled();

    const connected = nextConnect(target);
    await target.start(USER);
    await connected;
    expect(run).toHaveBeenCalledTimes(1);

    const reconnected = nextConnect(target);
    await fake?.restart();
    await reconnected;
    expect(run).toHaveBeenCalledTimes(1);
  });
});

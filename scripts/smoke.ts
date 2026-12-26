// Plays two songs on a running bot through its web API and checks what the player reports after every step.
// It cannot hear: that sound reaches the voice channel still needs a listener in Discord.
interface PlayerState {
  paused: boolean;
  waiting: boolean;
  positionMs: number;
  track: { title: string } | null;
  queueLength: number;
}

export interface SmokeTarget {
  // With /api/v1.
  url: string;
  token: string;
  guildId: string;
  channelId: string;
  timeoutMs?: number;
}

type Condition = (player: PlayerState | null) => boolean;
type Step = [name: string, body: object, until: Condition];

const SEEK_MS = 60_000;
const SONGS = ["never gonna give you up", "daft punk around the world"];

const STEPS: Step[] = [
  ["pause", {}, (player) => player?.paused === true],
  ["resume", {}, (player) => player?.paused === false],
  ["seek", { positionMs: SEEK_MS }, (player) => (player?.positionMs ?? 0) >= SEEK_MS],
  ["skip", {}, (player) => player?.queueLength === 0 && player.track !== null],
];

class Rejected extends Error {
  constructor(readonly path: string, answer: string) {
    super(`${path} answered ${answer}`);
  }
}

async function call<T>({ url, token }: SmokeTarget, path: string, body?: object): Promise<T> {
  const response = await fetch(`${url}${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Rejected(path, `${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

async function readPlayer(target: SmokeTarget): Promise<PlayerState | null> {
  return (await call<{ player: PlayerState | null }>(target, `/guilds/${target.guildId}/player`)).player;
}

async function step(target: SmokeTarget, [name, body, until]: Step): Promise<string> {
  const start = performance.now();
  await call(target, `/guilds/${target.guildId}/${name}`, body);
  const deadline = start + (target.timeoutMs ?? 15_000);
  let player = await readPlayer(target);
  while (!until(player)) {
    if (performance.now() > deadline) throw new Error(`${name}: the player never got there: ${JSON.stringify(player)}`);
    await Bun.sleep(100);
    player = await readPlayer(target);
  }
  const held = player?.waiting ? ", held: nobody is listening" : "";
  return `${name} ok, ${Math.round(performance.now() - start)} ms (${player?.track?.title ?? "nothing playing"}${held})`;
}

export async function smoke(target: SmokeTarget, log: (line: string) => void): Promise<void> {
  if (await readPlayer(target)) throw new Error("The bot is already in a voice channel of that server; nothing was touched.");
  let playing = false;
  try {
    for (const [queued, query] of SONGS.entries()) {
      const until: Condition = (player) => player !== null && player.track !== null && player.queueLength === queued;
      log(await step(target, ["play", { query, channelId: target.channelId }, until]));
      playing = true;
    }
    for (const next of STEPS) log(await step(target, next));
    log(await step(target, ["stop", {}, (player) => !player?.track]));
  } catch (error) {
    // A refused first play started nothing, so whatever plays now belongs to someone else.
    const refused = !playing && error instanceof Rejected && error.path.endsWith("/play");
    // Best effort: the first error is the one to report.
    if (!refused) await call(target, `/guilds/${target.guildId}/stop`, {}).catch(() => undefined);
    throw error;
  }
}

async function main([guildId, channelId]: string[]): Promise<number> {
  const token = process.env.API_TOKEN;
  if (!guildId || !channelId || !token) {
    console.error("Usage: API_TOKEN=... [API_URL=http://127.0.0.1:38417] bun run smoke <guild id> <voice channel id>");
    return 1;
  }
  const url = `${process.env.API_URL ?? "http://127.0.0.1:38417"}/api/v1`;
  try {
    await smoke({ url, token, guildId, channelId }, console.log);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2)));

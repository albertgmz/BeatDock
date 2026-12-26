import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { type Channel, ChannelType, type ClientUser } from "discord.js";
import type { TrackStartEvent } from "lavalink-client";
import pkg from "../../package.json";
import { openDatabase } from "../db.ts";
import { showVoiceStatus } from "../discord/voiceStatus.ts";
import { clearEmptyChannelTimer, hasEmptyChannelTimer } from "../events/voiceStateUpdate.ts";
import { openHistoryStore, type PlayedTrack } from "../history/store.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type PlayerHarness, startPlayerHarness, VOICE, waitUntil } from "../testing/playerHarness.ts";
import type { ApiChannel, ApiGuild, ApiMember, ApiVoiceChannel } from "./context.ts";
import { type ApiContext, type ApiServer, startApi } from "./server.ts";

const TOKEN = "t".repeat(32);
const OTHER_GUILD = "999999999999999999";
const PLAYLIST_URL = "http://93.184.216.34/playlist";
const ICON = "https://cdn.discordapp.com/icons/111111111111111111/a.png";
const OTHER_VOICE = "222222222222222223";
const LOUNGE = "555555555555555551";
const GENERAL = "555555555555555552";
const FULL = "555555555555555553";
const MUTED = "555555555555555554";
const HIDDEN = "555555555555555555";
const TEXT = "555555555555555556";

interface VoiceOptions extends Partial<Pick<ApiVoiceChannel, "viewable" | "joinable" | "speakable" | "full">> {
  name: string;
  position: number;
  category?: number;
  listeners?: number;
  deafened?: number;
}

function member(id: string, { bot = false, deaf = false } = {}): ApiMember {
  return {
    id,
    displayName: `Name ${id}`,
    user: { bot },
    voice: { deaf },
    displayAvatarURL: ({ size, forceStatic }) => `https://cdn.discordapp.com/${id}.${forceStatic ? "webp" : "gif"}?size=${size}`,
  };
}

// A voice channel with `listeners` people in it, the first `deafened` of them deafened, plus one bot that must not count.
const BOT_ID = "123456789012345678";

function voiceChannel(id: string, { name, position, category, listeners = 0, deafened = 0, ...flags }: VoiceOptions): ApiVoiceChannel {
  const people = Array.from({ length: listeners }, (_, index) => member(`p${index}`, { deaf: index < deafened }));
  return {
    type: ChannelType.GuildVoice,
    id,
    name,
    rawPosition: position,
    parent: category === undefined ? null : { rawPosition: category },
    viewable: true,
    joinable: true,
    speakable: true,
    full: false,
    ...flags,
    members: new Map([...people, member(BOT_ID, { bot: true })].map((item) => [item.id, item])),
  };
}

const channelMap = (channels: ApiChannel[]): Map<string, ApiChannel> => new Map(channels.map((channel) => [channel.id, channel]));

// The idle guild's channels, deliberately out of order: the uncategorized Lounge comes first in Discord.
function idleChannels(): Map<string, ApiChannel> {
  return channelMap([
    voiceChannel(GENERAL, { name: "General", position: 0, category: 1, listeners: 3 }),
    { type: ChannelType.GuildText, id: TEXT },
    voiceChannel(FULL, { name: "Full", position: 1, category: 1, listeners: 2, joinable: false, full: true }),
    voiceChannel(MUTED, { name: "Muted", position: 2, category: 1, speakable: false }),
    voiceChannel(HIDDEN, { name: "Hidden", position: 3, category: 1, viewable: false, joinable: false }),
    voiceChannel(LOUNGE, { name: "Lounge", position: 5 }),
  ]);
}

let harness: PlayerHarness | undefined;
let api: ApiServer | undefined;

afterEach(async () => {
  await api?.stop();
  await harness?.close();
  api = undefined;
  harness = undefined;
  // The empty-channel timers live in their module, across tests.
  for (const guildId of [GUILD, OTHER_GUILD]) clearEmptyChannelTimer(guildId);
});

// Only the fields these tests read.
interface Operation {
  parameters: unknown;
  requestBody: { content: Record<string, { schema: unknown }> };
}

interface ApiBody {
  error: { code: string };
  code: string;
  tracks: { title: string }[];
  player: { track: object };
  channels: object[];
  openapi: string;
  components: { securitySchemes: { bearer: unknown } };
  paths: Record<string, Record<string, Operation>>;
}

interface SetupOptions {
  titles?: string[];
  available?: boolean;
  now?: () => number;
}

// Only the guild with a player has a player message; a new one is posted in the channel it names.
function fakePlayerMessages(updates: string[], sent: string[]): ApiContext["playerMessages"] {
  return {
    has: (guildId) => guildId === GUILD,
    update: (guildId) => {
      updates.push(guildId);
      return Promise.resolve();
    },
    send: (channel) => {
      sent.push(channel.id);
      return Promise.resolve(undefined);
    },
    sendToPlayerChannel: () => Promise.resolve(),
    delete: () => Promise.resolve(),
  };
}

function fakeClient(): ApiContext["client"] {
  const music = channelMap([voiceChannel(VOICE, { name: "Music", position: 0, listeners: 1 }), voiceChannel(OTHER_VOICE, { name: "Other", position: 1 })]);
  // Discord knows p0 and p1, and nobody else.
  const members = {
    fetch: (id: string) => (["p0", "p1"].includes(id) ? Promise.resolve(member(id)) : Promise.reject(new Error("Unknown Member"))),
  };
  const guild = { id: GUILD, name: "Test guild", memberCount: 12, iconURL: () => ICON, channels: { cache: music }, members };
  const idleGuild = { id: OTHER_GUILD, name: "Idle guild", memberCount: 3, iconURL: () => null, channels: { cache: idleChannels() }, members };
  return {
    guilds: { cache: new Map<string, ApiGuild>([[GUILD, guild], [OTHER_GUILD, idleGuild]]) },
    channels: { fetch: (id) => Promise.resolve({ id, isSendable: () => true } as unknown as Channel) },
    user: { id: BOT_ID } as unknown as ClientUser,
    uptime: 5000,
    ws: { ping: 20 },
  };
}

async function setup({ titles = ["One", "Two", "Three"], available = true, now }: SetupOptions = {}) {
  const started = await startPlayerHarness(titles);
  harness = started;
  const db = openDatabase(":memory:");
  const history = openHistoryStore(db);
  const messageUpdates: string[] = [];
  const messagesSent: string[] = [];
  const gateway: unknown[] = [];
  started.ctx.lavalink.manager.options.sendToShard = (_guildId, payload) => void gateway.push(payload);
  const ctx: ApiContext = {
    ...started.ctx,
    lavalink: { manager: started.ctx.lavalink.manager, isAvailable: () => available },
    config: {
      token: "discord-token-secret",
      defaultLanguage: "en",
      defaultVolume: 80,
      autoplayTargetCount: 2,
      emptyChannelDestroyMs: 60_000,
      lavalink: { mode: "local", host: "lavalink", port: 2333, password: "youshallnotpass" },
      publicNodeHostAllowlist: [],
    },
    history,
    potRefresher: { status: () => undefined },
    playerMessages: fakePlayerMessages(messageUpdates, messagesSent),
    client: fakeClient(),
  };
  const server = startApi(ctx, { token: TOKEN, host: "127.0.0.1", port: 0 }, now);
  if (!server) throw new Error("API did not start");
  api = server;
  const call = async (path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) => {
    const { method = "GET", body, token = TOKEN } = init;
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, body: (await response.json().catch(() => ({}))) as ApiBody };
  };
  const act = (action: string, body?: unknown) => call(`/api/v1/guilds/${GUILD}/${action}`, { method: "POST", body });
  return { ...started, ctx, call, act, history, messageUpdates, messagesSent, gateway, server };
}

describe("authentication", () => {
  test("a wrong, missing or query-string token is refused", async () => {
    const { call } = await setup();
    expect((await call("/api/v1/guilds", { token: "x".repeat(32) })).status).toBe(401);
    expect((await call("/api/v1/guilds", { token: null })).status).toBe(401);
    expect((await call(`/api/v1/guilds?token=${TOKEN}`, { token: null })).status).toBe(401);
    expect((await call("/api/v1/openapi.json", { token: null })).status).toBe(401);
  });

  test("repeated failures lock the address out, even with the right token, until the lockout ends", async () => {
    let time = 1_000_000;
    const { call } = await setup({ now: () => time });
    for (let i = 0; i < 5; i++) expect((await call("/api/v1/guilds", { token: "bad" })).status).toBe(401);
    const locked = await call("/api/v1/guilds");
    expect(locked.status).toBe(429);
    expect(locked.headers.get("retry-after")).toBe("300");
    time += 300_000;
    expect((await call("/api/v1/guilds")).status).toBe(200);
  });

  test("old failures do not add up to a lockout", async () => {
    let time = 1_000_000;
    const { call } = await setup({ now: () => time });
    for (let i = 0; i < 4; i++) await call("/api/v1/guilds", { token: "bad" });
    time += 61_000;
    await call("/api/v1/guilds", { token: "bad" });
    expect((await call("/api/v1/guilds")).status).toBe(200);
  });
});

describe("startApi", () => {
  test("refuses a token shorter than 32 characters", async () => {
    const { ctx } = await setup();
    expect(startApi(ctx, { token: "short", host: "127.0.0.1", port: 0 })).toBeNull();
  });

  test("a port in use is reported, not thrown", async () => {
    const { ctx, server } = await setup();
    expect(startApi(ctx, { token: TOKEN, host: "127.0.0.1", port: server.port })).toBeNull();
  });
});

describe("reads", () => {
  test("lists guilds, with their icon and the bot's voice channel", async () => {
    const { call } = await setup();
    expect<unknown>((await call("/api/v1/guilds")).body).toEqual({
      guilds: [
        { id: GUILD, name: "Test guild", iconUrl: ICON, playing: true, voiceChannelId: VOICE },
        { id: OTHER_GUILD, name: "Idle guild", iconUrl: null, playing: false, voiceChannelId: null },
      ],
    });
  });
});

describe("voice channels", () => {
  test("lists the voice channels the bot can see, in Discord's order, with who listens and where it can play", async () => {
    const { call } = await setup();
    expect<unknown>((await call(`/api/v1/guilds/${OTHER_GUILD}/channels`)).body).toEqual({
      channels: [
        { id: LOUNGE, name: "Lounge", listeners: 0, full: false, joinable: true },
        { id: GENERAL, name: "General", listeners: 3, full: false, joinable: true },
        { id: FULL, name: "Full", listeners: 2, full: true, joinable: false },
        { id: MUTED, name: "Muted", listeners: 0, full: false, joinable: false },
      ],
    });
  });

  test("the bot's own channel stays playable when it fills up", async () => {
    const { call, ctx } = await setup();
    const cache = ctx.client.guilds.cache.get(GUILD)?.channels.cache as Map<string, ApiChannel>;
    cache.set(VOICE, voiceChannel(VOICE, { name: "Music", position: 0, listeners: 9, joinable: false, full: true }));
    expect<unknown>((await call(`/api/v1/guilds/${GUILD}/channels`)).body).toEqual({
      channels: [
        { id: VOICE, name: "Music", listeners: 9, full: true, joinable: true },
        { id: OTHER_VOICE, name: "Other", listeners: 0, full: false, joinable: true },
      ],
    });
  });
});

describe("reads", () => {
  test("shows the player and the queue", async () => {
    const { call } = await setup();
    const { player } = (await call(`/api/v1/guilds/${GUILD}/player`)).body;
    expect(player).toMatchObject({ voiceChannelId: VOICE, playing: true, paused: false, loop: "off", autoplay: false, queueLength: 2 });
    expect(player.track).toMatchObject({ title: "One", author: "Fake Artist", artworkUrl: null, durationMs: 180000 });
    const queue = (await call(`/api/v1/guilds/${GUILD}/queue`)).body;
    expect(queue.tracks.map((track) => track.title)).toEqual(["Two", "Three"]);
  });

  test("tracks carry their artwork", async () => {
    const { call, player } = await setup();
    const [next] = player.queue.tracks;
    if (!next) throw new Error("no queued track");
    next.info.artworkUrl = "https://i.ytimg.com/two.jpg";
    const { tracks } = (await call(`/api/v1/guilds/${GUILD}/queue`)).body;
    expect(tracks).toMatchObject([{ artworkUrl: "https://i.ytimg.com/two.jpg" }, { artworkUrl: null }]);
  });

  test("a guild without a player has a null player and an empty queue", async () => {
    const { call } = await setup();
    expect<unknown>((await call(`/api/v1/guilds/${OTHER_GUILD}/player`)).body).toEqual({ player: null });
    expect<unknown>((await call(`/api/v1/guilds/${OTHER_GUILD}/queue`)).body).toEqual({ tracks: [] });
  });

  test("lists only the last 50 tracks of a longer history", async () => {
    const { call, history } = await setup();
    for (let i = 1; i <= 60; i++) {
      history.record({ guildId: GUILD, title: `Song ${i}`, author: "A", uri: null, source: null, durationMs: 1, requesterId: null, autoplay: false, playedAt: i });
    }
    const { tracks } = (await call(`/api/v1/guilds/${GUILD}/history`)).body;
    expect(tracks).toHaveLength(50);
    expect(tracks[0]?.title).toBe("Song 60");
  });

  test("lists the guild's history", async () => {
    const { call, history } = await setup();
    history.record({ guildId: GUILD, title: "Old", author: "A", uri: null, source: "youtube", durationMs: 1, requesterId: null, autoplay: false, playedAt: 5 });
    const { tracks } = (await call(`/api/v1/guilds/${GUILD}/history`)).body;
    expect(tracks).toMatchObject([{ title: "Old", playedAt: 5 }]);
  });

  test("status reports bot and Lavalink without secrets", async () => {
    const { call } = await setup();
    const { body } = await call("/api/v1/status");
    expect(body).toMatchObject({ guilds: 2, pingMs: 20, lavalink: { mode: "local", connected: true } });
    expect(JSON.stringify(body)).not.toContain("youshallnotpass");
    expect(JSON.stringify(body)).not.toContain("discord-token-secret");
  });

  test("unknown guilds, unknown paths and wrong methods", async () => {
    const { call } = await setup();
    const unknown = await call("/api/v1/guilds/123/player");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("UNKNOWN_GUILD");
    expect((await call("/api/v1/nope")).status).toBe(404);
    expect((await call("/api/v1/guilds", { method: "POST" })).status).toBe(405);
    expect((await call(`/api/v1/guilds/${GUILD}/skip`)).status).toBe(405);
  });
});

const setMusicChannel = (ctx: ApiContext, options: Partial<VoiceOptions>): void => {
  const cache = ctx.client.guilds.cache.get(GUILD)?.channels.cache as Map<string, ApiChannel>;
  cache.set(VOICE, voiceChannel(VOICE, { name: "Music", position: 0, ...options }));
};

describe("live", () => {
  test("shows one room per server with a current track, with the people in the channel but no bots", async () => {
    const { call, ctx } = await setup();
    setMusicChannel(ctx, { listeners: 2, deafened: 1 });
    const { body } = await call("/api/v1/live");
    const { player } = (await call(`/api/v1/guilds/${GUILD}/player`)).body;
    expect<unknown>(body).toEqual({
      rooms: [
        {
          guildId: GUILD,
          guildName: "Test guild",
          channelId: VOICE,
          channelName: "Music",
          player: { ...player, positionMs: expect.any(Number) as number },
          listeners: [
            { id: "p0", name: "Name p0", avatarUrl: "https://cdn.discordapp.com/p0.webp?size=64", deaf: true },
            { id: "p1", name: "Name p1", avatarUrl: "https://cdn.discordapp.com/p1.webp?size=64", deaf: false },
          ],
        },
      ],
    });
  });

  test("a paused player keeps its room, and one without a track has none", async () => {
    const { act, call, player } = await setup();
    await act("pause");
    expect<unknown>((await call("/api/v1/live")).body).toMatchObject({ rooms: [{ guildId: GUILD, player: { paused: true, track: { title: "One" } } }] });
    player.queue.current = null;
    expect<unknown>((await call("/api/v1/live")).body).toEqual({ rooms: [] });
  });

  test("a room in a channel the bot does not know has no channel name and no listeners", async () => {
    const { call, ctx } = await setup();
    (ctx.client.guilds.cache.get(GUILD)?.channels.cache as Map<string, ApiChannel>).delete(VOICE);
    expect<unknown>((await call("/api/v1/live")).body).toMatchObject({ rooms: [{ channelId: VOICE, channelName: null, listeners: [] }] });
  });

  test("a track waits, with its position held, while the bot is alone in the channel", async () => {
    const { act, call, ctx, player } = await setup();
    const view = async () => (await call(`/api/v1/guilds/${GUILD}/player`)).body.player;
    setMusicChannel(ctx, { listeners: 0 });
    player.lastPosition = 7000;
    player.lastPositionChange = Date.now() - 2000;
    expect<unknown>(await view()).toMatchObject({ waiting: true, positionMs: 7000 });
    setMusicChannel(ctx, { listeners: 1 });
    expect<unknown>(await view()).toMatchObject({ waiting: false });
    setMusicChannel(ctx, { listeners: 0 });
    await act("pause");
    expect<unknown>(await view()).toMatchObject({ waiting: false });
  });

  test("a stage channel has its name and listeners", async () => {
    const { call, ctx } = await setup();
    const cache = ctx.client.guilds.cache.get(GUILD)?.channels.cache as Map<string, ApiChannel>;
    cache.set(VOICE, { type: ChannelType.GuildStageVoice, id: VOICE, name: "Music", members: new Map([["p0", member("p0")]]) });
    expect<unknown>((await call("/api/v1/live")).body).toMatchObject({ rooms: [{ channelName: "Music", listeners: [{ id: "p0" }] }] });
  });

  test("needs the token", async () => {
    const { call } = await setup();
    expect((await call("/api/v1/live", { token: null })).status).toBe(401);
  });
});

const person = (id: string, deaf = false) => ({ id, name: `Name ${id}`, avatarUrl: `https://cdn.discordapp.com/${id}.webp?size=64`, deaf });

describe("channels of every server", () => {
  test("lists each server with the voice channels the bot can see, in Discord's order, and the people in them but no bots", async () => {
    const { call, ctx } = await setup();
    setMusicChannel(ctx, { listeners: 2, deafened: 1, joinable: false, full: true });
    expect<unknown>((await call("/api/v1/channels")).body).toEqual({
      servers: [
        {
          guildId: GUILD,
          guildName: "Test guild",
          iconUrl: ICON,
          members: 12,
          playerChannelId: VOICE,
          channels: [
            { id: VOICE, name: "Music", listeners: 2, full: true, joinable: true, people: [person("p0", true), person("p1")] },
            { id: OTHER_VOICE, name: "Other", listeners: 0, full: false, joinable: true, people: [] },
          ],
        },
        {
          guildId: OTHER_GUILD,
          guildName: "Idle guild",
          iconUrl: null,
          members: 3,
          playerChannelId: null,
          channels: [
            { id: LOUNGE, name: "Lounge", listeners: 0, full: false, joinable: true, people: [] },
            { id: GENERAL, name: "General", listeners: 3, full: false, joinable: true, people: [person("p0"), person("p1"), person("p2")] },
            { id: FULL, name: "Full", listeners: 2, full: true, joinable: false, people: [person("p0"), person("p1")] },
            { id: MUTED, name: "Muted", listeners: 0, full: false, joinable: false, people: [] },
          ],
        },
      ],
    });
  });
});

const DAY = 86_400_000;
const played = (guildId: string, title: string, requesterId: string | null, daysAgo = 0): PlayedTrack => ({
  guildId,
  title,
  author: "Artist",
  uri: `https://x.test/${title}`,
  source: "youtube",
  durationMs: 1000,
  requesterId,
  autoplay: requesterId === null,
  playedAt: Date.now() - daysAgo * DAY,
});

describe("stats", () => {
  test("cover a guild's last 30 days, with a null name and avatar for somebody Discord does not know", async () => {
    const { call, history } = await setup();
    for (const entry of [played(GUILD, "A", "p0"), played(GUILD, "A", "p0", 29), played(GUILD, "B", "gone"), played(GUILD, "C", null)]) history.record(entry);
    history.record(played(GUILD, "Old", "p1", 31));
    history.record(played(OTHER_GUILD, "Elsewhere", "p1"));
    const before = Date.now();
    const { status, body } = await call(`/api/v1/guilds/${GUILD}/stats`);
    expect(status).toBe(200);
    const stats = body as unknown as { since: number; hours: { start: number; plays: number }[] };
    expect(stats).toMatchObject({
      plays: 4,
      durationMs: 4000,
      artists: [{ author: "Artist", plays: 4 }],
      sources: [{ source: "youtube", plays: 4 }],
      requesters: [
        { id: "p0", name: "Name p0", avatarUrl: "https://cdn.discordapp.com/p0.webp?size=64", plays: 2 },
        { id: "gone", name: null, avatarUrl: null, plays: 1 },
      ],
    });
    expect(Object.keys(stats).sort()).toEqual(["artists", "durationMs", "hours", "plays", "requesters", "since", "sources", "tracks"]);
    expect<unknown>(body.tracks[0]).toEqual({ title: "A", author: "Artist", uri: "https://x.test/A", plays: 2 });
    expect(stats.since).toBeGreaterThanOrEqual(before - 30 * DAY);
    expect(stats.since).toBeLessThanOrEqual(Date.now() - 30 * DAY);
    expect(stats.hours.every((hour) => hour.start % 3_600_000 === 0)).toBe(true);
  });

  test("the global ones add up every server and name nobody", async () => {
    const { call, history } = await setup();
    history.record(played(GUILD, "A", "p0"));
    history.record(played(OTHER_GUILD, "A", "p1"));
    expect<unknown>((await call("/api/v1/stats")).body).toMatchObject({ plays: 2, tracks: [{ title: "A", plays: 2 }], requesters: [] });
  });

  test("an unknown guild is a 404", async () => {
    const { call } = await setup();
    expect((await call("/api/v1/guilds/123/stats")).status).toBe(404);
  });

  test("the new reads need the token", async () => {
    const { call } = await setup();
    for (const path of ["/stats", `/guilds/${GUILD}/stats`, "/channels"]) expect((await call(`/api/v1${path}`, { token: null })).status).toBe(401);
  });
});

describe("stats of a busy bot", () => {
  test("the bot, which asks for what the panel queues, is not in the list of people", async () => {
    const { call, ctx, history } = await setup();
    history.record(played(GUILD, "A", ctx.client.user?.id ?? "no bot"));
    history.record(played(GUILD, "B", "p0"));
    expect((await call(`/api/v1/guilds/${GUILD}/stats`)).body).toMatchObject({ plays: 2, requesters: [{ id: "p0", plays: 1 }] });
  });

  test("are added up once a minute, each server apart", async () => {
    const { call, history } = await setup();
    const plays = async (path: string): Promise<unknown> => ((await call(`/api/v1${path}`)).body as unknown as { plays: number }).plays;
    history.record(played(GUILD, "A", "p0"));
    expect([await plays("/stats"), await plays(`/guilds/${GUILD}/stats`)]).toEqual([1, 1]);
    history.record(played(GUILD, "B", "p0"));
    expect([await plays("/stats"), await plays(`/guilds/${GUILD}/stats`), await plays(`/guilds/${OTHER_GUILD}/stats`)]).toEqual([1, 1, 0]);
    setSystemTime(Date.now() + 61_000);
    try {
      expect([await plays("/stats"), await plays(`/guilds/${GUILD}/stats`)]).toEqual([2, 2]);
    } finally {
      setSystemTime();
    }
  });
});

describe("actions", () => {
  test("pause and resume, refusing a repeat", async () => {
    const { act, player } = await setup();
    expect<unknown>((await act("pause")).body).toEqual({ ok: true, code: "PAUSED", message: "⏸️ Paused" });
    expect(player.paused).toBe(true);
    const again = await act("pause");
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ALREADY_PAUSED");
    expect((await act("resume")).body.code).toBe("RESUMED");
    expect(player.paused).toBe(false);
  });

  test("skip and back", async () => {
    const { act, player, fake } = await setup();
    expect((await act("skip")).status).toBe(200);
    await waitUntil(() => player.queue.current?.info.title === "Two");
    fake.sendEvent({ op: "event", type: "TrackStartEvent", guildId: GUILD, track: fake.players.get(GUILD)?.track });
    await waitUntil(() => player.queue.previous.length > 0);
    expect((await act("back")).body.code).toBe("PLAYING_PREVIOUS");
    await waitUntil(() => player.queue.current?.info.title === "One");
  });

  test("shuffle, loop and volume", async () => {
    const { act, player } = await setup();
    expect((await act("shuffle")).body.code).toBe("QUEUE_SHUFFLED");
    expect((await act("loop", { mode: "queue" })).body.code).toBe("LOOP_QUEUE_ENABLED");
    expect(player.repeatMode).toBe("queue");
    expect((await act("volume", { level: 0 })).body.code).toBe("VOLUME_SET");
    expect(player.volume).toBe(0);
  });

  test("stop ends the player", async () => {
    const { act, ctx } = await setup();
    expect((await act("stop")).body.code).toBe("STOPPED_PLAYBACK");
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeUndefined();
  });

  test("stop keeps a 24/7 guild's bot in voice", async () => {
    const { act, ctx } = await setup();
    ctx.settings.get = () => ({ alwaysOn: true, voiceChannelId: VOICE, textChannelId: null });
    await act("stop");
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeDefined();
  });

  test("without a player every action is refused", async () => {
    const { call } = await setup();
    for (const action of ["pause", "resume", "skip", "back", "stop", "shuffle"]) {
      const response = await call(`/api/v1/guilds/${OTHER_GUILD}/${action}`, { method: "POST" });
      expect(response.body.error.code).toBe("NOTHING_PLAYING");
      expect(response.status).toBe(409);
    }
  });

  test("says when Lavalink is down instead of acting", async () => {
    const { act, player } = await setup({ available: false });
    for (const action of ["pause", "stop", "shuffle"]) {
      const response = await act(action);
      expect([response.status, response.body.error.code]).toEqual([503, "LAVALINK_UNAVAILABLE"]);
    }
    expect(player.paused).toBe(false);
  });
});

describe("actions", () => {
  test("seek moves the current track", async () => {
    const { act, player } = await setup();
    expect((await act("seek", { positionMs: 90_000 })).body.code).toBe("SEEKED");
    expect(player.lastPosition).toBe(90_000);
  });

  test("seek with a track leaves another one alone", async () => {
    const { act, player } = await setup();
    const trackUri = player.queue.current?.info.uri;
    expect((await act("seek", { positionMs: 90_000, trackUri })).body.code).toBe("SEEKED");
    const refused = await act("seek", { positionMs: 5000, trackUri: "https://example.com/before" });
    expect([refused.status, refused.body.error.code]).toEqual([409, "SEEK_TRACK_CHANGED"]);
    expect(player.lastPosition).toBe(90_000);
  });

  test("radio queues the current track's mix, within the autoplay size", async () => {
    const { act, fake, player } = await setup();
    const mix = ["Mix One", "Mix Two", "Mix Three"].map((title) => fakeTrack(title));
    fake.addPlaylist("https://www.youtube.com/watch?v=one&list=RDone", "Mix", mix);
    expect((await act("radio")).body).toMatchObject({ ok: true, code: "RADIO_STARTED" });
    expect(player.queue.tracks.map((track) => track.info.title)).toEqual(["Two", "Three", "Mix One", "Mix Two"]);
  });

  test("invalid bodies are rejected", async () => {
    const { act } = await setup();
    const cases: [string, unknown][] = [
      ["volume", undefined],
      ["volume", { level: 101 }],
      ["volume", { level: -1 }],
      ["volume", { level: 1.5 }],
      ["volume", { level: "50" }],
      ["volume", { level: 50, extra: 1 }],
      ["seek", undefined],
      ["seek", { positionMs: -1 }],
      ["seek", { positionMs: 1.5 }],
      ["seek", { positionMs: 1, trackUri: 5 }],
      ["loop", { mode: "all" }],
      ["play", {}],
      ["play", { query: "" }],
      ["play", { query: "a".repeat(501) }],
      ["play", { query: "a", next: "yes" }],
      ["play", { query: "a", channelId: "" }],
      ["play", { query: "a", channelId: 5 }],
      ["play", { query: "a", channelId: "1".repeat(33) }],
      ["autoplay", undefined],
      ["autoplay", { enabled: "yes" }],
      ["jump", {}],
      ["jump", { index: -1 }],
      ["jump", { index: 0.5 }],
      ["jump", { index: 1_000_001 }],
      ["play", "not json"],
      ["play", "[]"],
    ];
    for (const [action, body] of cases) {
      const response = await act(action, body);
      expect([action, body, response.status]).toEqual([action, body, 400]);
      expect(response.body.error.code).toBe("INVALID_BODY");
    }
    expect((await act("play", { query: "a".repeat(20_000) })).status).toBe(413);
  });
});

describe("play", () => {
  test("queues a search result, next in line when asked, and refreshes the player message", async () => {
    const { act, player, messageUpdates } = await setup();
    const response = await act("play", { query: "Fake Artist", next: true });
    expect(response.body).toMatchObject({ ok: true, code: "SONG_ADDED_NEXT", queued: 1 });
    expect(player.queue.tracks).toHaveLength(3);
    expect(player.queue.tracks[0]?.info.title).toBe("One");
    expect(messageUpdates).toContain(GUILD);
  });

  test("caps a playlist at 100 tracks", async () => {
    const { act, player, fake } = await setup();
    fake.addPlaylist(PLAYLIST_URL, "Big", Array.from({ length: 150 }, (_, i) => fakeTrack(`P${i}`)));
    const response = await act("play", { query: PLAYLIST_URL });
    expect(response.body).toMatchObject({ code: "PLAYLIST_ADDED", queued: 100 });
    expect(player.queue.tracks).toHaveLength(102);
  });

  test("refuses an SSRF query", async () => {
    const { act } = await setup();
    const response = await act("play", { query: "http://127.0.0.1:2333/x" });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("QUERY_NOT_ALLOWED");
  });

  test("needs a player, Lavalink and a result", async () => {
    const { act, call } = await setup();
    const idle = await call(`/api/v1/guilds/${OTHER_GUILD}/play`, { method: "POST", body: { query: "x" } });
    expect([idle.status, idle.body.error.code]).toEqual([409, "NO_PLAYER"]);
    const nothing = await act("play", { query: "zzz" });
    expect([nothing.status, nothing.body.error.code]).toEqual([409, "NO_RESULTS"]);
  });

  test("says when Lavalink is down", async () => {
    const { act } = await setup({ available: false });
    const response = await act("play", { query: "Fake Artist" });
    expect([response.status, response.body.error.code]).toEqual([503, "LAVALINK_UNAVAILABLE"]);
  });
});

const playIdle = (call: Awaited<ReturnType<typeof setup>>["call"], body: object) =>
  call(`/api/v1/guilds/${OTHER_GUILD}/play`, { method: "POST", body });

describe("play in a voice channel", () => {
  test("a bot outside voice joins the named channel, plays, and posts the player message in that channel's chat", async () => {
    const { call, ctx, gateway, messagesSent } = await setup();
    const response = await playIdle(call, { query: "Two", channelId: GENERAL });
    expect(response.body).toMatchObject({ ok: true, code: "SONG_ADDED", queued: 1 });
    const player = ctx.lavalink.manager.getPlayer(OTHER_GUILD);
    expect(player).toMatchObject({ voiceChannelId: GENERAL, textChannelId: GENERAL, volume: 80 });
    expect(player?.queue.current?.info.title).toBe("Two");
    expect(gateway).toEqual([{ op: 4, d: { guild_id: OTHER_GUILD, channel_id: GENERAL, self_mute: false, self_deaf: true } }]);
    expect(messagesSent).toEqual([GENERAL]);
  });

  test("nothing found: the bot never joins and no player is left behind", async () => {
    const { call, ctx, gateway } = await setup();
    const response = await playIdle(call, { query: "zzz", channelId: GENERAL });
    expect([response.status, response.body.error.code]).toEqual([409, "NO_RESULTS"]);
    expect(ctx.lavalink.manager.getPlayer(OTHER_GUILD)).toBeUndefined();
    expect(gateway).toEqual([]);
  });

  test("refuses a channel it cannot see, use or speak in, and joins nothing", async () => {
    const { call, ctx, gateway } = await setup();
    const cases: [string, number, string][] = [
      ["123", 404, "UNKNOWN_CHANNEL"],
      [TEXT, 404, "UNKNOWN_CHANNEL"],
      [HIDDEN, 404, "UNKNOWN_CHANNEL"],
      [VOICE, 404, "UNKNOWN_CHANNEL"],
      [FULL, 409, "CHANNEL_NOT_JOINABLE"],
      [MUTED, 409, "CHANNEL_NOT_JOINABLE"],
    ];
    for (const [channelId, status, code] of cases) {
      const response = await playIdle(call, { query: "Two", channelId });
      expect([channelId, response.status, response.body.error.code]).toEqual([channelId, status, code]);
    }
    expect(ctx.lavalink.manager.getPlayer(OTHER_GUILD)).toBeUndefined();
    expect(gateway).toEqual([]);
  });

  test("a bot already in voice is never moved: its own channel adds, another one is refused", async () => {
    const { act, player } = await setup();
    const elsewhere = await act("play", { query: "Two", channelId: OTHER_VOICE });
    expect([elsewhere.status, elsewhere.body.error.code]).toEqual([409, "OTHER_VOICE_CHANNEL"]);
    expect(player.voiceChannelId).toBe(VOICE);
    expect((await act("play", { query: "Two", channelId: VOICE })).body).toMatchObject({ ok: true, code: "SONG_ADDED" });
    expect(player.queue.tracks).toHaveLength(3);
  });

  test("without Lavalink nothing is created", async () => {
    const { call, ctx } = await setup({ available: false });
    const response = await playIdle(call, { query: "Two", channelId: GENERAL });
    expect([response.status, response.body.error.code]).toEqual([503, "LAVALINK_UNAVAILABLE"]);
    expect(ctx.lavalink.manager.getPlayer(OTHER_GUILD)).toBeUndefined();
  });
});

describe("play side effects", () => {
  test("a song asked for right after a stop plays, however slowly Discord clears the voice channel status", async () => {
    const { act, ctx, player } = await setup();
    const statuses: unknown[] = [];
    showVoiceStatus(ctx.lavalink.manager, {
      put: (_path, { body }) => {
        statuses.push(body.status);
        return new Promise(() => undefined);
      },
    });
    ctx.lavalink.manager.emit("playerCreate", player);
    ctx.lavalink.manager.emit("trackStart", player, player.queue.current, {} as TrackStartEvent);
    const stopping = act("stop");
    await waitUntil(() => statuses.at(-1) === null);
    const response = await act("play", { query: "Two", channelId: VOICE });
    expect(response.body).toMatchObject({ ok: true, code: "SONG_ADDED" });
    await stopping;
    expect(ctx.lavalink.manager.getPlayer(GUILD)?.queue.current?.info.title).toBe("Two");
  });

  test("an empty channel starts the empty-channel timer, as when everyone leaves", async () => {
    const { call } = await setup();
    expect((await playIdle(call, { query: "Two", channelId: LOUNGE })).status).toBe(200);
    expect(hasEmptyChannelTimer(OTHER_GUILD)).toBe(true);
  });

  test("a channel with people in it, or a 24/7 guild, starts no timer", async () => {
    const { call, ctx } = await setup();
    expect((await playIdle(call, { query: "Two", channelId: GENERAL })).status).toBe(200);
    expect(hasEmptyChannelTimer(OTHER_GUILD)).toBe(false);
    await ctx.lavalink.manager.getPlayer(OTHER_GUILD)?.destroy();
    ctx.settings.get = () => ({ alwaysOn: true, voiceChannelId: null, textChannelId: null });
    expect((await playIdle(call, { query: "Two", channelId: LOUNGE })).status).toBe(200);
    expect(hasEmptyChannelTimer(OTHER_GUILD)).toBe(false);
  });

  test("a player without a player message gets one in its text channel, as with /play", async () => {
    const { act, ctx, messagesSent } = await setup();
    ctx.playerMessages.has = () => false;
    expect((await act("play", { query: "Two" })).status).toBe(200);
    expect(messagesSent).toEqual(["333333333333333333"]);
  });

  test("playback stopped during the search answers PLAYER_GONE and brings no player back", async () => {
    const { act, ctx, player } = await setup();
    const release = holdSearch(player.node);
    const pending = act("play", { query: "Two" });
    await release.searching;
    await player.destroy();
    release.resume();
    const response = await pending;
    expect([response.status, response.body.error.code]).toEqual([409, "PLAYER_GONE"]);
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeUndefined();
  });
});

describe("play in a voice channel when Lavalink fails", () => {
  const idlePlayer = (ctx: ApiContext) => ctx.lavalink.manager.getPlayer(OTHER_GUILD);
  const failOn = (method: string, path: string) => (request: { method: string; path: string }) =>
    request.method === method && request.path.includes(path) ? 500 : undefined;
  const leave = { op: 4, d: { guild_id: OTHER_GUILD, channel_id: null, self_mute: false, self_deaf: false } };

  test("a failed search is reported and the bot never joins", async () => {
    const { call, ctx, player, gateway } = await setup();
    player.node.search = () => Promise.reject(new Error("socket hang up"));
    const response = await playIdle(call, { query: "Two", channelId: GENERAL });
    expect([response.status, response.body.error.code]).toEqual([502, "LAVALINK_ERROR"]);
    expect(idlePlayer(ctx)).toBeUndefined();
    expect(gateway).toEqual([]);
  });

  test("a track Lavalink refuses to start makes the bot leave, posts nothing, and a retry works", async () => {
    const { call, ctx, fake, gateway, messagesSent } = await setup();
    // Leaving fails too: the request still answers its own error.
    fake.failWith = ({ method }) => (method === "PATCH" ? 500 : method === "DELETE" ? 404 : undefined);
    const response = await playIdle(call, { query: "Two", channelId: LOUNGE });
    expect([response.status, response.body.error.code]).toEqual([502, "LAVALINK_ERROR"]);
    expect(idlePlayer(ctx)).toBeUndefined();
    expect(gateway.at(-1)).toEqual(leave);
    expect(messagesSent).toEqual([]);
    expect(hasEmptyChannelTimer(OTHER_GUILD)).toBe(false);

    fake.failWith = undefined;
    expect((await playIdle(call, { query: "Two", channelId: LOUNGE })).status).toBe(200);
    expect(idlePlayer(ctx)?.queue.current?.info.title).toBe("Two");
  });

  test("a player the bot already had stays, ready for the next request", async () => {
    const { call, ctx, fake } = await setup();
    const player = ctx.lavalink.manager.createPlayer({ guildId: OTHER_GUILD, voiceChannelId: GENERAL, textChannelId: TEXT });
    fake.failWith = failOn("PATCH", OTHER_GUILD);
    const response = await playIdle(call, { query: "Two" });
    expect([response.status, response.body.error.code]).toEqual([502, "LAVALINK_ERROR"]);
    expect(idlePlayer(ctx)).toBe(player);

    fake.failWith = undefined;
    expect((await playIdle(call, { query: "Three" })).status).toBe(200);
    expect(player.queue.current?.info.title).toBe("Three");
    expect(player.queue.tracks).toEqual([]);
  });
});

// Holds the node's next search until resume(); later ones run at once.
function holdSearch(node: PlayerHarness["player"]["node"]): { searching: Promise<void>; resume: () => void } {
  const search = node.search.bind(node);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  node.search = async (...args: Parameters<typeof search>) => {
    node.search = search;
    started.resolve();
    await gate.promise;
    return search(...args);
  };
  return { searching: started.promise, resume: gate.resolve };
}

describe("concurrent plays in a guild without a player", () => {
  test("a request that finds nothing leaves alone the player another one started meanwhile", async () => {
    const { call, ctx, player } = await setup();
    const held = holdSearch(player.node);
    const nothing = playIdle(call, { query: "zzz", channelId: GENERAL });
    await held.searching;
    expect((await playIdle(call, { query: "Two", channelId: GENERAL })).status).toBe(200);
    held.resume();
    expect((await nothing).body.error.code).toBe("NO_RESULTS");
    expect(ctx.lavalink.manager.getPlayer(OTHER_GUILD)?.queue.current?.info.title).toBe("Two");
  });

  test("a request that finds a track queues it in the player started meanwhile, or is refused in another channel", async () => {
    const { call, ctx, player } = await setup();
    const held = holdSearch(player.node);
    const elsewhere = playIdle(call, { query: "One", channelId: LOUNGE });
    await held.searching;
    const heldToo = holdSearch(player.node);
    const same = playIdle(call, { query: "Three", channelId: GENERAL });
    await heldToo.searching;
    expect((await playIdle(call, { query: "Two", channelId: GENERAL })).status).toBe(200);
    held.resume();
    heldToo.resume();
    expect((await elsewhere).body.error.code).toBe("OTHER_VOICE_CHANNEL");
    expect((await same).status).toBe(200);
    const started = ctx.lavalink.manager.getPlayer(OTHER_GUILD);
    expect(started?.voiceChannelId).toBe(GENERAL);
    expect(started?.queue.tracks.map((track) => track.info.title)).toEqual(["Three"]);
  });

  test("when the first start is refused, the other request still gets its own player and plays", async () => {
    const { call, ctx, fake } = await setup();
    let refused = false;
    fake.failWith = ({ method, path }) => {
      if (refused || method !== "PATCH" || !path.includes(OTHER_GUILD)) return undefined;
      refused = true;
      return 500;
    };
    const responses = await Promise.all([
      playIdle(call, { query: "Two", channelId: GENERAL }),
      playIdle(call, { query: "Two", channelId: GENERAL }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 502]);
    const player = ctx.lavalink.manager.getPlayer(OTHER_GUILD);
    expect(player?.queue.current?.info.title).toBe("Two");
    expect(player?.queue.tracks).toEqual([]);
  });
});

describe("queue actions", () => {
  test("clear empties the queue, then refuses an empty one", async () => {
    const { act, player } = await setup();
    expect((await act("clear")).body).toMatchObject({ ok: true, code: "QUEUE_CLEARED" });
    expect(player.queue.tracks).toEqual([]);
    expect(player.queue.current?.info.title).toBe("One");
    const again = await act("clear");
    expect([again.status, again.body.error.code]).toEqual([409, "QUEUE_EMPTY"]);
  });

  test("autoplay turns on and off, and owns the queue while on", async () => {
    const { act, ctx } = await setup();
    expect((await act("autoplay", { enabled: true })).body.code).toBe("AUTOPLAY_ENABLED");
    expect(ctx.state.isAutoplay(GUILD)).toBe(true);
    const refused = await act("clear");
    expect([refused.status, refused.body.error.code]).toEqual([409, "AUTOPLAY_BLOCKS_ACTION"]);
    expect((await act("autoplay", { enabled: false })).body.code).toBe("AUTOPLAY_DISABLED");
    expect(ctx.state.isAutoplay(GUILD)).toBe(false);
  });

  test("jump plays the queued track at a zero-based index, refusing one past the end", async () => {
    const { act, player } = await setup();
    const outside = await act("jump", { index: 2 });
    expect([outside.status, outside.body.error.code]).toEqual([409, "QUEUE_JUMP_INVALID"]);
    expect((await act("jump", { index: 1 })).body.code).toBe("QUEUE_JUMPED");
    await waitUntil(() => player.queue.current?.info.title === "Three");
    expect(player.queue.tracks).toEqual([]);
  });

  test("without a player they are refused", async () => {
    const { call } = await setup();
    const cases: [string, object | undefined][] = [["clear", undefined], ["autoplay", { enabled: true }], ["jump", { index: 0 }], ["radio", undefined]];
    for (const [action, body] of cases) {
      const response = await call(`/api/v1/guilds/${OTHER_GUILD}/${action}`, { method: "POST", body });
      expect([action, response.status, response.body.error.code]).toEqual([action, 409, "NOTHING_PLAYING"]);
    }
  });
});

const operationNames = ([path, methods]: [string, object]): string[] =>
  Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace("/api/v1", "")}`);

describe("OpenAPI document", () => {
  test("describes every endpoint with the schemas that validate it", async () => {
    const { call } = await setup();
    const { body } = await call("/api/v1/openapi.json");
    expect(body.openapi).toBe("3.1.0");
    expect<unknown>(body).toMatchObject({ servers: [{ url: "/" }] });
    expect(body.components.securitySchemes.bearer).toEqual({ type: "http", scheme: "bearer" });
    const operations = Object.entries(body.paths).flatMap(operationNames);
    expect(operations.sort()).toEqual(
      [
        "GET /channels",
        "GET /guilds",
        "GET /guilds/{id}/channels",
        "GET /guilds/{id}/history",
        "GET /guilds/{id}/player",
        "GET /guilds/{id}/queue",
        "GET /guilds/{id}/stats",
        "GET /live",
        "GET /openapi.json",
        "GET /stats",
        "GET /status",
        ...["autoplay", "back", "clear", "jump", "loop", "pause", "play", "radio", "resume", "seek", "shuffle", "skip", "stop", "volume"].map((action) => `POST /guilds/{id}/${action}`),
      ].sort(),
    );
    const volume = body.paths["/api/v1/guilds/{id}/volume"]?.post;
    expect(volume?.requestBody.content["application/json"]?.schema).toEqual({
      type: "object",
      properties: { level: { type: "integer", minimum: 0, maximum: 100 } },
      required: ["level"],
      additionalProperties: false,
    });
    expect(volume?.parameters).toEqual([{ name: "id", in: "path", required: true, schema: { type: "string" } }]);
  });

  test("reports the package version", async () => {
    const { call } = await setup();
    const { body } = await call("/api/v1/openapi.json");
    expect<unknown>(body).toMatchObject({ info: { version: pkg.version } });
  });
});

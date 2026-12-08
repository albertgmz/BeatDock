// HTTP remote control. No Discord connection. Run: node scripts/test-remote-control.js

const assert = require('node:assert/strict');
const { startRemoteControl } = require('../src/utils/remoteControl');

const TOKEN = 'test-token';

function fakeClient() {
    const player = {
        guildId: '42',
        paused: false,
        repeatMode: 'off',
        voiceChannelId: 'vc',
        position: 73400,
        volume: 80,
        queue: {
            add(tracks, index) {
                const list = [].concat(tracks);
                if (index === 0) this.tracks.unshift(...list); else this.tracks.push(...list);
            },
            tracks: [{ info: { title: 'Next', author: 'B', duration: 61000, uri: 'https://example.com/next' } }],
            previous: [],
            current: { info: { title: 'Song', author: 'Artist', duration: 215900 } },
        },
        async pause() { this.paused = true; },
        async resume() { this.paused = false; },
        async skip() {
            if (this.hang) return new Promise(() => {});
            this.skipped = (this.skipped || 0) + 1;
        },
        async destroy() { this.destroyed = true; },
        async search({ query }) {
            this.searches = (this.searches || 0) + 1;
            if (query === 'nothing') return { loadType: 'empty', tracks: [] };
            return {
                loadType: 'search',
                tracks: [
                    { info: { title: `Found ${query}`, author: 'C', duration: 120000, uri: 'https://example.com/found', artworkUrl: 'https://example.com/a.jpg' } },
                    { info: { title: 'Second', author: 'D', duration: 90000 } },
                ],
            };
        },
        playing: true,
        async play() { this.playCalls = (this.playCalls || 0) + 1; },
        setVolume(level) { this.volume = level; },
        setRepeatMode(mode) { this.repeatMode = mode; },
    };

    return {
        defaultLanguage: 'en',
        languageManager: { get: (_locale, key, ...args) => [key, ...args].join(' ') },
        autoplayEnabled: new Map(),
        lavalink: {
            players: new Map([['42', player]]),
            getPlayer(id) { return this.players.get(id) || null; },
        },
        guilds: { cache: new Map([['42', {}], ['99', {}]]) },
        playerController: { async updatePlayer() {} },
        player,
    };
}

async function request(port, path, headers = {}, method = 'GET') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers, method });
    const body = await response.text();
    let json = null;
    try { json = JSON.parse(body); } catch { /* html or empty */ }
    return { status: response.status, body, json, headers: response.headers };
}

function assertCors(res) {
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
}

async function main() {
    const client = fakeClient();
    let restarts = 0;
    const server = await startRemoteControl(client, {
        token: TOKEN,
        port: 0,
        env: { CONTROL_GUILD_ID: '42' },
        restart: () => { restarts++; },
        actionTimeoutMs: 300,
    });
    const { port } = server.address();
    let failed = 0;
    let passed = 0;

    async function check(name, fn) {
        try {
            await fn();
            passed++;
            console.log(`  ok  - ${name}`);
        } catch (error) {
            failed++;
            console.error(`FAIL - ${name}\n      ${error.message}`);
        }
    }

    await check('rejects a missing token with JSON and CORS', async () => {
        const res = await request(port, '/skip');
        assert.equal(res.status, 401);
        assert.deepEqual(res.json, { ok: false, error: 'unauthorized' });
        assert.match(res.headers.get('content-type'), /application\/json/);
        assertCors(res);
        assert.equal(client.player.skipped, undefined);
    });

    await check('answers a CORS preflight with 204', async () => {
        const res = await request(port, '/skip', { Origin: 'null', 'Access-Control-Request-Method': 'GET' }, 'OPTIONS');
        assert.equal(res.status, 204);
        assertCors(res);
        assert.equal(res.body, '');
    });

    await check('reports now playing as JSON', async () => {
        const res = await request(port, `/nowplaying?token=${TOKEN}`, { Origin: 'null' });
        assert.equal(res.status, 200);
        assertCors(res);
        assert.deepEqual(res.json, {
            playing: true, paused: false, title: 'Song', author: 'Artist',
            position: 73, duration: 215, volume: 80, loop: 'off',
            uri: null, artwork: null, queueLength: 1,
        });
    });

    await check('rejects an unknown action with JSON', async () => {
        const res = await request(port, `/dance?token=${TOKEN}`);
        assert.equal(res.status, 404);
        assert.equal(res.json.ok, false);
        assertCors(res);
    });

    await check('rejects a wrong token', async () => {
        const res = await request(port, '/skip?token=nope');
        assert.equal(res.status, 401);
    });

    await check('skips with the token in the query', async () => {
        const res = await request(port, `/skip?token=${TOKEN}`);
        assert.equal(res.status, 200);
        assert.deepEqual(res.json, { ok: true, message: 'SONG_SKIPPED' });
        assertCors(res);
        assert.equal(client.player.skipped, 1);
    });

    await check('accepts a bearer token', async () => {
        const res = await request(port, '/pause', { Authorization: `Bearer ${TOKEN}` });
        assert.equal(res.status, 200);
        assert.equal(client.player.paused, true);
    });

    await check('resumes from pause', async () => {
        const res = await request(port, `/pause?token=${TOKEN}`);
        assert.equal(res.status, 200);
        assert.equal(client.player.paused, false);
    });

    await check('sets volume from the path', async () => {
        const res = await request(port, `/volume/40?token=${TOKEN}`);
        assert.equal(res.status, 200);
        assert.equal(client.player.volume, 40);
    });

    await check('rejects a volume outside 1-100', async () => {
        const res = await request(port, `/volume/0?token=${TOKEN}`);
        assert.equal(res.status, 400);
        assert.equal(res.json.ok, false);
        assert.match(res.json.error, /1 to 100/);
    });

    await check('reports loop mode as song', async () => {
        await request(port, `/loop?token=${TOKEN}`);
        const res = await request(port, `/nowplaying?token=${TOKEN}`);
        assert.equal(res.json.loop, 'song');
        await request(port, `/loop?token=${TOKEN}`);
        await request(port, `/loop?token=${TOKEN}`);
    });

    await check('answers instead of hanging when the player stalls', async () => {
        client.player.hang = true;
        const started = Date.now();
        const res = await request(port, `/skip?token=${TOKEN}`);
        assert.equal(res.status, 504);
        assert.equal(res.json.ok, false);
        assert.ok(Date.now() - started < 1000, 'took too long');
        client.player.hang = false;
        const after = await request(port, `/pause?token=${TOKEN}`);
        assert.equal(after.status, 200, 'the guild lock was not released');
        await request(port, `/pause?token=${TOKEN}`);
    });

    await check('reports status as JSON without the player lock', async () => {
        const res = await request(port, `/status?token=${TOKEN}`);
        assert.equal(res.status, 200);
        assertCors(res);
        assert.ok(res.json.process.uptimeSec >= 0);
        assert.equal(res.json.player.track.title, 'Song');
        assert.equal(typeof res.json.summary, 'string');
    });

    await check('serves recent logs as JSON and as a page', async () => {
        const json = await request(port, `/logs?token=${TOKEN}&level=warn`);
        assert.equal(json.status, 200);
        assert.ok(Array.isArray(json.json.lines));
        assert.ok(json.json.lines.every((line) => ['warn', 'error'].includes(line.level)));
        const page = await request(port, `/logs?token=${TOKEN}`, { Accept: 'text/html' });
        assert.match(page.body, /Newest first/);
        const denied = await request(port, '/logs');
        assert.equal(denied.status, 401);
    });

    await check('serves history as an HTML page', async () => {
        const res = await request(port, `/history?token=${TOKEN}`);
        assert.match(res.headers.get('content-type'), /text\/html/);
        assert.match(res.body, /<!doctype html>/);
        assertCors(res);
    });

    await check('returns html for a browser', async () => {
        const res = await request(port, `/nowplaying?token=${TOKEN}`, { Accept: 'text/html' });
        assert.equal(res.status, 200);
        assert.match(res.body, /Playing: Song — Artist/);
        assert.match(res.body, /<!doctype html>/);
    });

    await check('serves the panel page without a token', async () => {
        const res = await request(port, '/panel');
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /text\/html/);
        assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
        assert.match(res.body, /BeatDock/);
        assert.doesNotMatch(res.body, new RegExp(TOKEN));
    });

    await check('sends a browser at the bare address to the panel', async () => {
        const response = await fetch(`http://127.0.0.1:${port}/`, { headers: { Accept: 'text/html' }, redirect: 'manual' });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('location'), '/panel');
    });

    await check('lists the queue as JSON', async () => {
        const res = await request(port, `/queue?token=${TOKEN}`);
        assert.equal(res.status, 200);
        assert.equal(res.json.current.title, 'Song');
        assert.equal(res.json.total, 1);
        assert.deepEqual(res.json.tracks[0], { title: 'Next', author: 'B', duration: 61, uri: 'https://example.com/next', artwork: null });
        const denied = await request(port, '/queue');
        assert.equal(denied.status, 401);
    });

    await check('searches and returns tracks', async () => {
        const res = await request(port, `/search?token=${TOKEN}&q=${encodeURIComponent('daft punk')}`);
        assert.equal(res.status, 200);
        assert.equal(res.json.tracks.length, 2);
        assert.equal(res.json.tracks[0].title, 'Found daft punk');
        assert.equal(res.json.tracks[0].artwork, 'https://example.com/a.jpg');
        const missing = await request(port, `/search?token=${TOKEN}`);
        assert.equal(missing.status, 400);
    });

    await check('adds a song, or plays it next', async () => {
        const res = await request(port, `/play?token=${TOKEN}&q=hello`);
        assert.equal(res.status, 200);
        assert.match(res.json.message, /Added to queue: Found hello/);
        assert.equal(client.player.queue.tracks.at(-1).info.title, 'Found hello');
        const next = await request(port, `/play?token=${TOKEN}&q=first&next=1`);
        assert.match(next.json.message, /Playing next: Found first/);
        assert.equal(client.player.queue.tracks[0].info.title, 'Found first');
        const none = await request(port, `/play?token=${TOKEN}&q=nothing`);
        assert.equal(none.status, 404);
        assert.equal(none.json.ok, false);
    });

    await check('rejects a blocked play query', async () => {
        const res = await request(port, `/play?token=${TOKEN}&q=${encodeURIComponent('file:///etc/passwd')}`);
        assert.equal(res.status, 400);
    });

    await check('returns history as JSON on request', async () => {
        const res = await request(port, `/history?token=${TOKEN}&format=json`);
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.json.entries));
    });

    await check('stops playback', async () => {
        const res = await request(port, `/stop?token=${TOKEN}`);
        assert.equal(res.status, 200);
        assert.equal(client.player.destroyed, true);
    });

    await check('reports nothing playing as JSON', async () => {
        client.player.queue.current = null;
        const res = await request(port, `/nowplaying?token=${TOKEN}`);
        assert.equal(res.status, 200);
        assert.deepEqual(res.json, { playing: false });
    });

    await check('restart needs the token', async () => {
        const res = await request(port, '/restart');
        assert.equal(res.status, 401);
        await new Promise((resolve) => setTimeout(resolve, 700));
        assert.equal(restarts, 0);
    });

    await check('restarts once, even with nothing playing', async () => {
        client.lavalink.players.clear();
        const play = await request(port, `/play?token=${TOKEN}&q=hello`);
        assert.equal(play.status, 409, 'play without a voice channel');
        assert.match(play.json.error, /voice channel/);
        const res = await request(port, `/restart?token=${TOKEN}`);
        assert.equal(res.status, 202);
        assert.match(res.body, /Restarting/);
        assert.equal(restarts, 0, 'restart waits until the reply is sent');
        const again = await request(port, `/restart?token=${TOKEN}`);
        assert.equal(again.status, 202);
        assert.match(again.body, /Already restarting/);
        await new Promise((resolve) => setTimeout(resolve, 700));
        assert.equal(restarts, 1);
    });

    await new Promise((resolve) => server.close(resolve));
    if (failed) process.exit(1);
    console.log(`\n${passed} remote control checks passed`);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});

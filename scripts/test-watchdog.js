// Playback watchdog and status snapshot. No Discord or Lavalink. Run: node scripts/test-watchdog.js

const assert = require('node:assert/strict');
process.env.LOG_LEVEL = 'error';
const { createPlaybackWatchdog } = require('../src/utils/playbackWatchdog');
const { collectStatus } = require('../src/utils/diagnostics');

const STUCK = 20000;

function setup({ autoFix = true, queue = 1 } = {}) {
    let clock = 1_000_000;
    const node = { id: 'local', connected: true, stats: { players: 1, playingPlayers: 1, frameStats: { sent: 3000, nulled: 0, deficit: 0 } } };
    const player = {
        guildId: '42',
        node,
        connected: true,
        playing: true,
        paused: false,
        lastPosition: 10000,
        lastPositionChange: clock,
        volume: 80,
        repeatMode: 'off',
        ping: { lavalink: 3, ws: 20 },
        queue: {
            current: { encoded: 'A', info: { title: 'Song', author: 'Artist', duration: 200000 } },
            tracks: Array.from({ length: queue }, (_, i) => ({ encoded: `N${i}` })),
        },
        calls: [],
        async seek(position) { this.calls.push(`seek:${position}`); },
        async skip() { this.calls.push('skip'); },
        async connect() { this.calls.push('connect'); },
    };
    const client = {
        autoplayEnabled: new Map(),
        lavalink: {
            players: new Map([['42', player]]),
            getPlayer(id) { return this.players.get(id) || null; },
            nodeManager: { nodes: new Map([['local', node]]) },
        },
        isReady: () => true,
        ws: { ping: 40 },
        guilds: { cache: new Map([['42', {}]]) },
    };
    const watchdog = createPlaybackWatchdog(client, { stuckMs: STUCK, autoFix, now: () => clock });
    return {
        client, player, node, watchdog,
        advance(ms) { clock += ms; },
        progress(ms) { clock += ms; player.lastPosition += ms; player.lastPositionChange = clock; },
    };
}

async function run() {
    let passed = 0;
    let failed = 0;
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

    await check('leaves a progressing song alone', async () => {
        const t = setup();
        for (let i = 0; i < 10; i++) { await t.watchdog.check(); t.progress(5000); }
        assert.deepEqual(t.player.calls, []);
        assert.equal(t.watchdog.incidents().length, 0);
    });

    await check('nudges, then skips, then gives up on a frozen song', async () => {
        const t = setup();
        await t.watchdog.check();
        t.advance(STUCK - 1000); await t.watchdog.check();
        assert.deepEqual(t.player.calls, [], 'acted before the full window');
        t.advance(1000); await t.watchdog.check();
        assert.deepEqual(t.player.calls, ['seek:10000']);
        t.advance(STUCK); await t.watchdog.check();
        assert.deepEqual(t.player.calls, ['seek:10000', 'skip']);
        t.advance(STUCK); await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        assert.deepEqual(t.player.calls, ['seek:10000', 'skip'], 'kept acting after giving up');
        const actions = t.watchdog.incidents().map((incident) => incident.action);
        assert.equal(actions.length, 3);
        assert.match(actions[0], /restarted the song at 10s/);
        assert.equal(actions[1], 'skipped to the next song');
        assert.equal(actions[2], 'gave up');
    });

    await check('restarts from the beginning when there is no next song', async () => {
        const t = setup({ queue: 0 });
        await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        assert.deepEqual(t.player.calls, ['seek:10000', 'seek:0']);
    });

    await check('recovery that works resets the steps', async () => {
        const t = setup();
        await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        t.progress(5000); await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        assert.deepEqual(t.player.calls, ['seek:10000', 'seek:15000'], 'skipped instead of nudging again');
    });

    await check('rejoins voice when the connection dropped', async () => {
        const t = setup();
        t.player.connected = false;
        await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        assert.deepEqual(t.player.calls, ['connect']);
        assert.match(t.watchdog.incidents()[0].reason, /voice disconnected/);
    });

    await check('ignores a paused song, even right after resuming', async () => {
        const t = setup();
        await t.watchdog.check();
        t.player.paused = true;
        t.advance(STUCK * 3); await t.watchdog.check();
        t.player.paused = false; await t.watchdog.check();
        t.advance(5000); await t.watchdog.check();
        assert.deepEqual(t.player.calls, []);
    });

    await check('waits for Lavalink to reconnect instead of poking the player', async () => {
        const t = setup();
        await t.watchdog.check();
        t.node.connected = false;
        t.advance(STUCK); await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        assert.deepEqual(t.player.calls, []);
        assert.equal(t.watchdog.incidents().length, 1);
        assert.match(t.watchdog.incidents()[0].reason, /Lavalink node disconnected/);
    });

    await check('only reports once when auto-fix is off', async () => {
        const t = setup({ autoFix: false });
        await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        t.advance(STUCK); await t.watchdog.check();
        assert.deepEqual(t.player.calls, []);
        assert.equal(t.watchdog.incidents().length, 1);
    });

    await check('a new song starts a fresh window', async () => {
        const t = setup();
        await t.watchdog.check();
        t.advance(STUCK - 1000);
        t.player.queue.current = { encoded: 'B', info: { title: 'Other' } };
        await t.watchdog.check();
        t.advance(STUCK - 1000); await t.watchdog.check();
        assert.deepEqual(t.player.calls, []);
    });

    await check('status snapshot says OK when healthy', async () => {
        const t = setup();
        t.player.lastPositionChange = Date.now(); // the snapshot reads the real clock
        const status = collectStatus(t.client, { guildId: '42', watchdog: t.watchdog });
        assert.equal(status.summary, 'OK');
        assert.equal(status.discord.pingMs, 40);
        assert.equal(status.lavalink[0].connected, true);
        assert.equal(status.player.track.title, 'Song');
        assert.equal(status.watchdog.autoFix, true);
    });

    await check('status snapshot names the problems', async () => {
        const t = setup();
        t.node.connected = false;
        t.player.connected = false;
        const status = collectStatus(t.client, { guildId: '42', watchdog: t.watchdog });
        assert.match(status.summary, /Lavalink is disconnected/);
        assert.match(status.summary, /not connected to the voice channel/);
    });

    if (failed) process.exit(1);
    console.log(`\n${passed} watchdog checks passed`);
}

run().catch((error) => {
    console.error(error);
    process.exit(1);
});

const { monitorEventLoopDelay } = require('perf_hooks');
const logger = require('./logger');
const { playerSnapshot } = require('./playbackWatchdog');

// Event-loop delay shows whether the bot process itself is overloaded.
const LOOP_RESOLUTION_MS = 20;
const loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
loopDelay.enable();

function safe(fn) {
    try {
        return fn();
    } catch (error) {
        return { error: error?.message || String(error) };
    }
}

function mb(bytes) {
    return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

// The histogram includes the sampling interval itself; report only the extra delay.
function lagMs(nanoseconds) {
    if (!Number.isFinite(nanoseconds)) return null;
    return Math.max(0, Math.round((nanoseconds / 1e6 - LOOP_RESOLUTION_MS) * 10) / 10);
}

// One snapshot of everything that can make playback stall. Each section is
// independent, so one broken piece still leaves the rest readable.
function collectStatus(client, { guildId = null, watchdog = null } = {}) {
    const now = Date.now();
    const memory = process.memoryUsage();

    const status = {
        time: new Date(now).toISOString(),
        process: safe(() => ({
            uptimeSec: Math.round(process.uptime()),
            memoryMb: { rss: mb(memory.rss), heapUsed: mb(memory.heapUsed) },
            eventLoopDelayMs: { mean: lagMs(loopDelay.mean), p99: lagMs(loopDelay.percentile(99)), max: lagMs(loopDelay.max) },
        })),
        discord: safe(() => ({
            ready: typeof client.isReady === 'function' ? client.isReady() : null,
            pingMs: Number.isFinite(client.ws?.ping) && client.ws.ping >= 0 ? client.ws.ping : null,
            guilds: client.guilds?.cache?.size ?? null,
        })),
        lavalink: safe(() => [...(client.lavalink?.nodeManager?.nodes?.values() || [])].map((node) => ({
            id: node.id ?? node.options?.id ?? null,
            connected: Boolean(node.connected),
            players: node.stats?.players ?? null,
            playingPlayers: node.stats?.playingPlayers ?? null,
            uptimeSec: node.stats?.uptime ? Math.round(node.stats.uptime / 1000) : null,
            lavalinkLoad: node.stats?.cpu?.lavalinkLoad ?? null,
            memoryUsedMb: node.stats?.memory?.used ? mb(node.stats.memory.used) : null,
            frameStats: node.stats?.frameStats ?? null,
        }))),
        player: safe(() => {
            const player = guildId ? client.lavalink?.getPlayer(guildId) : null;
            if (!player) return null;
            return { ...playerSnapshot(player, now), autoplay: Boolean(client.autoplayEnabled?.get(guildId)) };
        }),
        watchdog: safe(() => (watchdog
            ? { ...watchdog.settings(), incidents: watchdog.incidents().slice(-10).reverse() }
            : null)),
        recentProblems: safe(() => logger.recent('warn').slice(-10).reverse()),
    };

    status.summary = summarize(status);
    return status;
}

// A one-line verdict for people who just want to know what is wrong.
function summarize(status) {
    const problems = [];
    if (status.discord?.ready === false) problems.push('Discord is not connected');
    const nodes = Array.isArray(status.lavalink) ? status.lavalink : [];
    if (!nodes.length) problems.push('no Lavalink node configured');
    else if (!nodes.some((node) => node.connected)) problems.push('Lavalink is disconnected');
    const frames = nodes.find((node) => node.connected)?.frameStats;
    if (frames && frames.sent > 0 && (frames.nulled + frames.deficit) / (frames.sent + frames.nulled + frames.deficit) > 0.05) {
        problems.push('Lavalink is dropping audio frames (choppy sound)');
    }
    const player = status.player;
    if (player && !player.error) {
        if (!player.voiceConnected) problems.push('not connected to the voice channel');
        if (player.playing && !player.paused && player.lastUpdateAgoMs !== null && player.lastUpdateAgoMs > 10000) {
            problems.push(`no playback update for ${Math.round(player.lastUpdateAgoMs / 1000)}s`);
        }
    }
    if (status.process?.eventLoopDelayMs?.p99 > 500) problems.push('the bot process is overloaded');
    // Incidents are newest first; only the latest one says how things stand now.
    if (status.watchdog?.incidents?.[0]?.action === 'gave up') {
        problems.push('automatic recovery gave up; restart the bot');
    }
    return problems.length ? problems.join('; ') : 'OK';
}

module.exports = { collectStatus, summarize };

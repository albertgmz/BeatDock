const logger = require('./logger');

// Lavalink reports stuck tracks itself (trackStuck / trackError, handled in
// index.js). This catches the stalls it does not report: the voice connection
// dropping, position updates stopping, or the position frozen while the player
// says it is playing. Each incident is kept for the remote /status page.

const DEFAULT_STUCK_MS = 20000;
const DEFAULT_INTERVAL_MS = 5000;
const INCIDENT_LIMIT = 20;

function envFlag(value, fallback) {
    if (value === undefined || value === '') return fallback;
    return !['0', 'false', 'no', 'off'].includes(String(value).trim().toLowerCase());
}

function envNumber(value, fallback, min) {
    const parsed = parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

function nodeSummary(player) {
    const node = player?.node;
    if (!node) return null;
    return {
        id: node.id ?? node.options?.id ?? null,
        connected: Boolean(node.connected),
        players: node.stats?.players ?? null,
        playingPlayers: node.stats?.playingPlayers ?? null,
        lavalinkLoad: node.stats?.cpu?.lavalinkLoad ?? null,
        frameStats: node.stats?.frameStats
            ? {
                sent: node.stats.frameStats.sent ?? 0,
                nulled: node.stats.frameStats.nulled ?? 0,
                deficit: node.stats.frameStats.deficit ?? 0,
            }
            : null,
    };
}

function trackSummary(track) {
    if (!track) return null;
    return {
        title: track.info?.title || 'Unknown',
        author: track.info?.author || '',
        uri: track.info?.uri || null,
        durationMs: track.info?.duration ?? null,
        isStream: Boolean(track.info?.isStream),
    };
}

function playerSnapshot(player, now = Date.now()) {
    return {
        guildId: player.guildId,
        voiceConnected: Boolean(player.connected),
        voiceChannelId: player.voiceChannelId || null,
        playing: Boolean(player.playing),
        paused: Boolean(player.paused),
        positionMs: player.lastPosition ?? null,
        lastUpdateAgoMs: player.lastPositionChange ? now - player.lastPositionChange : null,
        queueLength: player.queue?.tracks?.length ?? 0,
        repeatMode: player.repeatMode || 'off',
        volume: player.volume ?? null,
        ping: { lavalinkMs: player.ping?.lavalink ?? null, voiceMs: player.ping?.ws ?? null },
        track: trackSummary(player.queue?.current),
        node: nodeSummary(player),
    };
}

function createPlaybackWatchdog(client, options = {}) {
    const env = options.env || process.env;
    const stuckMs = options.stuckMs ?? envNumber(env.WATCHDOG_STUCK_MS, DEFAULT_STUCK_MS, 5000);
    const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    const autoFix = options.autoFix ?? envFlag(env.WATCHDOG_AUTOFIX, true);
    const now = options.now || (() => Date.now());

    // guildId -> { key, position, since, step, gaveUp }
    const state = new Map();
    const incidents = [];
    let timer = null;
    let checking = false;

    function record(incident) {
        incidents.push({ time: new Date(now()).toISOString(), ...incident });
        if (incidents.length > INCIDENT_LIMIT) incidents.splice(0, incidents.length - INCIDENT_LIMIT);
    }

    // Stuck only after a full window with no progress; the reason says why.
    function stallReason(player, entry, at) {
        const frozenFor = at - entry.since;
        if (frozenFor < stuckMs) return null;
        const seconds = Math.round(frozenFor / 1000);
        if (!player.connected) return `voice disconnected, no progress for ${seconds}s`;
        if (player.lastPositionChange && at - player.lastPositionChange >= stuckMs) {
            return `no position update from Lavalink for ${Math.round((at - player.lastPositionChange) / 1000)}s`;
        }
        return `position frozen at ${Math.round(entry.position / 1000)}s for ${seconds}s`;
    }

    async function recover(player, entry, reason, snapshot) {
        const autoplayOn = client.autoplayEnabled?.get(player.guildId) || false;
        let action;
        try {
            if (entry.step === 0) {
                // Step 1: nudge without losing the song. Rejoin voice if the
                // connection dropped, otherwise restart decoding at the same spot.
                if (!player.connected) {
                    action = 'rejoined voice channel';
                    await player.connect();
                } else {
                    action = `restarted the song at ${Math.round((player.lastPosition || 0) / 1000)}s`;
                    await player.seek(Math.max(0, player.lastPosition || 0));
                }
            } else if (entry.step === 1) {
                // Step 2: give up on this song.
                if (player.queue.tracks.length > 0 || autoplayOn) {
                    action = 'skipped to the next song';
                    await player.skip(0, false);
                } else {
                    action = 'restarted the song from the beginning';
                    await player.seek(0);
                }
            } else {
                entry.gaveUp = true;
                const message = 'Playback is still stuck after automatic recovery. Use /restart (remote) or restart the bot.';
                logger.error(`[watchdog] ${message} Guild ${player.guildId}: ${reason}`, snapshot);
                record({ guildId: player.guildId, reason, action: 'gave up', ok: false, snapshot });
                return;
            }
            entry.step += 1;
            logger.warn(`[watchdog] Guild ${player.guildId} stuck (${reason}); ${action}.`, snapshot);
            record({ guildId: player.guildId, reason, action, ok: true, snapshot });
        } catch (error) {
            entry.step += 1;
            logger.error(`[watchdog] Recovery "${action}" failed for guild ${player.guildId}:`, error);
            record({ guildId: player.guildId, reason, action, ok: false, error: error?.message || String(error), snapshot });
        }
        // Give the fix a full window before judging it.
        entry.since = now();
        entry.position = player.lastPosition ?? 0;
    }

    async function check() {
        if (checking) return;
        checking = true;
        try {
            const at = now();
            const players = [...(client.lavalink?.players?.values() || [])];
            const seen = new Set();

            for (const player of players) {
                const current = player.queue?.current;
                if (!current || !player.playing || player.paused || current.info?.isStream) continue;
                seen.add(player.guildId);

                const key = current.encoded || current.info?.identifier || current.info?.uri || current.info?.title;
                const position = player.lastPosition ?? 0;
                let entry = state.get(player.guildId);
                if (!entry || entry.key !== key) {
                    entry = { key, position, since: at, step: 0, gaveUp: false };
                    state.set(player.guildId, entry);
                    continue;
                }
                if (position !== entry.position) {
                    entry.position = position;
                    entry.since = at;
                    if (player.connected) entry.step = 0;
                    continue;
                }

                // A dead Lavalink node is handled by the connection manager;
                // poking the player would only add errors.
                if (player.node && !player.node.connected) {
                    if (!entry.nodeDownLogged) {
                        entry.nodeDownLogged = true;
                        const snapshot = playerSnapshot(player, at);
                        logger.warn(`[watchdog] Guild ${player.guildId} paused by a Lavalink disconnect; waiting for reconnect.`);
                        record({ guildId: player.guildId, reason: 'Lavalink node disconnected', action: 'waiting for reconnect', ok: true, snapshot });
                    }
                    continue;
                }
                entry.nodeDownLogged = false;

                const reason = stallReason(player, entry, at);
                if (!reason || entry.gaveUp) continue;

                const snapshot = playerSnapshot(player, at);
                if (!autoFix) {
                    if (!entry.reported) {
                        entry.reported = true;
                        logger.warn(`[watchdog] Guild ${player.guildId} stuck (${reason}). Auto-fix is off.`, snapshot);
                        record({ guildId: player.guildId, reason, action: 'none (WATCHDOG_AUTOFIX=false)', ok: false, snapshot });
                    }
                    continue;
                }
                await recover(player, entry, reason, snapshot);
            }

            for (const guildId of state.keys()) {
                if (!seen.has(guildId)) state.delete(guildId);
            }
        } catch (error) {
            logger.error('[watchdog] Check failed:', error);
        } finally {
            checking = false;
        }
    }

    function onLavalinkEvent(kind) {
        return (player, track, payload) => {
            const detail = kind === 'trackStuck'
                ? `Lavalink reported the track stuck for ${payload?.thresholdMs}ms`
                : `Lavalink track error: ${payload?.exception?.message || payload?.error || payload?.message || 'unknown'}`;
            record({
                guildId: player?.guildId ?? null,
                reason: detail,
                action: 'handled by the bot (skip / retry)',
                ok: true,
                snapshot: player ? { ...playerSnapshot(player, now()), track: trackSummary(track) } : null,
            });
        };
    }

    const listeners = [];
    function listen(emitter, event, handler) {
        if (!emitter?.on) return;
        emitter.on(event, handler);
        listeners.push([emitter, event, handler]);
    }

    return {
        start() {
            if (timer) return;
            listen(client.lavalink, 'trackStuck', onLavalinkEvent('trackStuck'));
            listen(client.lavalink, 'trackError', onLavalinkEvent('trackError'));
            listen(client.lavalink?.nodeManager, 'disconnect', (node, reason) => {
                record({ guildId: null, reason: `Lavalink node ${node?.id ?? ''} disconnected: ${reason?.reason || reason?.code || 'unknown'}`.trim(), action: 'reconnect handled by the bot', ok: true });
            });
            timer = setInterval(check, intervalMs);
            timer.unref?.();
            logger.info(`Playback watchdog on (stuck after ${stuckMs / 1000}s, auto-fix ${autoFix ? 'on' : 'off'})`);
        },
        stop() {
            if (timer) clearInterval(timer);
            timer = null;
            for (const [emitter, event, handler] of listeners.splice(0)) {
                emitter.off?.(event, handler) ?? emitter.removeListener?.(event, handler);
            }
        },
        check,
        incidents: () => incidents.slice(),
        settings: () => ({ stuckMs, intervalMs, autoFix }),
    };
}

module.exports = { createPlaybackWatchdog, playerSnapshot };

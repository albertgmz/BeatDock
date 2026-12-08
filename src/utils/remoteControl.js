const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');
const { clearGuildLifecycleTimers, schedulePlayerUpdate } = require('./playerLifecycle');
const { playbackHistory } = require('./playbackHistory');
const logger = require('./logger');
const { collectStatus } = require('./diagnostics');
const { validatePlaybackQuery } = require('./queryGuard');

const DEFAULT_PORT = 3000;
const ACTIONS = new Set(['nowplaying', 'pause', 'skip', 'back', 'stop', 'shuffle', 'loop', 'volume', 'history', 'restart', 'status', 'logs', 'queue', 'search', 'play']);
// Searching YouTube can take a few seconds, unlike the player commands.
const SEARCH_TIMEOUT_MS = 8000;
const SEARCH_LIMIT = 8;
const QUEUE_LIMIT = 50;
const PANEL_PATH = path.join(__dirname, '..', 'web', 'panel.html');
const RESTART_DELAY_MS = 500;
const locks = new Map();

function tokensMatch(provided, expected) {
    const a = crypto.createHash('sha256').update(String(provided ?? ''), 'utf8').digest();
    const b = crypto.createHash('sha256').update(String(expected ?? ''), 'utf8').digest();
    return crypto.timingSafeEqual(a, b);
}

function translate(client, key, ...args) {
    return client.languageManager.get(client.defaultLanguage, key, ...args).replaceAll('**', '');
}

function resolveGuildId(client, env = process.env) {
    const configured = String(env.CONTROL_GUILD_ID || '').trim();
    if (configured) return configured;

    const players = [...(client.lavalink?.players?.values() || [])];
    if (players.length === 1) return players[0].guildId;

    const guilds = [...(client.guilds?.cache?.keys() || [])];
    if (guilds.length === 1) return guilds[0];

    return null;
}

function withLock(guildId, fn) {
    const previous = locks.get(guildId) || Promise.resolve();
    const next = previous.then(fn, fn);
    locks.set(guildId, next.then(() => {}, () => {}));
    return next;
}

const ACTION_TIMEOUT_MS = 1500;

// The control page may be opened from a Stream Deck-style plugin (origin "null")
// or another LAN page, so every response carries CORS headers. Every action
// still needs the control token.
const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization',
};

function withTimeout(promise, ms = ACTION_TIMEOUT_MS) {
    let timer;
    return Promise.race([
        promise,
        new Promise((resolve) => {
            timer = setTimeout(() => resolve({ status: 504, message: 'Timed out' }), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

function toSeconds(ms) {
    return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : null;
}

const LOOP_NAMES = { off: 'off', track: 'song', queue: 'queue' };

function trackItem(track) {
    return {
        title: track?.info?.title || 'Unknown',
        author: track?.info?.author || '',
        duration: track?.info?.isStream ? null : toSeconds(track?.info?.duration),
        uri: track?.info?.uri || null,
        artwork: track?.info?.artworkUrl || null,
    };
}

function nowPlaying(player) {
    const current = player?.queue?.current;
    if (!current) return { playing: false };
    return {
        playing: true,
        paused: Boolean(player.paused),
        title: current.info?.title || 'Unknown',
        author: current.info?.author || '',
        position: toSeconds(player.position),
        duration: current.info?.isStream ? null : toSeconds(current.info?.duration),
        volume: Number.isFinite(player.volume) ? player.volume : null,
        loop: LOOP_NAMES[player.repeatMode] || 'off',
        uri: current.info?.uri || null,
        artwork: current.info?.artworkUrl || null,
        queueLength: player.queue?.tracks?.length ?? 0,
    };
}

function queueState(player) {
    const tracks = player?.queue?.tracks || [];
    return {
        current: player?.queue?.current ? trackItem(player.queue.current) : null,
        tracks: tracks.slice(0, QUEUE_LIMIT).map(trackItem),
        total: tracks.length,
    };
}

function connectedNode(client) {
    return [...(client.lavalink?.nodeManager?.nodes?.values() || [])].find((node) => node.connected) || null;
}

// Search with the player when there is one (same defaults as /play),
// otherwise straight on a connected Lavalink node.
async function searchTracks(client, player, query) {
    const source = player || connectedNode(client);
    if (!source) return { error: { status: 503, message: translate(client, 'LAVALINK_UNAVAILABLE') } };
    const result = await source.search({ query }, null);
    return { result };
}

async function readQuery(client, searchParams) {
    const query = String(searchParams.get('q') || '').trim();
    if (!query) return { error: { status: 400, message: 'Missing q (what to search for).' } };
    if (query.length > 200) return { error: { status: 400, message: 'Search is limited to 200 characters.' } };
    const safety = await validatePlaybackQuery(query);
    if (!safety.allowed) return { error: { status: 400, message: translate(client, 'QUERY_NOT_ALLOWED') } };
    return { query };
}

function nowPlayingText(client, state) {
    if (!state.playing) return translate(client, 'NOTHING_PLAYING');
    return `${state.paused ? 'Paused' : 'Playing'}: ${state.title}${state.author ? ` — ${state.author}` : ''}`;
}

async function runAction(client, player, action, searchParams) {
    const guildId = player.guildId;

    switch (action) {
        case 'pause': {
            if (player.paused) {
                await player.resume();
                return { status: 200, message: translate(client, 'RESUMED') };
            }
            await player.pause();
            return { status: 200, message: translate(client, 'PAUSED') };
        }
        case 'skip': {
            const autoplayOn = client.autoplayEnabled.get(guildId) || false;
            if (player.queue.tracks.length === 0 && player.repeatMode === 'off' && !autoplayOn) {
                return { status: 409, message: translate(client, 'QUEUE_EMPTY') };
            }
            if (player.queue.tracks.length === 0 && autoplayOn) {
                await player.skip(0, false);
            } else {
                await player.skip();
            }
            return { status: 200, message: translate(client, 'SONG_SKIPPED') };
        }
        case 'back': {
            const { playPrevious } = require('./PlayerActions');
            const track = await playPrevious(player);
            return track
                ? { status: 200, message: translate(client, 'PLAYING_PREVIOUS', track.info?.title || 'Unknown') }
                : { status: 409, message: translate(client, 'NO_PREVIOUS_SONG') };
        }
        case 'stop': {
            client.autoplayEnabled.delete(guildId);
            clearGuildLifecycleTimers(guildId);
            await player.destroy();
            return { status: 200, message: translate(client, 'STOPPED_PLAYBACK'), skipUpdate: true };
        }
        case 'shuffle': {
            if (client.autoplayEnabled.get(guildId)) {
                return { status: 409, message: translate(client, 'AUTOPLAY_BLOCKS_ACTION') };
            }
            if (player.queue.tracks.length === 0) {
                return { status: 409, message: translate(client, 'QUEUE_EMPTY') };
            }
            player.queue.shuffle();
            return { status: 200, message: translate(client, 'QUEUE_SHUFFLED') };
        }
        case 'loop': {
            if (client.autoplayEnabled.get(guildId)) {
                return { status: 409, message: translate(client, 'AUTOPLAY_BLOCKS_ACTION') };
            }
            let newMode;
            let modeMessage;
            switch (player.repeatMode || 'off') {
                case 'off':
                    newMode = 'track';
                    modeMessage = translate(client, 'LOOP_TRACK_ENABLED');
                    break;
                case 'track':
                    newMode = 'queue';
                    modeMessage = translate(client, 'LOOP_QUEUE_ENABLED');
                    break;
                case 'queue':
                    newMode = 'off';
                    modeMessage = translate(client, 'LOOP_DISABLED');
                    break;
                default:
                    newMode = 'track';
                    modeMessage = translate(client, 'LOOP_TRACK_ENABLED');
            }
            player.setRepeatMode(newMode);
            return { status: 200, message: modeMessage };
        }
        case 'volume': {
            const level = parseInt(searchParams.get('level') || '', 10);
            if (!Number.isInteger(level) || level < 1 || level > 100) {
                return { status: 400, message: 'Volume must be from 1 to 100.' };
            }
            player.setVolume(level);
            return { status: 200, message: translate(client, 'VOLUME_SET', level) };
        }
        case 'play': {
            const { query, error } = await readQuery(client, searchParams);
            if (error) return error;
            const found = await searchTracks(client, player, query);
            if (found.error) return found.error;
            const res = found.result;
            if (!res?.tracks?.length) return { status: 404, message: translate(client, 'NO_RESULTS') };
            const playNext = searchParams.get('next') === '1';
            const isPlaylist = res.loadType === 'playlist';
            const added = isPlaylist ? res.tracks : [res.tracks[0]];
            player.queue.add(isPlaylist ? res.tracks : res.tracks[0], playNext ? 0 : undefined);
            if (!player.playing && !player.paused) await player.play();
            const title = isPlaylist
                ? `${res.playlist?.name || res.playlist?.title || 'Playlist'} (${added.length})`
                : added[0].info?.title || 'Unknown';
            return { status: 200, message: `${playNext ? 'Playing next' : 'Added to queue'}: ${title}` };
        }
        default:
            return { status: 404, message: 'Unknown action.' };
    }
}

function escapeHtml(text) {
    return String(text).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
}

// A top-level browser visit (a Fifine D6 website button, a bookmark) gets a
// readable page; fetch() from a plugin sends Accept: */* and gets JSON.
function wantsHtml(req) {
    return (req.headers.accept || '').includes('text/html');
}

function writeResponse(res, req, status, contentType, body, extraHeaders = {}) {
    res.writeHead(status, {
        ...CORS_HEADERS,
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...extraHeaders,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
}

function sendJson(res, req, status, payload, extraHeaders) {
    writeResponse(res, req, status, 'application/json; charset=utf-8', JSON.stringify(payload), extraHeaders);
}

function sendHtml(res, req, status, innerHtml) {
    const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BeatDock</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#eee;font:20px system-ui">${innerHtml}`;
    writeResponse(res, req, status, 'text/html; charset=utf-8', body);
}

// Command result: {"ok": true, "message"} on success, {"ok": false, "error"} otherwise.
function sendResult(res, req, status, message) {
    const text = String(message).replaceAll('**', '');
    if (wantsHtml(req)) {
        sendHtml(res, req, status, `<p>${escapeHtml(text)}</p>`);
        return;
    }
    sendJson(res, req, status, status < 400 ? { ok: true, message: text } : { ok: false, error: text });
}

function sendHistory(res, req, client, guildId) {
    const entries = guildId ? playbackHistory.list(guildId).slice(0, 15) : [];
    const inner = !guildId
        ? '<p>Set CONTROL_GUILD_ID to the Discord server id.</p>'
        : entries.length
            ? `<ol style="max-width:40rem;line-height:1.5">${entries.map((entry) => `<li>${escapeHtml(entry.title)}${entry.author ? ` — ${escapeHtml(entry.author)}` : ''}</li>`).join('')}</ol>`
            : `<p>${escapeHtml(translate(client, 'HISTORY_EMPTY'))}</p>`;
    sendHtml(res, req, guildId ? 200 : 409, inner);
}

const LOG_COLORS = { error: '#ff6b6b', warn: '#ffd166', cmd: '#c792ea', track: '#82aaff', debug: '#777' };

function sendLogs(res, req, searchParams) {
    const level = (searchParams.get('level') || '').toLowerCase();
    const lines = logger.recent(level || undefined).slice(-300).reverse();
    if (!wantsHtml(req)) {
        sendJson(res, req, 200, { lines });
        return;
    }
    const rows = lines.map((line) => `<div style="color:${LOG_COLORS[line.level] || '#ddd'};white-space:pre-wrap;border-bottom:1px solid #222;padding:2px 0">${escapeHtml(line.time.slice(11, 19))} ${escapeHtml(line.level.toUpperCase().padEnd(5))} ${escapeHtml(line.message)}</div>`).join('');
    const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BeatDock logs</title><body style="margin:0;padding:12px;background:#111;color:#ddd;font:13px ui-monospace,Menlo,Consolas,monospace"><p style="font:15px system-ui">Newest first · ${lines.length} lines · filter: <a style="color:#82aaff" href="?token=${encodeURIComponent(searchParams.get('token') || '')}">all</a> · <a style="color:#ffd166" href="?token=${encodeURIComponent(searchParams.get('token') || '')}&amp;level=warn">warnings and errors</a></p>${rows || '<p>No log lines yet.</p>'}`;
    writeResponse(res, req, 200, 'text/html; charset=utf-8', body);
}

function sendStatus(res, req, client, guildId) {
    const status = collectStatus(client, { guildId, watchdog: client.watchdog });
    if (!wantsHtml(req)) {
        sendJson(res, req, 200, status);
        return;
    }
    const ok = status.summary === 'OK';
    const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BeatDock status</title><body style="margin:0;padding:12px;background:#111;color:#ddd;font:13px ui-monospace,Menlo,Consolas,monospace"><p style="font:20px system-ui;color:${ok ? '#7bd88f' : '#ff6b6b'}">${escapeHtml(status.summary)}</p><pre style="white-space:pre-wrap">${escapeHtml(JSON.stringify(status, null, 2))}</pre>`;
    writeResponse(res, req, 200, 'text/html; charset=utf-8', body);
}

let panelHtml = null;
function readPanel() {
    if (panelHtml === null) {
        try {
            panelHtml = fs.readFileSync(PANEL_PATH, 'utf8');
        } catch (error) {
            logger.error('Could not read the web panel:', error);
            panelHtml = '';
        }
    }
    return panelHtml;
}

// The panel page holds no data; it asks for the token and then calls the
// same token-protected endpoints, so serving it without a token is safe.
function sendPanel(res, req) {
    const html = readPanel();
    if (!html) {
        sendJson(res, req, 500, { ok: false, error: 'panel missing' });
        return;
    }
    writeResponse(res, req, 200, 'text/html; charset=utf-8', html, {
        'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'Referrer-Policy': 'no-referrer',
    });
}

function createRemoteControlServer(client, options = {}) {
    const env = options.env || process.env;
    const token = String(options.token ?? env.CONTROL_TOKEN ?? '').trim();
    if (!token) return null;

    const port = Number(options.port ?? env.CONTROL_PORT ?? DEFAULT_PORT);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Invalid CONTROL_PORT: ${env.CONTROL_PORT}`);
    }

    // Default: run the normal graceful shutdown. Docker's restart policy
    // (unless-stopped) then starts a fresh bot process.
    const restart = options.restart || (() => process.kill(process.pid, 'SIGTERM'));
    const actionTimeoutMs = options.actionTimeoutMs ?? ACTION_TIMEOUT_MS;
    let restarting = false;

    const server = http.createServer(async (req, res) => {
        try {
            if (req.method === 'OPTIONS') {
                res.writeHead(204, {
                    ...CORS_HEADERS,
                    // Chrome's Private Network Access preflight for pages calling a LAN address.
                    'Access-Control-Allow-Private-Network': 'true',
                    'Access-Control-Max-Age': '600',
                });
                res.end();
                return;
            }
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                sendJson(res, req, 405, { ok: false, error: 'method not allowed' }, { Allow: 'GET, HEAD, OPTIONS' });
                return;
            }

            let url;
            try {
                url = new URL(req.url, 'http://127.0.0.1');
            } catch {
                sendJson(res, req, 400, { ok: false, error: 'bad request' });
                return;
            }

            const firstSegment = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase();
            if (firstSegment === 'panel') {
                sendPanel(res, req);
                return;
            }
            // A browser opening the bare address without a token lands on the panel.
            if (!firstSegment && !url.searchParams.get('token') && !req.headers.authorization && wantsHtml(req)) {
                res.writeHead(302, { ...CORS_HEADERS, Location: '/panel', 'Cache-Control': 'no-store' });
                res.end();
                return;
            }

            const header = req.headers.authorization || '';
            const bearer = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
            const provided = url.searchParams.get('token') || bearer;
            if (!tokensMatch(provided, token)) {
                sendJson(res, req, 401, { ok: false, error: 'unauthorized' });
                return;
            }

            const parts = url.pathname.split('/').filter(Boolean);
            const action = (parts[0] || 'nowplaying').toLowerCase();
            if (action === 'volume' && parts[1] && !url.searchParams.get('level')) {
                url.searchParams.set('level', parts[1]);
            }
            if (!ACTIONS.has(action)) {
                sendJson(res, req, 404, { ok: false, error: 'unknown action' });
                return;
            }

            // Handled before any player lookup or guild lock, so it still works
            // when the bot is wedged on a player.
            if (action === 'restart') {
                if (req.method === 'HEAD') {
                    sendResult(res, req, 200, 'Ready');
                    return;
                }
                if (restarting) {
                    sendResult(res, req, 202, 'Already restarting');
                    return;
                }
                restarting = true;
                logger.cmd('Remote /restart requested');
                sendResult(res, req, 202, 'Restarting BeatDock. It will be back in about 15 seconds.');
                setTimeout(restart, RESTART_DELAY_MS);
                return;
            }

            const guildId = resolveGuildId(client, env);
            // Read-only diagnostics skip the player lock so they answer even
            // while a command is stuck.
            if (action === 'status') {
                sendStatus(res, req, client, guildId);
                return;
            }
            if (action === 'logs') {
                sendLogs(res, req, url.searchParams);
                return;
            }
            if (action === 'history') {
                if (url.searchParams.get('format') === 'json') {
                    sendJson(res, req, guildId ? 200 : 409, guildId
                        ? { entries: playbackHistory.list(guildId).slice(0, 30) }
                        : { ok: false, error: 'Set CONTROL_GUILD_ID to the Discord server id.' });
                    return;
                }
                sendHistory(res, req, client, guildId);
                return;
            }

            const player = guildId ? client.lavalink.getPlayer(guildId) : null;
            if (action === 'queue') {
                sendJson(res, req, 200, queueState(player));
                return;
            }
            if (action === 'search') {
                const { query, error } = await readQuery(client, url.searchParams);
                if (error) {
                    sendResult(res, req, error.status, error.message);
                    return;
                }
                const found = await withTimeout(searchTracks(client, player, query), SEARCH_TIMEOUT_MS);
                if (found.status === 504) {
                    sendJson(res, req, 504, { ok: false, error: 'Timed out' });
                    return;
                }
                if (found.error) {
                    sendResult(res, req, found.error.status, found.error.message);
                    return;
                }
                const result = found.result;
                sendJson(res, req, 200, {
                    loadType: result?.loadType || 'empty',
                    playlist: result?.loadType === 'playlist' ? (result.playlist?.name || result.playlist?.title || 'Playlist') : null,
                    tracks: (result?.tracks || []).slice(0, result?.loadType === 'playlist' ? QUEUE_LIMIT : SEARCH_LIMIT).map(trackItem),
                });
                return;
            }
            if (action === 'nowplaying') {
                const state = nowPlaying(player);
                if (wantsHtml(req)) {
                    sendHtml(res, req, 200, `<p>${escapeHtml(nowPlayingText(client, state))}</p>`);
                } else {
                    sendJson(res, req, 200, state);
                }
                return;
            }

            if (!guildId) {
                const activePlayers = [...(client.lavalink?.players?.values() || [])];
                const message = activePlayers.length > 1
                    ? 'Set CONTROL_GUILD_ID to the Discord server id.'
                    : translate(client, 'NOTHING_PLAYING');
                sendResult(res, req, 409, message);
                return;
            }
            if (!player) {
                // The web can't join a voice channel for you; /play in Discord does.
                const message = action === 'play'
                    ? 'The bot has to be in a voice channel first. Start something with /play in Discord.'
                    : translate(client, 'NOTHING_PLAYING');
                sendResult(res, req, 409, message);
                return;
            }

            // The inner timeout frees the guild lock if Lavalink stalls; the
            // outer one bounds time spent waiting behind an earlier request.
            const timeoutMs = action === 'play' ? SEARCH_TIMEOUT_MS : actionTimeoutMs;
            const result = await withTimeout(
                withLock(guildId, () => withTimeout(runAction(client, player, action, url.searchParams), timeoutMs)),
                timeoutMs,
            );

            if (!result.skipUpdate && result.status < 400) {
                schedulePlayerUpdate(client, guildId, 100);
            }
            logger.cmd(`Remote /${action} for guild ${guildId}${result.status === 504 ? ' (timed out)' : ''}`);
            sendResult(res, req, result.status, result.message);
        } catch (error) {
            logger.error('Remote control request failed:', error);
            if (!res.headersSent) sendJson(res, req, 500, { ok: false, error: 'something went wrong' });
        }
    });

    // Never let a slow or idle client hold a socket open.
    server.headersTimeout = 5000;
    server.requestTimeout = 5000;
    server.keepAliveTimeout = 5000;

    return { server, port };
}

function startRemoteControl(client, options = {}) {
    const created = createRemoteControlServer(client, options);
    if (!created) return Promise.resolve(null);

    const { server, port } = created;
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '0.0.0.0', () => {
            server.removeAllListeners('error');
            const address = server.address();
            logger.info(`Remote control listening on port ${address.port}`);
            resolve(server);
        });
    });
}

module.exports = {
    startRemoteControl,
    createRemoteControlServer,
    tokensMatch,
    resolveGuildId,
    nowPlaying,
};

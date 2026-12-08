const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const DEFAULT_LIMIT = 50;
const DEFAULT_DEDUPE_MS = 20000;
const MAX_TEXT = 200;

function clampText(value) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
}

function createPlaybackHistory({
    filePath = process.env.HISTORY_PATH || path.join(process.cwd(), 'data', 'playback-history.json'),
    limit = parseInt(process.env.HISTORY_LIMIT || String(DEFAULT_LIMIT), 10),
    dedupeMs = DEFAULT_DEDUPE_MS,
} = {}) {
    const maxEntries = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : DEFAULT_LIMIT;
    let warned = false;

    function load() {
        try {
            const raw = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
            return parsed;
        } catch (error) {
            if (error.code !== 'ENOENT') {
                logger.warn('Could not read playback history:', error.message);
            }
            return {};
        }
    }

    function save(data) {
        try {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            const temporary = `${filePath}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify(data));
            fs.renameSync(temporary, filePath);
            warned = false;
        } catch (error) {
            if (!warned) {
                logger.warn('Could not save playback history:', error.message);
                warned = true;
            }
        }
    }

    function record(guildId, track, playedAt = Date.now()) {
        const id = String(guildId || '').trim();
        const title = clampText(track?.info?.title);
        if (!id || !title) return null;

        const entry = {
            title,
            author: clampText(track.info?.author),
            uri: clampText(track.info?.uri),
            durationMs: Number.isFinite(track.info?.duration) ? track.info.duration : 0,
            playedAt,
        };

        const data = load();
        const existing = Array.isArray(data[id]) ? data[id] : [];
        const latest = existing[0];
        const sameTrack = latest && latest.uri && entry.uri
            ? latest.uri === entry.uri
            : latest && latest.title === entry.title && latest.author === entry.author;
        if (sameTrack && playedAt - latest.playedAt < dedupeMs) return latest;

        data[id] = [entry, ...existing].slice(0, maxEntries);
        save(data);
        return entry;
    }

    function list(guildId) {
        const id = String(guildId || '').trim();
        const entries = load()[id];
        return Array.isArray(entries) ? entries : [];
    }

    return { record, list, filePath, maxEntries };
}

const playbackHistory = createPlaybackHistory();

module.exports = {
    createPlaybackHistory,
    playbackHistory,
};

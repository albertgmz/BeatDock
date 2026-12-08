// Playback history store. No Discord connection. Run: node scripts/test-playback-history.js

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlaybackHistory } = require('../src/utils/playbackHistory');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beatdock-history-'));
const filePath = path.join(dir, 'history.json');
const history = createPlaybackHistory({ filePath, limit: 3, dedupeMs: 20000 });

let failed = 0;
function check(name, fn) {
    try {
        fn();
        console.log(`  ok  - ${name}`);
    } catch (error) {
        failed++;
        console.error(`FAIL - ${name}\n      ${error.message}`);
    }
}

check('saves a played track', () => {
    history.record('guild', { info: { title: 'Song', author: 'Artist', uri: 'https://example.com/a', duration: 180000 } }, 1_000);
    const [entry] = history.list('guild');
    assert.equal(entry.title, 'Song');
    assert.equal(entry.author, 'Artist');
    assert.equal(entry.durationMs, 180000);
});

check('ignores the same track starting again immediately', () => {
    history.record('guild', { info: { title: 'Song', author: 'Artist', uri: 'https://example.com/a', duration: 180000 } }, 5_000);
    assert.equal(history.list('guild').length, 1);
});

check('keeps a later play of the same track', () => {
    history.record('guild', { info: { title: 'Song', author: 'Artist', uri: 'https://example.com/a', duration: 180000 } }, 30_000);
    assert.equal(history.list('guild').length, 2);
    assert.equal(history.list('guild')[0].playedAt, 30_000);
});

check('keeps the newest entries up to the limit', () => {
    history.record('guild', { info: { title: 'Two', uri: 'https://example.com/b' } }, 40_000);
    history.record('guild', { info: { title: 'Three', uri: 'https://example.com/c' } }, 50_000);
    history.record('guild', { info: { title: 'Four', uri: 'https://example.com/d' } }, 60_000);
    const titles = history.list('guild').map((entry) => entry.title);
    assert.deepEqual(titles, ['Four', 'Three', 'Two']);
});

check('keeps servers separate and survives a new store on the same file', () => {
    history.record('other', { info: { title: 'Elsewhere', uri: 'https://example.com/e' } }, 70_000);
    const reloaded = createPlaybackHistory({ filePath, limit: 3 });
    assert.equal(reloaded.list('other')[0].title, 'Elsewhere');
    assert.equal(reloaded.list('guild').length, 3);
    assert.equal(reloaded.list('missing').length, 0);
});

fs.rmSync(dir, { recursive: true, force: true });
if (failed) process.exit(1);
console.log(`\n${5 - failed} playback history checks passed`);

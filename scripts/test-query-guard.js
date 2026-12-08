// Link normalisation for /play. No network. Run: node scripts/test-query-guard.js

const assert = require('node:assert/strict');
const { normalizePlaybackQuery } = require('../src/utils/queryGuard');

const cases = [
    ['youtube.com/watch?v=nsks6I5IE2U&list=RDnsks6I5IE2U&start_radio=1', 'https://youtube.com/watch?v=nsks6I5IE2U&list=RDnsks6I5IE2U&start_radio=1'],
    ['www.youtube.com/watch?v=abc', 'https://www.youtube.com/watch?v=abc'],
    ['music.youtube.com/watch?v=abc', 'https://music.youtube.com/watch?v=abc'],
    ['youtu.be/abc', 'https://youtu.be/abc'],
    ['  youtu.be/abc  ', 'https://youtu.be/abc'],
    ['https://youtube.com/watch?v=abc', 'https://youtube.com/watch?v=abc'],
    ['http://example.com/a', 'http://example.com/a'],
    ['Rooney - Iron Man Armored Adventures Theme', 'Rooney - Iron Man Armored Adventures Theme'],
    ['AC/DC', 'AC/DC'],
    ['beatles', 'beatles'],
    ['youtube.com', 'youtube.com'],
    ['ytsearch:youtube.com/x', 'ytsearch:youtube.com/x'],
    ['play youtube.com/x', 'play youtube.com/x'],
];

let failed = 0;
for (const [input, expected] of cases) {
    try {
        assert.equal(normalizePlaybackQuery(input), expected);
        console.log(`  ok  - ${JSON.stringify(input)}`);
    } catch (error) {
        failed++;
        console.error(`FAIL - ${JSON.stringify(input)}\n      ${error.message}`);
    }
}

if (failed) process.exit(1);
console.log(`\n${cases.length} query guard checks passed`);

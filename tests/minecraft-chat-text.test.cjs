'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wrapForGameChat } = require('../plugins/minecraft-bot/channel.js');

test('keeps a leading slash visible as ordinary chat after Markdown formatting', () => {
    assert.deepEqual(wrapForGameChat('/\n# `/`\n> /'), ['· /', '· /', '· /']);
});

test('protects leading slashes on wrapped lines without exceeding the chat limit', () => {
    const fullLine = 'a'.repeat(256);
    const slashLine = '/' + '·'.repeat(255);
    assert.deepEqual(wrapForGameChat(fullLine + slashLine), [fullLine, '· /' + '·'.repeat(253), '··']);
    assert.deepEqual(wrapForGameChat('text, /····', 8), ['text,', '· /····']);
    assert.deepEqual(wrapForGameChat('//', 2), ['·/', '·/']);
    assert.throws(() => wrapForGameChat('/', 1), RangeError);
});

test('preserves slashes within ordinary chat text', () => {
    assert.deepEqual(wrapForGameChat('left/right · 1/2'), ['left/right · 1/2']);
    assert.deepEqual(wrapForGameChat('ab', 1), ['a', 'b']);
});

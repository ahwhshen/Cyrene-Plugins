'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');
const path = require('node:path');
const plugin = require('../plugins/minecraft-bot/index.cjs').default;
const { BotBridge } = require('../plugins/minecraft-bot/bot-bridge.js');
const { wrapForGameChat } = require('../plugins/minecraft-bot/channel.js');

for (const [version, limit] of [['fixture-legacy', 100], ['fixture-modern', 256]]) {
    test('the runtime reports the negotiated chat limit for ' + version, async () => {
        const runtime = path.join(__dirname, '../plugins/minecraft-bot/runtime/bot-runtime/src/index.mjs');
        const fixture = path.join(__dirname, 'fixtures/minecraft-runtime-offline.cjs');
        const proc = fork(runtime, [], { execArgv: ['--require', fixture], silent: true });
        const closed = once(proc, 'close');
        const output = readline.createInterface({ input: proc.stdout });
        const timer = setTimeout(() => proc.kill(), 5000);
        proc.stderr.resume();
        try {
            proc.stdin.write(JSON.stringify({ type: 'connect', host: 'fixture', username: 'fixture', version }) + '\n');
            for await (const line of output) {
                const message = JSON.parse(line);
                if (message.type === 'connected') {
                    assert.equal(message.chatLineLimit, limit);
                    return;
                }
            }
            assert.fail('offline runtime exited before reporting its chat limit');
        } finally {
            clearTimeout(timer);
            if (proc.exitCode === null && proc.signalCode === null) proc.stdin.end();
            await closed;
        }
    });
}

test('channel and say tool wrap normal text for the current connection, including older runtimes', async t => {
    const tools = new Map();
    let channel;
    await plugin.register({
        deps: {}, storage: { get() {}, set() {} }, log() {}, registerIpc() {}, registerPromptProvider() {},
        registerChannelAdapter(adapter) { channel = adapter; }, registerTool(tool) { tools.set(tool.id, tool); },
        onDispose(fn) { t.after(fn); },
    });
    const bridge = channel.bridge;
    const sent = [];
    bridge.sendChatLine = async line => { sent.push(line); };
    const first = '甲'.repeat(99);
    const text = first + '🙂好';
    for (const announced of [256, 100, undefined]) {
        bridge.handleBotMessage({ type: 'connected', username: 'fixture', chatLineLimit: announced });
        const expected = announced === 256 ? [text] : [first, '🙂好'];
        assert.deepEqual(await channel.send({ parts: [{ kind: 'text', text }] }), { ok: true });
        assert.deepEqual(sent.splice(0), expected);
        await tools.get('minecraft-bot_say').execute({ message: text });
        assert.deepEqual(sent.splice(0), expected);
        bridge.handleBotMessage({ type: 'end', reason: 'fixture' });
    }
});

test('hard wrapping respects UTF-16 wire length without cutting an emoji in half', () => {
    for (const width of [100, 256]) {
        const first = '文'.repeat(width - 1);
        assert.deepEqual(wrapForGameChat(first + '🙂', width), [first, '🙂']);
    }
    assert.throws(() => wrapForGameChat('🙂', 1), RangeError);
});

test('one raw queue item must fit a single wire line', async () => {
    const bridge = new BotBridge(() => {});
    const sent = [];
    bridge.send = msg => { sent.push(msg.message); return true; };
    bridge.handleBotMessage({ type: 'connected', username: 'fixture' });
    try {
        await assert.rejects(bridge.sendChatLine('a'.repeat(101)));
        await assert.rejects(bridge.sendChatLine('hello\nworld'));
        assert.deepEqual(sent, []);
        await bridge.sendChatLine('b'.repeat(100));
        assert.deepEqual(sent, ['b'.repeat(100)]);
    } finally {
        await bridge.dispose();
    }
});

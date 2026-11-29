'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { BotBridge } = require('../plugins/minecraft-bot/bot-bridge.js');
const { MinecraftChannelAdapter } = require('../plugins/minecraft-bot/channel.js');

const fixtureValue = 'fixture-value';
function session() {
    const logs = [];
    const bridge = new BotBridge(line => logs.push(line));
    bridge.opts = { password: fixtureValue };
    bridge.state = 'connected';
    bridge.connectedAt = Date.now();
    bridge.userStopped = false;
    return { bridge, logs };
}

for (const [type, field] of [['kicked', 'reason'], ['end', 'reason'], ['connect_error', 'error']]) {
    test(type + ' clears pending work, masks diagnostics and releases the password', async () => {
        const { bridge, logs } = session();
        bridge.send = () => true;
        const pending = bridge.getInventory();
        try {
            bridge.handleBotMessage({ type, [field]: 'reason ' + fixtureValue });
            assert.equal(bridge.status().state, 'disconnected');
            assert.equal(bridge.opts?.password, undefined);
            assert.match(bridge.status().lastError, /reason \*\*\*/);
            assert.ok(!JSON.stringify([bridge.status(), logs]).includes(fixtureValue));
            await assert.rejects(pending, /reason \*\*\*/);
        } finally {
            bridge.failPendingWaiters('test finished');
            await pending.catch(() => {});
        }
    });
}

test('password only survives an actual automatic retry', async () => {
    for (const action of ['disconnect', 'dispose']) {
        const { bridge } = session();
        let retry = false;
        bridge.scheduleRestart = () => { retry = true; };
        bridge.onChildExit(1);
        assert.ok(retry);
        assert.equal(bridge.opts.password, fixtureValue);
        await bridge[action]();
        assert.equal(bridge.opts?.password, undefined);
    }
    const { bridge } = session();
    bridge.restartCount = 3;
    bridge.onChildExit(1);
    assert.equal(bridge.opts?.password, undefined);
});

test('channel returns runtime failures and stops a partial response after the server ends', async t => {
    const runtime = await mkdtemp(path.join(tmpdir(), 'minecraft-bridge-test-'));
    t.after(() => rm(runtime, { recursive: true, force: true }));
    await mkdir(path.join(runtime, 'src'));
    // Local newline-delimited IPC only. The fixture stays alive after end until the bridge shuts it down.
    await writeFile(path.join(runtime, 'src', 'index.mjs'), [
        "import { createInterface } from 'node:readline';",
        "const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');",
        "createInterface({input:process.stdin}).on('line', line => {",
        "  const msg = JSON.parse(line);",
        "  if (msg.type === 'connect') {",
        "    if (msg.host !== 'refused') send({type:'connected', username:'fixture', chatReceipts:true});",
        "    else { send({type:'connect_error',error:'fixture rejection ' + msg.password}); send({type:'log',message:'late ' + msg.password}); }",
        "  }",
        "  if (msg.type === 'shutdown') process.exit(0);",
        "  if (msg.type === 'say') {",
        "    if (msg.message === 'rejected') send({type:'resp', reqId:msg.reqId, ok:false, error:'fixture rejection'});",
        "    else { send({type:'resp', reqId:msg.reqId, ok:true}); send({type:'end',reason:'fixture end'}); }",
        "  }",
        "});",
    ].join('\n'));
    const logs = [];
    const bridge = new BotBridge(line => logs.push(line));
    t.after(() => bridge.disconnect());
    const opts = { runtimePath: runtime, host: 'fixture', username: 'fixture', password: fixtureValue };
    await bridge.connect(opts);
    const channel = new MinecraftChannelAdapter(bridge);
    const send = text => channel.send({parts:[{kind:'text', text}]});
    assert.deepEqual(await send('rejected'), {ok:false, error:'fixture rejection'});
    const result = await send('first\nsecond');
    assert.equal(result.ok, false);
    assert.match(result.error, /1/);
    assert.equal(bridge.opts?.password, undefined);
    assert.equal(opts.password, fixtureValue);
    await bridge.connect(opts);
    assert.equal(bridge.status().state, 'connected');
    await bridge.disconnect();
    await assert.rejects(bridge.connect({...opts, host:'refused'}), /fixture rejection \*\*\*/);
    assert.ok(!JSON.stringify(logs).includes(fixtureValue));
    assert.equal(bridge.opts?.password, undefined);
});
test('a bundled runtime returns a correlated chat error when offline', async () => {
    const { spawnSync } = require('node:child_process');
    const runtime = path.join(__dirname, '../plugins/minecraft-bot/runtime/bot-runtime/src/index.mjs');
    const input = [{type:'say', reqId:4, message:'fixture'}, {type:'say', message:'legacy'}, {type:'shutdown'}];
    const proc = spawnSync(process.execPath, [runtime], {input: input.map(msg => JSON.stringify(msg)).join('\n') + '\n', encoding:'utf8', timeout:5000});
    assert.equal(proc.status, 0, proc.stderr);
    const replies = proc.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.ok(replies.some(msg => msg.type === 'resp' && msg.reqId === 4 && msg.ok === false));
    assert.ok(replies.some(msg => msg.type === 'say_result' && msg.ok === false));
});

test('the exact ten-line limit preserves the final line', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const sent = [];
    const channel = new MinecraftChannelAdapter({
        connectionNumber: 1,
        status: () => ({state:'connected'}),
        sendChatLine: async line => sent.push(line),
    });
    const lines = Array.from({length:10}, (_, i) => 'line' + (i + 1));
    const delivered = channel.send({parts:[{kind:'text',text:lines.join('\n')}]});
    for (let i = 1; i < lines.length; i++) {
        await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.tick(1200);
    }
    assert.deepEqual(await delivered, {ok:true});
    assert.deepEqual(sent, lines);
});

for (const [text, expected] of [
    ['only', {ok:true}],
    ['first\nsecond', {ok:false, error:'机器人已断开，剩余 1 行未发出'}],
]) {
    test('an acknowledged ' + (text.includes('\n') ? 'first line' : 'single line') + ' survives end in the same event turn', async () => {
        const bridge = new BotBridge(() => {});
        bridge.handleBotMessage({type:'connected',username:'fixture',chatReceipts:true});
        const sent = [];
        bridge.send = msg => { sent.push(msg); return true; };
        const channel = new MinecraftChannelAdapter(bridge);
        const result = channel.send({parts:[{kind:'text',text}]});
        assert.equal(sent.length,1);
        // Consecutive JSON lines from one chunk are handled before promise continuations run.
        bridge.handleBotMessage({type:'resp',reqId:sent[0].reqId,ok:true});
        bridge.handleBotMessage({type:'end',reason:'fixture end'});
        assert.deepEqual(await result, expected);
        assert.equal(sent.length,1);
    });
}

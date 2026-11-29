'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: turn } = require('node:timers/promises');
const { BotBridge } = require('../plugins/minecraft-bot/bot-bridge.js');
const { GoalRunner } = require('../plugins/minecraft-bot/goal-runner.js');
const { createGoalTools } = require('../plugins/minecraft-bot/goal-tools.js');

function session(t, limit, summary, receipts = false) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const bridge = new BotBridge(() => {});
    const sent = [];
    bridge.send = msg => {
        if (msg.type === 'say') sent.push({ text: msg.message, reqId: msg.reqId });
        return true;
    };
    bridge.handleBotMessage({ type: 'connected', username: 'fixture', chatLineLimit: limit, chatReceipts: receipts });
    const storage = new Map();
    const runner = new GoalRunner(bridge, {
        runGoal: async () => ({ text: summary, rounds: 1, terminal: { status: 'success' } }),
    }, storage, () => {});
    t.after(() => bridge.dispose());
    return { bridge, runner, sent, storage };
}

async function advanceChat(t, intervals) {
    await turn();
    for (let i = 0; i < intervals; i++) {
        t.mock.timers.tick(1200);
        await turn();
    }
}

test('a completed goal broadcasts a short two-line report and preserves its terminal record', async t => {
    const { runner, sent, storage } = session(t, 100, '检查完毕\n房间整洁');
    runner.start('检查房间');
    await advanceChat(t, 1);
    assert.deepEqual(sent.map(line => line.text), ['任务报告：检查完毕', '房间整洁']);
    assert.equal(storage.get('goalRunRecord').terminal.status, 'success');
});

for (const limit of [100, 256]) {
    test('goal reports preserve emoji and cap output on the ' + limit + '-unit protocol', async t => {
        const prefix = '任务报告：';
        const opening = '好'.repeat(limit - prefix.length - 1);
        const summary = opening + '🙂' + '好'.repeat(limit * 6);
        const { runner, sent } = session(t, limit, summary);
        runner.start('查看进度');
        await advanceChat(t, 7);
        const lines = sent.map(item => item.text);
        assert.equal(lines.length, 6);
        assert.equal(lines[0], prefix + opening);
        assert.ok(lines[1].startsWith('🙂'));
        assert.ok(lines.every(line => line.length <= limit && line.isWellFormed()));
    });
}

test('the remaining goal report stays with its original connection', async t => {
    const { bridge, runner, sent } = session(t, 100, '第一行\n第二行', true);
    runner.start('播报进度');
    await turn();
    assert.deepEqual(sent.map(item => item.text), ['任务报告：第一行']);
    bridge.handleBotMessage({ type: 'resp', reqId: sent[0].reqId, ok: true });
    bridge.handleBotMessage({ type: 'end', reason: 'fixture' });
    bridge.handleBotMessage({ type: 'connected', username: 'new fixture', chatLineLimit: 256 });
    await bridge.sendChatLine('新连接');
    await advanceChat(t, 2);
    assert.deepEqual(sent.map(item => item.text), ['任务报告：第一行', '新连接']);
});

for (const entry of ['goal_say', '!say']) {
    test(entry + ' sends long ordinary progress text using the current line limit', async t => {
        const { bridge, runner, sent } = session(t, 100, '');
        const first = '进'.repeat(100);
        const text = first + '🙂';
        const tool = createGoalTools(bridge, new AbortController().signal).find(item => item.id === 'minecraft-bot_goal_say');
        const reply = entry === 'goal_say' ? tool.execute({ message: text }) : runner.execute('!say ' + text);
        const completed = Promise.allSettled([reply]);
        await advanceChat(t, 1);
        assert.equal((await completed)[0].status, 'fulfilled');
        assert.deepEqual(sent.map(item => item.text), [first, '🙂']);
    });
}

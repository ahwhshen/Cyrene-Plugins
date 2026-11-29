'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: turn } = require('node:timers/promises');
const plugin = require('../plugins/minecraft-bot/index.cjs').default;
const { BotBridge } = require('../plugins/minecraft-bot/bot-bridge.js');

function record(bridge) {
    const lines = [];
    bridge.send = msg => {
        if (msg.type === 'say') lines.push([msg.message, Date.now()]);
        return true;
    };
    bridge.handleBotMessage({type:'connected', username:'fixture'});
    return lines;
}

test('the channel and say tool share one pace across consecutive and concurrent calls', async t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
    const tools = new Map();
    let channel;
    const cleanup = [];
    await plugin.register({
        deps:{}, storage:{get(){},set(){}}, log(){}, registerIpc(){}, registerPromptProvider(){},
        registerTool(tool){tools.set(tool.id,tool)}, registerChannelAdapter(adapter){channel=adapter}, onDispose(fn){cleanup.push(fn)},
    });
    t.after(async () => { for (const fn of cleanup.reverse()) await fn(); });
    const sent = record(channel.bridge);
    const say = text => tools.get('minecraft-bot_say').execute({message:text});
    const channelReply = channel.send({parts:[{kind:'text',text:'one\ntwo'}]});
    const toolReply = say('three\nfour');
    await turn();
    assert.equal(sent.length, 1);
    for (let i = 0; i < 3; i++) {
        t.mock.timers.tick(1199);
        await turn();
        assert.equal(sent.length, i+1);
        t.mock.timers.tick(1);
        await turn();
    }
    assert.deepEqual(await channelReply, {ok:true});
    await toolReply;
    const last = say('five');
    await turn();
    assert.equal(sent.length,4);
    t.mock.timers.tick(1200);
    await last;
    assert.deepEqual(sent.map(x=>x[1]), [10000,11200,12400,13600,14800]);
    assert.deepEqual(sent.map(x=>x[0]), ['one','three','two','four','five']);
});

test('queued public chat is bounded and canceled before switching to another connection', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const bridge = new BotBridge(() => {});
    const sent = record(bridge);
    await bridge.sendChatLine('first');
    const waiting = Array.from({length:10}, (_,i) => bridge.sendChatLine('old ' + i));
    const results = Promise.allSettled(waiting);
    await assert.rejects(bridge.sendChatLine('overflow'));
    await bridge.disconnect();
    assert.equal((await results).filter(item => item.status === 'rejected').length,10);
    bridge.handleBotMessage({type:'connected', username:'new fixture'});
    await bridge.sendChatLine('new');
    t.mock.timers.tick(24000);
    assert.deepEqual(sent.map(x=>x[0]), ['first','new']);
    await bridge.dispose();
});

test('a remote end cancels both the active receipt and queued text without unlocking the new session', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const bridge = new BotBridge(() => {});
    const sent = [];
    let oldRequestId;
    bridge.handleBotMessage({type:'connected',username:'old',chatReceipts:true});
    bridge.send = ({message,reqId}) => {
        sent.push(message);
        oldRequestId = reqId;
        return true;
    };
    const active = bridge.sendChatLine('active');
    const queued = bridge.sendChatLine('waiting');
    const oldResults = Promise.allSettled([active,queued]);
    t.mock.timers.tick(2400);
    assert.deepEqual(sent,['active']);
    bridge.handleBotMessage({type:'end',reason:'fixture disconnected'});
    assert.ok((await oldResults).every(result => result.status === 'rejected'));
    bridge.handleBotMessage({type:'connected',username:'new'});
    bridge.send = msg => {sent.push(msg.message);return true};
    await bridge.sendChatLine('new first');
    bridge.say('new report');
    bridge.handleBotMessage({type:'resp',reqId:oldRequestId,ok:true});
    await turn();
    assert.deepEqual(sent,['active','new first']);
    t.mock.timers.tick(1200);
    await turn();
    assert.deepEqual(sent,['active','new first','new report']);
    await bridge.dispose();
});

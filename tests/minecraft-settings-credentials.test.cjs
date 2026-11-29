'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../plugins/minecraft-bot/ui.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

async function openPanel(onConnect) {
    const elements = new Map();
    function getElementById(id) {
        if (!elements.has(id)) {
            const listeners = new Map();
            elements.set(id, {
                value: '', textContent: '', style: {},
                addEventListener: (event, callback) => listeners.set(event, callback),
                fire: (event, data = {}) => listeners.get(event)?.(data),
            });
        }
        return elements.get(id);
    }
    let state = 'disconnected';
    const ipcRenderer = { async invoke(channel, payload) {
        if (channel.endsWith(':connect')) {
            await onConnect(payload);
            state = 'connected';
        }
        if (channel.endsWith(':disconnect')) state = 'disconnected';
        if (channel.endsWith(':status')) return { status: { state } };
        return Promise.resolve(null);
    } };
    vm.runInNewContext(script, {
        require: () => ({ ipcRenderer }), document: { getElementById },
        setTimeout() {}, setInterval() {},
    });
    await new Promise(resolve => setImmediate(resolve));
    return getElementById;
}

for (const outcome of ['success', 'failure']) {
    test('the panel clears the submitted password during and after connection ' + outcome, async () => {
        const fixture = randomUUID();
        const pending = Promise.withResolvers();
        const sent = [];
        const el = await openPanel(payload => {
            assert.ok(el('password').value === '', 'IPC received the request before the field was cleared');
            sent.push({ matches: payload.password === fixture, empty: payload.password === '', host: payload.host });
            return sent.length === 1 ? pending.promise : Promise.resolve();
        });
        el('host').value = 'first.example';
        el('password').value = fixture;
        el('password').fire('input');
        const connecting = el('btnConnect').fire('click');
        assert.ok(el('password').value === '', 'submitted password remained in the panel');
        assert.ok(el('host').disabled);
        await el('btnConnect').fire('click');
        assert.equal(sent.length, 1);
        if (outcome === 'failure') pending.reject(new Error('connection error ' + fixture));
        else pending.resolve();
        await connecting;
        assert.ok(el('password').value === '');
        assert.ok(!el('msg').textContent.includes(fixture), 'diagnostics exposed the submitted value');
        if (outcome === 'success') await el('btnDisconnect').fire('click');
        await new Promise(resolve => setImmediate(resolve));
        el('host').value = 'second.example';
        el('host').fire('input');
        await el('btnConnect').fire('click');
        assert.deepEqual(sent, [
            { matches: true, empty: false, host: 'first.example' },
            { matches: false, empty: true, host: 'second.example' },
        ]);
    });
}

test('server edits discard unsubmitted credentials; missing-host validation keeps the form editable', async () => {
    const fixture = randomUUID();
    let connects = 0;
    const el = await openPanel(() => { connects++; });
    el('password').value = fixture;
    await el('btnConnect').fire('click');
    assert.equal(connects, 0);
    assert.ok(el('password').value === fixture);
    assert.match(el('msg').textContent, /服务器地址/);
    for (const [field, next] of [['host', 'other.example'], ['port', '25566']]) {
        el('host').value = 'first.example';
        el('password').value = fixture;
        el('password').fire('input');
        el(field).value = next;
        el(field).fire('input');
        assert.ok(el('password').value === '', 'server edit kept the previous credential');
    }
});

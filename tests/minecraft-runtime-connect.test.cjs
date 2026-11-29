'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');

async function runFixture(options, expectedLine = '') {
    const runtime = path.join(__dirname, '../plugins/minecraft-bot/runtime/bot-runtime/src/index.mjs');
    const fixture = path.join(__dirname, 'fixtures/minecraft-runtime-offline.cjs');
    const proc = fork(runtime, [], {
        execArgv: ['--require', fixture],
        silent: true,
        env: { ...process.env, MC_FIXTURE_EXPECTED_LINE: expectedLine },
    });
    const closed = once(proc, 'close');
    // Test output contains only the comparison result, even when an assertion fails.
    proc.stderr.resume();
    proc.stdout.resume();
    let timer;
    try {
        const message = once(proc, 'message').then(([value]) => value);
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                proc.kill();
                reject(new Error('fixture timed out'));
            }, 6000);
        });
        proc.stdin.write(JSON.stringify({type:'connect',host:'fixture',port:1,username:'fixture',...options}) + '\n');
        return await Promise.race([message, closed.then(() => { throw new Error('runtime exited before response'); }), timeout]);
    } finally {
        clearTimeout(timer);
        if (proc.exitCode === null && proc.signalCode === null) proc.stdin.end(JSON.stringify({type:'shutdown'}) + '\n');
        await closed;
    }
}

test('automatic negotiation can reach login before protocol features were available at connect', async () => {
    assert.deepEqual(await runFixture({}), {negotiated:true});
});

test('login templates insert placeholder metacharacters literally', async () => {
    // Synthetic input only. Both the default and a repeated placeholder must preserve every character.
    const marker = ['fixture', '$&', '$$', '$' + String.fromCharCode(96), "$'"].join('-');
    await Promise.all([
        [undefined, '/serverpass ' + marker],
        ['/login {password} {password}', '/login ' + marker + ' ' + marker],
        ['/login', '/login ' + marker],
    ].map(async ([loginCommand, expected]) => {
        const result = await runFixture({version:'fixture',password:marker,loginCommand}, expected);
        assert.deepEqual(result, {matched:true});
    }));
});

'use strict';

// Isolate the runtime entry point from network clients and installed game dependencies.
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
    switch (id) {
        case 'minecraft-protocol':
            return { ping(_opts, done) { done(null, {version: {}}); } };
        case 'minecraft-protocol/src/version.js':
            return { supportedVersions: ['fixture'] };
        case 'mineflayer-pathfinder':
        case 'mineflayer-collectblock':
            return {};
        case 'mineflayer':
            return { createBot(opts) {
                const bot = new EventEmitter();
                bot.username = opts.username;
                bot.loadPlugin = () => {};
                bot.quit = () => {};
                bot.chat = line => process.send({ matched: line === process.env.MC_FIXTURE_EXPECTED_LINE });
                const negotiating = opts.version === false;
                if (!negotiating) bot.supportFeature = () => false;
                setImmediate(() => {
                    bot.emit('connect');
                    bot.supportFeature = feature => feature === 'lessCharsInChat' && opts.version === 'fixture-legacy';
                    bot.emit('login');
                    if (negotiating) process.send({ negotiated: true });
                });
                return bot;
            } };
        default:
            return originalLoad.call(this, id, parent, isMain);
    }
};

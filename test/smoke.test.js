import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startApp } from '../testlib/helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => {
    if (!app) return;
    const { pid, dir } = app;
    await app.stop();
    assert.equal(fs.existsSync(dir), false, 'temp dir removed');
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'child process gone');
});

test('GET / is 200 HTML', async () => {
    const res = await fetch(app.url + '/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
});

test('GET /settings is JSON with securecore true and version 1', async () => {
    const res = await fetch(app.url + '/settings');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.version, 1);
    assert.equal(body.settings.securecore, true);
});

test('GET /javascripts/libquassel.js is 200', async () => {
    const res = await fetch(app.url + '/javascripts/libquassel.js');
    assert.equal(res.status, 200);
    await res.arrayBuffer();
});

test('unknown path is 404', async () => {
    const res = await fetch(app.url + '/no-such-path');
    assert.equal(res.status, 404);
});

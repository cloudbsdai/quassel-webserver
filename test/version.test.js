import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runToExit } from '../testlib/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// Guards the `import pjson from './package.json' with { type: 'json' }` shape in app.js
test('node app.js -V prints the package.json version and exits 0', async () => {
    const { code, sig, out } = await runToExit([path.join(root, 'app.js'), '-V']);
    assert.equal(sig, null);
    assert.equal(code, 0);
    assert.equal(out.trim(), pkg.version);
});

test('the app module exports the instance as `webserver`', () => {
    const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.ok(src.includes('export const webserver = new QuasselWebserverApp();'), 'export const webserver');
    assert.equal(/export const app\b/.test(src), false, 'old export name `app` is gone');
});

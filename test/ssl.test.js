import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runToExit } from '../testlib/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Run a copy of the app tree that has no ssl/ directory, so the result does not
// depend on whether a developer has their own ssl/ files in the checkout.
function sandboxWithoutSsl() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-ssl-'));
    for (const f of ['app.js', 'ws.js', 'package.json']) {
        fs.copyFileSync(path.join(root, f), path.join(dir, f));
    }
    for (const f of ['lib', 'routes', 'views', 'public', 'node_modules', 'settings.cjs']) {
        fs.symlinkSync(path.join(root, f), path.join(dir, f));
    }
    return dir;
}

test('https mode without ssl files exits non-zero with the key.pem message', async () => {
    const dir = sandboxWithoutSsl();
    try {
        const { code, sig, out } = await runToExit(
            [path.join(dir, 'app.js'), '-m', 'https', '-l', '127.0.0.1', '-p', '0'],
            { cwd: dir });
        assert.equal(sig, null, 'exited on its own. Output:\n' + out);
        assert.notEqual(code, 0);
        assert.match(out, /ssl\/key\.pem is mandatory/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('ssl/ is git-ignored', () => {
    const gi = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
    assert.ok(gi.includes('ssl/'), '.gitignore lists ssl/');
});

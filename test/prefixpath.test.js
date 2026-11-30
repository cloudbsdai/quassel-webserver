import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runToExit } from '../testlib/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function runWithPrefixpath(prefixpath) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-prefix-'));
    try {
        const cfg = path.join(dir, 'settings.cjs');
        fs.writeFileSync(cfg, 'module.exports = ' + JSON.stringify({ prefixpath }) + ';\n');
        return await runToExit(
            [path.join(root, 'app.js'), '-m', 'http', '-l', '127.0.0.1', '-p', '0', '-c', cfg],
            { cwd: root });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('prefixpath containing ../ exits 3', async () => {
    const { code, sig, out } = await runWithPrefixpath('/a/../b');
    assert.equal(sig, null, 'exited on its own. Output:\n' + out);
    assert.equal(code, 3);
    assert.match(out, /\.\.\/ forbidden in prefixpath setting/);
});

test('prefixpath not starting with / exits 4', async () => {
    const { code, sig, out } = await runWithPrefixpath('quassel');
    assert.equal(sig, null, 'exited on its own. Output:\n' + out);
    assert.equal(code, 4);
    assert.match(out, /prefixpath setting must begin with a leading \//);
});

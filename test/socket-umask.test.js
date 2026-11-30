import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runToExit } from '../testlib/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const probe = path.join(root, 'testlib', 'socket-probe.js');

// Run app.js in socket mode under `umask 000`. The shell only sets the umask and execs node;
// every path is passed as an argument ("$0" "$@"), never interpolated into the script.
async function runUnderUmask000(sockPath, cfg) {
    const child = spawn('sh', ['-c', 'umask 000 && exec "$0" "$@"',
        process.execPath, '--import', probe, path.join(root, 'app.js'), '-s', sockPath, '-c', cfg],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, QWS_PROBE_SOCKET: sockPath } });
    let output = '';
    child.stderr.on('data', (d) => { output += d; });
    const exited = new Promise((r) => child.on('exit', r));
    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timeout. Output:\n' + output)), 15000);
            child.stdout.on('data', (d) => {
                output += d;
                if (/PROBE umask-after-listen/.test(output)) { clearTimeout(timer); resolve(); }
            });
            exited.then((code) => {
                clearTimeout(timer);
                reject(new Error('app exited early (code=' + code + '). Output:\n' + output));
            });
        });
        return { output, mode: fs.statSync(sockPath).mode & 0o777 };
    } finally {
        if (child.exitCode === null && child.signalCode === null) process.kill(child.pid, 'SIGKILL');
        await exited;
    }
}

test('socket is created 0660 even under umask 000, and the umask is restored afterwards', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-umask-'));
    try {
        const cfg = path.join(dir, 'settings.cjs');
        fs.writeFileSync(cfg, 'module.exports = {};\n');
        const { output, mode } = await runUnderUmask000(path.join(dir, 'qws.run'), cfg);
        assert.match(output, /PROBE mode-at-listen 660\b/, 'mode when the socket first exists. Output:\n' + output);
        assert.equal(mode.toString(8), '660', 'mode afterwards');
        assert.match(output, /PROBE umask-after-listen 0\b/, 'umask restored to the inherited 000. Output:\n' + output);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a socket path that already exists still fails loudly (non-zero exit, EADDRINUSE)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-inuse-'));
    try {
        const cfg = path.join(dir, 'settings.cjs');
        fs.writeFileSync(cfg, 'module.exports = {};\n');
        const sockPath = path.join(dir, 'qws.run');
        fs.writeFileSync(sockPath, '');
        const { code, sig, out } = await runToExit(
            [path.join(root, 'app.js'), '-s', sockPath, '-c', cfg], { timeoutMs: 8000 });
        assert.equal(sig, null, 'exited on its own. Output:\n' + out);
        assert.notEqual(code, 0);
        assert.match(out, /EADDRINUSE/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('app.js no longer chmods the socket after the fact', () => {
    assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8').includes('chmodSync'), false, 'app.js mentions chmodSync');
});

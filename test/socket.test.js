import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tcpServer, open, closed, nextMessage } from '../testlib/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

let dir, child, output = '';

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-sock-'));
    const cfg = path.join(dir, 'settings.cjs');
    fs.writeFileSync(cfg, 'module.exports = {};\n');
    const sock = path.join(dir, 'qws.run');
    // -m https is ignored in socket mode: the socket is plain http behind a reverse proxy
    child = spawn(process.execPath, [path.join(root, 'app.js'), '-s', sock, '-m', 'https', '-c', cfg],
        { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', (d) => { output += d; });
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout. Output:\n' + output)), 15000);
        child.stdout.on('data', (d) => {
            output += d;
            if (/listening on local socket/.test(output)) { clearTimeout(timer); resolve(); }
        });
        child.on('exit', (code) => {
            clearTimeout(timer);
            reject(new Error('app exited early (code=' + code + '). Output:\n' + output));
        });
    });
});

after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((r) => child.on('exit', r));
        process.kill(child.pid, 'SIGKILL');
        await exited;
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('websockets over the local socket are not subject to the https-only rule and relay', async () => {
    const target = await tcpServer();
    try {
        const ws = await open('ws+unix://' + path.join(dir, 'qws.run') + ':/');
        ws.send(JSON.stringify({ server: '127.0.0.1', port: target.port }));
        const reply = nextMessage(ws);
        ws.send(Buffer.from('via-socket'));
        assert.equal(await reply, 'echo:via-socket');
        const done = closed(ws);
        ws.close();
        await done;
    } finally {
        await target.close();
    }
});

test('socket file is mode 0660 (owner and group only)', () => {
    const st = fs.statSync(path.join(dir, 'qws.run'));
    assert.ok(st.isSocket(), 'is a socket');
    assert.equal((st.mode & 0o777).toString(8), '660');
});

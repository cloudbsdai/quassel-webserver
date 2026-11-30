import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startApp, runToExit, tcpServer, open, closed, nextMessage, sleep } from '../testlib/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REDIRECT_HOST = 'chat.example.org:8443';

const opensslMissing = spawnSync('openssl', ['version']).status !== 0
    ? 'openssl is not installed: cannot generate the temporary self-signed certificate'
    : false;

// A copy of the app tree with a temporary self-signed certificate in its own ssl/,
// so nothing is ever written into the checkout.
function sandboxWithCertificate() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-https-'));
    for (const f of ['app.js', 'ws.js', 'package.json']) {
        fs.copyFileSync(path.join(root, f), path.join(dir, f));
    }
    for (const f of ['lib', 'routes', 'views', 'public', 'node_modules', 'settings.cjs']) {
        fs.symlinkSync(path.join(root, f), path.join(dir, f));
    }
    fs.mkdirSync(path.join(dir, 'ssl'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=localhost',
        '-keyout', path.join(dir, 'ssl', 'key.pem'), '-out', path.join(dir, 'ssl', 'cert.pem')],
    { stdio: 'pipe' });
    return dir;
}

// Plain-http GET with a chosen Host header (fetch() cannot set it).
function plainGet(port, urlPath, host) {
    return new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers: { Host: host } }, (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location }));
        });
        req.on('error', reject);
    });
}

describe('https mode', { skip: opensslMissing }, () => {
    let sandbox, withHost, withoutHost, target;

    before(async () => {
        sandbox = sandboxWithCertificate();
        target = await tcpServer();
        withHost = await startApp({
            mode: 'https', appDir: sandbox,
            settings: { webserver: { redirectHost: REDIRECT_HOST } },
        });
        withoutHost = await startApp({ mode: 'https', appDir: sandbox });
    });
    after(async () => {
        if (withHost) await withHost.stop();
        if (withoutHost) await withoutHost.stop();
        if (target) await target.close();
        if (sandbox) fs.rmSync(sandbox, { recursive: true, force: true });
    });

    test('plain http GET is redirected (302) to https', async () => {
        const res = await plainGet(withoutHost.port, '/a?b=c', '127.0.0.1:' + withoutHost.port);
        assert.equal(res.status, 302);
        assert.equal(res.location, 'https://127.0.0.1:' + withoutHost.port + '/a?b=c');
    });

    test('without redirectHost an invalid Host header falls back to the listen address', async () => {
        const res = await plainGet(withoutHost.port, '/', 'evil.example/x');
        assert.equal(res.status, 302);
        assert.equal(res.location, 'https://127.0.0.1:' + withoutHost.port + '/');
    });

    test('without redirectHost a syntactically valid Host header is reflected', async () => {
        const res = await plainGet(withoutHost.port, '/', 'good.example:9443');
        assert.equal(res.location, 'https://good.example:9443/');
    });

    test('with redirectHost the Host header is never used', async () => {
        for (const host of ['attacker.example', 'good.example:9443', '127.0.0.1:' + withHost.port]) {
            const res = await plainGet(withHost.port, '/p?q=1', host);
            assert.equal(res.status, 302, host);
            assert.equal(res.location, 'https://' + REDIRECT_HOST + '/p?q=1', host);
        }
    });

    test('https requests are served, not redirected', async () => {
        // The certificate is self-signed: ask node to skip verification for this one request
        const res = await new Promise((resolve, reject) => {
            https.get(withHost.url + '/', { rejectUnauthorized: false }, (r) => {
                r.resume();
                r.on('end', () => resolve({ status: r.statusCode }));
            }).on('error', reject);
        });
        assert.equal(res.status, 200);
    });

    test('plaintext ws:// is rejected with 1008 and no TCP connection is made', async () => {
        const before = target.connections;
        const ws = await open('ws://127.0.0.1:' + withHost.port);
        const done = closed(ws);
        ws.send(JSON.stringify({ server: '127.0.0.1', port: target.port }));
        const { code, messages } = await done;
        assert.equal(code, 1008);
        assert.match(messages.join(), /secure WebSocket/);
        await sleep(100);
        assert.equal(target.connections, before, 'no TCP connection made');
    });

    test('wss:// relays both ways', async () => {
        const ws = await open('wss://127.0.0.1:' + withHost.port, { rejectUnauthorized: false });
        ws.send(JSON.stringify({ server: '127.0.0.1', port: target.port }));
        const reply = nextMessage(ws);
        ws.send(Buffer.from('over-tls'));
        assert.equal(await reply, 'echo:over-tls');
        assert.ok(target.received.includes('over-tls'));
        const done = closed(ws);
        ws.close();
        await done;
    });
});

test('an invalid webserver.redirectHost exits 6 with a message', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-redirecthost-'));
    try {
        for (const redirectHost of ['bad host/x', 'https://a.example', '127.0.0.999', 'a.example:99999']) {
            const cfg = path.join(dir, 'settings.cjs');
            fs.writeFileSync(cfg, 'module.exports = ' + JSON.stringify({ webserver: { redirectHost } }) + ';\n');
            const { code, sig, out } = await runToExit(
                [path.join(root, 'app.js'), '-m', 'https', '-l', '127.0.0.1', '-p', '0', '-c', cfg],
                { timeoutMs: 5000 });
            assert.equal(sig, null, redirectHost + ': exited on its own. Output:\n' + out);
            assert.equal(code, 6, redirectHost);
            assert.match(out, /redirectHost/);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('an invalid webserver.redirectHost is ignored in http mode', async () => {
    const app = await startApp({ settings: { webserver: { redirectHost: 'https://not.a.host/x' } } });
    try {
        const res = await fetch(app.url + '/');
        assert.equal(res.status, 200);
    } finally {
        await app.stop();
    }
});

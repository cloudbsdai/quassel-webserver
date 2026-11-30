import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { startApp, tcpServer, open, closed, nextMessage, sleep } from '../testlib/helpers.js';
import { WS } from '../ws.js';

const PORT_MSG = 'Enter a host and a port from 1 to 65535, then try again.';
const JSON_MSG = 'The first message must be JSON like {"server":"host","port":4242}.';
const SERVER_MSG = 'Enter a valid host name or IP address, then try again.';
const failedMsg = (host, port) => 'Could not connect to ' + host + ':' + port +
    '. Check that the Quassel core is running and that the host and port are correct, then try again.';

let app, target, other;
before(async () => {
    target = await tcpServer();
    other = await tcpServer();
    app = await startApp();
});
after(async () => {
    if (app) await app.stop();
    if (target) await target.close();
    if (other) await other.close();
});

async function assertAlive() {
    const res = await fetch(app.url + '/');
    assert.equal(res.status, 200);
}

const wsUrl = () => app.url.replace('http', 'ws');

const malformed = [
    ['malformed JSON (string)', 'this is not json'],
    ['malformed JSON (binary)', Buffer.from('{"server":')],
    ['JSON null', 'null'],
    ['JSON array', '[1,2]'],
    ['empty message', ''],
];
for (const [name, first] of malformed) {
    test(`ws: ${name} closes with 1008 and the JSON hint`, async () => {
        const ws = await open(wsUrl());
        const done = closed(ws);
        ws.send(first);
        const { code, messages } = await done;
        assert.equal(code, 1008);
        assert.deepEqual(messages, [JSON_MSG]);
        await assertAlive();
    });
}

const invalidTargets = [
    ['missing server', (p) => ({ port: p }), SERVER_MSG],
    ['empty server', () => ({ server: '', port: 1 }), SERVER_MSG],
    ['non-string server', () => ({ server: 5, port: 1 }), SERVER_MSG],
    ['server with a space "bad host"', (p) => ({ server: 'bad host', port: p }), SERVER_MSG],
    ['server with a slash "a/b"', (p) => ({ server: 'a/b', port: p }), SERVER_MSG],
    ['server of 300 chars', (p) => ({ server: 'x'.repeat(300), port: p }), SERVER_MSG],
    ['server with an underscore', (p) => ({ server: 'a_b.example', port: p }), SERVER_MSG],
    ['server label starting with "-"', (p) => ({ server: '-a.example', port: p }), SERVER_MSG],
    ['server label ending with "-"', (p) => ({ server: 'a-.example', port: p }), SERVER_MSG],
    ['server with an empty label', (p) => ({ server: 'a..example', port: p }), SERVER_MSG],
    ['server with two trailing dots', (p) => ({ server: 'a.example..', port: p }), SERVER_MSG],
    ['server with a 64 char label', (p) => ({ server: 'a'.repeat(64) + '.example', port: p }), SERVER_MSG],
    ['server with a newline', (p) => ({ server: '127.0.0.1\n', port: p }), SERVER_MSG],
    ['port zero', () => ({ server: '127.0.0.1', port: 0 }), PORT_MSG],
    ['port too large', () => ({ server: '127.0.0.1', port: 65536 }), PORT_MSG],
    ['port non-integer', () => ({ server: '127.0.0.1', port: 1.5 }), PORT_MSG],
    ['port missing', () => ({ server: '127.0.0.1' }), PORT_MSG],
    ['port string with trailing text "80abc"', () => ({ server: '127.0.0.1', port: '80abc' }), PORT_MSG],
    ['port string hex "0x50"', () => ({ server: '127.0.0.1', port: '0x50' }), PORT_MSG],
    ['port string leading space " 80"', () => ({ server: '127.0.0.1', port: ' 80' }), PORT_MSG],
    ['port string exponent "8e1"', () => ({ server: '127.0.0.1', port: '8e1' }), PORT_MSG],
    ['port string negative "-1"', () => ({ server: '127.0.0.1', port: '-1' }), PORT_MSG],
    ['port string signed "+80"', () => ({ server: '127.0.0.1', port: '+80' }), PORT_MSG],
    ['port string too long "080000"', () => ({ server: '127.0.0.1', port: '080000' }), PORT_MSG],
    ['port string too large "65536"', () => ({ server: '127.0.0.1', port: '65536' }), PORT_MSG],
    ['port string empty ""', () => ({ server: '127.0.0.1', port: '' }), PORT_MSG],
];
for (const [name, make, message] of invalidTargets) {
    test(`ws: invalid target (${name}) closes with 1008, says why and creates no TCP socket`, async () => {
        const before = target.connections;
        const ws = await open(wsUrl());
        const done = closed(ws);
        ws.send(Buffer.from(JSON.stringify(make(target.port))));
        const { code, messages } = await done;
        assert.equal(code, 1008);
        assert.deepEqual(messages, [message]);
        await sleep(100);
        assert.equal(target.connections, before, 'no TCP connection made');
        await assertAlive();
    });
}

test('ws: valid target relays both ways (string and Buffer first message)', async () => {
    for (const asBuffer of [false, true]) {
        const json = JSON.stringify({ server: '127.0.0.1', port: target.port });
        const ws = await open(wsUrl());
        ws.send(asBuffer ? Buffer.from(json) : json);
        const reply = nextMessage(ws);
        ws.send(Buffer.from('hello'));
        assert.equal(await reply, 'echo:hello');
        const done = closed(ws);
        ws.close();
        await done;
    }
    assert.ok(target.received.includes('hello'));
});

test('ws: a host name (localhost) is accepted and relays', async () => {
    const ws = await open(wsUrl());
    ws.send(JSON.stringify({ server: 'localhost', port: target.port }));
    const reply = nextMessage(ws);
    ws.send(Buffer.from('byname'));
    assert.equal(await reply, 'echo:byname');
    ws.close();
});

test('ws: port as a numeric string (what the browser UI sends) is coerced and relays both ways', async () => {
    for (const port of [String(target.port), target.port]) {
        const ws = await open(wsUrl());
        ws.send(JSON.stringify({ server: '127.0.0.1', port }));
        const reply = nextMessage(ws);
        ws.send(Buffer.from('strport'));
        assert.equal(await reply, 'echo:strport');
        const done = closed(ws);
        ws.close();
        await done;
    }
    assert.ok(target.received.includes('strport'));
});

test('ws: unreachable valid target reports an actionable error and does not crash', async () => {
    const ws = await open(wsUrl());
    const msg = nextMessage(ws);
    // port 1 on loopback: connection refused
    ws.send(JSON.stringify({ server: '127.0.0.1', port: 1 }));
    assert.equal(await msg, failedMsg('127.0.0.1', 1));
    ws.close();
    await assertAlive();
});

test('ws: a first message over 1 MiB closes the websocket with 1009 and the server stays alive', async () => {
    const ws = await open(wsUrl());
    const done = closed(ws);
    ws.send(Buffer.alloc(1024 * 1024 + 1, 0x20));
    const { code } = await done;
    assert.equal(code, 1009);
    await assertAlive();
});

test('ws: forcedefault connects ONLY to the settings default host/port', async () => {
    const forced = await startApp({
        settings: { forcedefault: true, default: { host: '127.0.0.1', port: target.port } },
    });
    try {
        const t0 = target.connections;
        const o0 = other.connections;
        const ws = await open(forced.url.replace('http', 'ws'));
        // client asks for a different host/port
        ws.send(JSON.stringify({ server: '127.0.0.1', port: other.port }));
        const reply = nextMessage(ws);
        ws.send(Buffer.from('forced'));
        assert.equal(await reply, 'echo:forced');
        ws.close();
        await sleep(100);
        assert.equal(target.connections, t0 + 1, 'default target was used');
        assert.equal(other.connections, o0, 'requested target was never contacted');
    } finally {
        await forced.stop();
    }
});

test('ws: a synchronous throw while connecting goes to reject() and is logged', async (t) => {
    const server = http.createServer();
    WS(server, { val: {} });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
    // Connect the client first: the mock below must only affect the server's outgoing connect
    const ws = await open('ws://127.0.0.1:' + server.address().port);
    t.mock.method(net, 'connect', () => { throw new Error('boom'); });
    const logged = t.mock.method(console, 'error', () => {});
    const done = closed(ws);
    ws.send(JSON.stringify({ server: '127.0.0.1', port: 4242 }));
    const { code, messages } = await done;
    assert.equal(code, 1008);
    assert.deepEqual(messages, [failedMsg('127.0.0.1', 4242)]);
    assert.ok(logged.mock.calls.some((c) => /boom/.test(String(c.arguments.join(' ')))), 'technical error logged');
});

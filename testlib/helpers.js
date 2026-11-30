import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

function spawnNode(args, cwd) {
    return spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Spawn node with `args`, collect stdout+stderr, SIGKILL by PID after timeoutMs,
 * and resolve { code, sig, out } once the process has exited.
 */
export async function runToExit(args, { cwd = root, timeoutMs = 15000 } = {}) {
    const child = spawnNode(args, cwd);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => {
        if (child.exitCode === null) process.kill(child.pid, 'SIGKILL');
    }, timeoutMs);
    const { code, sig } = await new Promise((r) => child.on('exit', (c, s) => r({ code: c, sig: s })));
    clearTimeout(timer);
    return { code, sig, out };
}

/**
 * Start app.js (from `appDir`, default the checkout) as a child process on 127.0.0.1.
 * `mode` is 'http' (default) or 'https'. `settings` is an object serialised into a temp .cjs settings file.
 * Resolves once the "listening" line is seen; stop() kills by PID and removes the temp dir.
 */
export async function startApp({ settings = {}, args = [], mode = 'http', appDir = root, timeoutMs = 15000 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-test-'));
    const cfg = path.join(dir, 'settings.cjs');
    fs.writeFileSync(cfg, 'module.exports = ' + JSON.stringify(settings) + ';\n');
    const port = await freePort();
    const child = spawnNode(
        [path.join(appDir, 'app.js'), '-m', mode, '-l', '127.0.0.1', '-p', String(port), '-c', cfg, ...args],
        appDir);
    let output = '';
    const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve({ code, sig })));
    const stop = async () => {
        if (child.exitCode === null && child.signalCode === null) {
            process.kill(child.pid, 'SIGKILL');
        }
        await exited;
        fs.rmSync(dir, { recursive: true, force: true });
    };
    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timeout waiting for listening line. Output:\n' + output)), timeoutMs);
            child.stdout.on('data', (d) => {
                output += d;
                if (output.includes('listening for ' + mode + ' connections')) {
                    clearTimeout(timer);
                    resolve();
                }
            });
            child.stderr.on('data', (d) => { output += d; });
            exited.then(({ code, sig }) => {
                clearTimeout(timer);
                reject(new Error('app exited early (code=' + code + ' sig=' + sig + '). Output:\n' + output));
            });
        });
    } catch (e) {
        await stop();
        throw e;
    }
    return { port, url: mode + '://127.0.0.1:' + port, pid: child.pid, dir, stop, output: () => output };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A TCP server that records connections and replies "echo:" + data. */
export function tcpServer() {
    return new Promise((resolve) => {
        const state = { connections: 0, received: [] };
        const srv = net.createServer((sock) => {
            state.connections++;
            sock.on('error', () => {});
            sock.on('data', (d) => {
                state.received.push(d.toString());
                sock.write('echo:' + d);
            });
        });
        srv.listen(0, '127.0.0.1', () => {
            state.port = srv.address().port;
            state.close = () => new Promise((r) => {
                srv.closeAllConnections?.();
                srv.close(r);
            });
            resolve(state);
        });
    });
}

/** Open a websocket (extra ws options in `opts`); resolves once open. `ws.seen` collects received texts. */
export function open(url, opts) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, opts);
        // Keep every text received from the very start, so a frame the server sends
        // in the same tick as the handshake completes is not lost to a late listener.
        ws.seen = [];
        ws.on('message', (d) => ws.seen.push(d.toString()));
        ws.closeInfo = new Promise((res) => ws.once('close', (code) => res(code)));
        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
    });
}

/** Resolves { code, messages } when `ws` closes; messages are the texts received before that. */
export function closed(ws, timeoutMs = 5000) {
    const messages = ws.seen ?? [];
    if (!ws.seen) ws.on('message', (d) => messages.push(d.toString()));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            ws.terminate();
            reject(new Error('websocket was not closed within ' + timeoutMs + 'ms. Messages: ' + JSON.stringify(messages)));
        }, timeoutMs);
        // open() registers this at construction, so a close that arrives in the same tick is not missed
        (ws.closeInfo ?? new Promise((res) => ws.once('close', res))).then((code) => {
            clearTimeout(timer);
            resolve({ code, messages });
        });
    });
}

export function nextMessage(ws) {
    return new Promise((resolve) => ws.once('message', (d) => resolve(d.toString())));
}

import { WebSocketServer } from "ws";
import net from "node:net";
import { isHostname } from "./lib/redirect.js";

// Largest websocket message accepted from a browser (1 MiB). Larger ones close the socket with 1009.
const MAX_PAYLOAD = 1048576;

const MSG_PORT = 'Enter a host and a port from 1 to 65535, then try again.';
const MSG_JSON = 'The first message must be JSON like {"server":"host","port":4242}.';
const MSG_SERVER = 'Enter a valid host name or IP address, then try again.';
const MSG_TLS = 'This server only accepts secure WebSocket connections (wss://). Open the page over https and try again.';
const msgConnect = (host, port) => 'Could not connect to ' + host + ':' + port +
    '. Check that the Quassel core is running and that the host and port are correct, then try again.';

function createSocket(host, port, callback) {
    const socket = net.connect({
        host: host,
        port: port
    }, function (err) {
        if (err) return callback(err);
    });

    socket.on('error', function (err) {
        callback(err);
    });

    return socket;
}

// Policy violation: tell the client why, then close with 1008. Never throws.
// The text goes in a message frame: a close reason is limited to 123 bytes and some of ours are longer.
function reject(ws, message) {
    try {
        ws.send(message);
        ws.close(1008);
    } catch {
        // The socket is already unusable (send or close threw), so the only safe move is to drop it.
        ws.terminate();
    }
}

// Decode the first websocket message (string | Buffer | Buffer[] | ArrayBuffer) to utf8 text.
function decodeFirstMessage(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
    return Buffer.from(data).toString('utf8');
}

// An IP address or a DNS host name. Anything else (spaces, slashes, underscores, ...) is refused.
function isValidServer(server) {
    return typeof server === 'string' && server.length > 0 && server.length <= 253 &&
        (net.isIP(server) !== 0 || isHostname(server));
}

/**
 * @param {import('http').Server} server
 * @param {object} settings
 * @param {{requireTls?: boolean}} [options] requireTls: refuse websockets that did not arrive over TLS.
 *   This looks at the TLS state of the connection itself (req.socket.encrypted), not at Express's req.secure.
 */
export function WS(server, settings, { requireTls = false } = {}) {
    const wss = new WebSocketServer({
        server: server,
        maxPayload: MAX_PAYLOAD
    });

    wss.on('connection', function connection(ws, req) {
        // A socket error on the websocket itself must never take the process down
        ws.on('error', (err) => console.error('Websocket error:', err.message));

        if (requireTls && !req.socket.encrypted) {
            return reject(ws, MSG_TLS);
        }

        ws.once('message', function incoming(targetInfo) {
            // First message is the information about the target server.
            // It may arrive as a string or a Buffer (or Buffer[] / ArrayBuffer).
            let server, port;
            try {
                const text = decodeFirstMessage(targetInfo);
                const parsed = JSON.parse(text);
                if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error('target must be an object');
                }
                ({ server, port } = parsed);
            } catch {
                // Not decodable, not JSON, or not an object: the client gets MSG_JSON and a 1008 close.
                return reject(ws, MSG_JSON);
            }

            if (settings.val.forcedefault) {
                server = settings.val.default.host;
                port = settings.val.default.port;
            }

            // The browser UI sends the port as typed (a string), so accept an
            // integer or 1-5 ASCII digits only, then coerce to a Number.
            if (typeof port === 'string' && /^\d{1,5}$/.test(port)) {
                port = Number(port);
            }

            if (!Number.isInteger(port) || port < 1 || port > 65535) {
                return reject(ws, MSG_PORT);
            }
            if (!isValidServer(server)) {
                return reject(ws, MSG_SERVER);
            }

            // The technical error stays in the server log; the client gets the actionable text
            const logFailure = (err) => console.error('Connection to ' + server + ':' + port + ' failed:', err.message);

            let socket;
            try {
                socket = createSocket(server, port, (err) => {
                    logFailure(err);
                    if (ws.readyState === ws.OPEN) ws.send(msgConnect(server, port));
                });
            } catch (err) {
                logFailure(err);
                return reject(ws, msgConnect(server, port));
            }

            ws.on('message', function (data) {
                socket.write(data, 'binary', function () {
                    // console.log('Sent: ', (flags.buffer || chunk).toString());
                });
            });
            socket.on('data', function (chunk) {
                // console.log('Received: ', chunk.toString());
                // Providing a callback is important, otherwise errors can be thrown
                ws.send(chunk, { binary: true }, (err) => err && console.error(err));
            });
            socket.on('end', function () {
                console.log('TCP connection closed by remote');
                ws.close();
            });
            ws.on('close', function () {
                console.log('Websocket connection closed');
                socket.end();
            });
        });
    });
}

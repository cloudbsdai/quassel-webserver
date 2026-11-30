// Preload (node --import) for socket tests. Set QWS_PROBE_SOCKET to the socket path.
// Prints the socket's file mode at the moment the server starts "listening", before the
// application's own listen callback runs (so before any chmod), and the process umask after it.
import fs from 'node:fs';
import net from 'node:net';

const socketPath = process.env.QWS_PROBE_SOCKET;
const originalListen = net.Server.prototype.listen;

net.Server.prototype.listen = function (...args) {
    const result = originalListen.apply(this, args);
    if (args[0] === socketPath) {
        this.prependListener('listening', () => {
            console.log('PROBE mode-at-listen ' + (fs.statSync(socketPath).mode & 0o777).toString(8));
        });
        this.on('listening', () => {
            const current = process.umask(0o077);
            process.umask(current);
            console.log('PROBE umask-after-listen ' + current.toString(8));
        });
    }
    return result;
};

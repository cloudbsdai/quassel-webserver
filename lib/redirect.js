// Host-header-safe https redirect target.
//
// The Host header is attacker controlled. Only a strict hostname[:port] (DNS name,
// IPv4 or bracketed IPv6) is ever echoed back; anything else falls back to the
// configured address. When webserver.redirectHost is set it is used instead of
// the Host header, always.
import net from 'node:net';

export const DEFAULT_HTTPS_PORT = 64443;

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const HOSTNAME_RE = new RegExp(String.raw`^${LABEL}(?:\.${LABEL})*\.?$`);
// [ipv6] or a name/IPv4 without ':' or brackets, then an optional :port
const HOST_RE = /^(?:\[([0-9A-Fa-f:.]{2,45})\]|([^:[\]]+))(?::(\d{1,5}))?$/;
const NUMERIC_DOTTED_RE = /^[0-9.]+$/;

/** DNS host name: 1-63 char labels of [A-Za-z0-9-] (no leading/trailing '-'), one optional trailing dot, max 253 chars. */
export function isHostname(name) {
    return typeof name === 'string' && name.length > 0 && name.length <= 253 && HOSTNAME_RE.test(name);
}

/** True for a plain host name or IPv4 / bracketed IPv6 address, with an optional :port. */
export function isSafeHost(host) {
    if (typeof host !== 'string' || host.length === 0 || host.length > 270) return false;
    const m = HOST_RE.exec(host);
    if (!m) return false;
    const [, v6, name, port] = m;
    if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return false;
    if (v6 !== undefined) return net.isIP(v6) === 6;
    // 127.0.0.999 and 1.2.3 look like host names but are malformed IPv4 addresses
    if (NUMERIC_DOTTED_RE.test(name)) return net.isIP(name) === 4;
    return isHostname(name);
}

function safePath(url) {
    return typeof url === 'string' && /^\/[^\s\\]*$/.test(url) ? url : '/';
}

/**
 * @param {*} host      req.headers.host (untrusted)
 * @param {*} url       req.url (untrusted)
 * @param {string} fallbackHost  trusted "host[:port]" used when `host` is not valid
 * @param {?string} redirectHost trusted "host[:port]" from settings; when set, `host` is ignored
 */
export function httpsRedirectTarget(host, url, fallbackHost, redirectHost) {
    let chosen = fallbackHost;
    if (redirectHost) chosen = redirectHost;
    else if (isSafeHost(host)) chosen = host;
    return 'https://' + chosen + safePath(url);
}

/** Build the trusted fallback "host:port" from the configured listen address and port. */
export function fallbackHostFor(listen, port = DEFAULT_HTTPS_PORT) {
    let h = typeof listen === 'string' ? listen : '';
    if (h === '' || h === '0.0.0.0' || h === '::') h = 'localhost';
    else if (h.includes(':') && !h.startsWith('[')) h = '[' + h + ']';
    return port ? h + ':' + port : h;
}

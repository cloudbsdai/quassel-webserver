import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpsRedirectTarget, isSafeHost, isHostname, fallbackHostFor, DEFAULT_HTTPS_PORT }
    from '../lib/redirect.js';

const FALLBACK = 'localhost:64443';
const target = (host, url = '/') => httpsRedirectTarget(host, url, FALLBACK);

test('valid hosts are kept', () => {
    const hosts = ['example.com', 'example.com:8443', 'sub.example-1.org', 'localhost:64443',
        '127.0.0.1:64443', '[::1]:64443', '[2001:db8::1]'];
    for (const h of hosts) {
        assert.equal(target(h, '/a?b=c'), 'https://' + h + '/a?b=c', h);
    }
});

test('path and query are preserved', () => {
    assert.equal(target('example.com', '/quassel/?x=1#y'), 'https://example.com/quassel/?x=1#y');
});

test('unvalidated hosts are never reflected', () => {
    const bad = ['evil.com/x', 'a@b', 'a b', 'good.com\r\nSet-Cookie: x=1', 'a\\b', 'evil.com\\@good.com',
        '', undefined, null, 'ex ample.com', 'example.com:99999999', 'example.com:', ':80',
        'a.com#b', 'a.com?b', '-bad.com', 'bad-.com', '..', 'a..b'];
    for (const h of bad) {
        assert.equal(target(h, '/p'), 'https://' + FALLBACK + '/p', JSON.stringify(h));
    }
});

test('result never contains CR, LF or backslash even for hostile URLs', () => {
    for (const u of ['/a\r\nX: y', '/a\\b', 'no-leading-slash', '//evil.com', '', undefined]) {
        const t = target('example.com', u);
        assert.ok(t.startsWith('https://example.com/'), JSON.stringify(u) + ' -> ' + t);
        assert.doesNotMatch(t, /[\r\n\\]/);
    }
});

test('isSafeHost accepts good hosts', () => {
    for (const h of ['[::1]', '[2001:db8::1]:8443', 'example.org:8443', '127.0.0.1', 'localhost',
        '127.0.0.1:64443', '[::ffff:1.2.3.4]:80', 'a-b.example.org', '1a.example.org']) {
        assert.equal(isSafeHost(h), true, h);
    }
});

test('isSafeHost rejects bad hosts (invalid IPv4, invalid IPv6, hostile text)', () => {
    const bad = ['127.0.0.999', '1.2.3', '1.2.3.4.5', '256.1.1.1', '[1:2:3:4:5:6:7:8:9]', '[::1::]', '[....]',
        '[deadbeef]', '[fe80::1%eth0]', '[::1', '::1', 'example.org:0', 'example.org:65536',
        'a/b', 'bad host', 'bad_host', 'x'.repeat(300)];
    for (const h of bad) {
        assert.equal(isSafeHost(h), false, JSON.stringify(h));
    }
});

test('a rejected Host falls back instead of being reflected', () => {
    assert.equal(target('127.0.0.999', '/p'), 'https://' + FALLBACK + '/p');
    assert.equal(target('[::1::]', '/p'), 'https://' + FALLBACK + '/p');
});

test('isHostname: DNS labels, optional single trailing dot, max 253', () => {
    for (const h of ['example.org', 'example.org.', 'localhost', 'a-b.c', 'A1.B2']) {
        assert.equal(isHostname(h), true, h);
    }
    for (const h of ['', 'bad host', 'a/b', 'a_b', '-a.org', 'a-.org', 'a..b', 'example.org..', '.',
        'a'.repeat(64) + '.org', ('a'.repeat(63) + '.').repeat(4) + 'org']) {
        assert.equal(isHostname(h), false, JSON.stringify(h));
    }
});

test('redirectHost always wins over the Host header', () => {
    const t = (host) => httpsRedirectTarget(host, '/p?q=1', FALLBACK, 'chat.example.org:8443');
    for (const h of ['attacker.example', 'example.com', '127.0.0.1:1', undefined, 'bad host']) {
        assert.equal(t(h), 'https://chat.example.org:8443/p?q=1', String(h));
    }
});

test('an empty redirectHost is ignored', () => {
    assert.equal(httpsRedirectTarget('example.com', '/', FALLBACK, null), 'https://example.com/');
    assert.equal(httpsRedirectTarget('example.com', '/', FALLBACK, undefined), 'https://example.com/');
});

test('DEFAULT_HTTPS_PORT is 64443', () => {
    assert.equal(DEFAULT_HTTPS_PORT, 64443);
});

const fallbackCases = [
    // [listen, port, expected]
    ['', 8443, 'localhost:8443'],
    ['', undefined, 'localhost:' + DEFAULT_HTTPS_PORT],
    [undefined, 8443, 'localhost:8443'],
    ['0.0.0.0', 8443, 'localhost:8443'],
    ['::', 8443, 'localhost:8443'],
    ['192.0.2.7', 8443, '192.0.2.7:8443'],
    ['192.0.2.7', undefined, '192.0.2.7:' + DEFAULT_HTTPS_PORT],
    ['chat.example.org', 8443, 'chat.example.org:8443'],
    ['chat.example.org', undefined, 'chat.example.org:' + DEFAULT_HTTPS_PORT],
    ['2001:db8::1', 8443, '[2001:db8::1]:8443'],
    ['[2001:db8::1]', 8443, '[2001:db8::1]:8443'],
    ['2001:db8::1', undefined, '[2001:db8::1]:' + DEFAULT_HTTPS_PORT],
    ['[2001:db8::1]', undefined, '[2001:db8::1]:' + DEFAULT_HTTPS_PORT],
];
for (const [listen, port, expected] of fallbackCases) {
    test(`fallbackHostFor(${JSON.stringify(listen)}, ${port}) = ${expected}`, () => {
        assert.equal(fallbackHostFor(listen, port), expected);
    });
}

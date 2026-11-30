import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const pkg = readJson('package.json');
const lock = readJson('package-lock.json');

// Minimum versions that carry the security fixes (Track #2574).
const minimums = {
    express: '4.22.3',
    'body-parser': '1.20.9',
    ws: '8.23.1',
    pug: '3.0.4',
    'cookie-parser': '1.4.7',
    morgan: '1.12.1'
};

const parse = (v) => v.split('.').map((n) => parseInt(n, 10));
function gte(a, b) {
    const x = parse(a), y = parse(b);
    for (let i = 0; i < 3; i++) {
        if (x[i] !== y[i]) return x[i] > y[i];
    }
    return true;
}
// Lowest version a simple range (^1.2.3, ~1.2.3, >=1.2.3, 1.2.3) can resolve to.
function rangeFloor(range) {
    const m = /^[\^~]?(?:>=)?\s*(\d+\.\d+\.\d+)$/.exec(range.trim());
    assert.ok(m, 'unsupported range syntax: ' + range);
    return m[1];
}

for (const [name, min] of Object.entries(minimums)) {
    test(`package.json range for ${name} cannot resolve below ${min}`, () => {
        const range = pkg.dependencies[name];
        assert.ok(range, name + ' is a dependency');
        assert.ok(gte(rangeFloor(range), min), `${name} range ${range} floor is below ${min}`);
    });
    test(`package-lock.json resolves ${name} >= ${min}`, () => {
        const entry = lock.packages['node_modules/' + name];
        assert.ok(entry, name + ' in lockfile');
        assert.ok(gte(entry.version, min), `${name} locked at ${entry.version}, below ${min}`);
    });
}

test('package.json has no less-middleware (dependencies, devDependencies, optionalDependencies)', () => {
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        assert.equal(pkg[k]?.['less-middleware'], undefined, 'less-middleware in ' + k);
    }
});

test('lockfile is v3 and has no less-middleware, request or form-data', () => {
    assert.equal(lock.lockfileVersion, 3);
    for (const name of ['less-middleware', 'request', 'form-data']) {
        assert.equal(lock.packages['node_modules/' + name], undefined, name + ' still in lockfile');
    }
});

test('audit:check script runs npm audit at level high', () => {
    assert.equal(pkg.scripts['audit:check'], 'npm audit --audit-level=high');
});

test('engines.node stays at >=20.10 (runtime) and README documents it and that npm test works on it', () => {
    assert.equal(pkg.engines.node, '>=20.10');
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    assert.match(readme, /20\.10/);
    assert.match(readme, /`npm test` works on (?:the supported runtime|Node >=20\.10)/);
    assert.doesNotMatch(readme, /Node >=\s*21/);
    assert.match(readme, /audit:check/);
    assert.match(readme, /build:css/);
});

test('README says the app is started with `node app.js`', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    assert.match(readme, /started with `node app\.js`/);
});

test('npm test is plain `node --test` and helpers live outside test/', () => {
    assert.equal(pkg.scripts.test, 'node --test');
    assert.ok(fs.existsSync(path.join(root, 'testlib', 'helpers.js')), 'testlib/helpers.js exists');
    assert.equal(fs.existsSync(path.join(root, 'test', 'helpers.js')), false, 'test/helpers.js is gone');
    for (const f of fs.readdirSync(path.join(root, 'test'))) {
        assert.match(f, /\.test\.js$/, 'test/ only holds *.test.js, found ' + f);
    }
});

test('less is a devDependency (build-time only)', () => {
    assert.ok(pkg.devDependencies?.less, 'less in devDependencies');
    assert.equal(pkg.dependencies?.less, undefined, 'less not in dependencies');
    assert.equal(pkg.optionalDependencies?.less, undefined, 'less not in optionalDependencies');
    assert.equal(lock.packages[''].devDependencies?.less, pkg.devDependencies.less);
    assert.ok(lock.packages['node_modules/less'].dev, 'less is dev-only in the lockfile');
});

test('@httptoolkit/httpolyglot is a hard dependency (app.js imports it statically)', () => {
    const name = '@httptoolkit/httpolyglot';
    assert.ok(pkg.dependencies?.[name], name + ' in dependencies');
    assert.equal(pkg.optionalDependencies?.[name], undefined, name + ' not optional');
    assert.equal(lock.packages[''].dependencies?.[name], pkg.dependencies[name]);
    assert.notEqual(lock.packages['node_modules/' + name].optional, true, 'not optional in the lockfile');
});

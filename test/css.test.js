import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startApp } from '../testlib/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const stylesheets = path.join(root, 'public', 'stylesheets');
// Enumerated from the directory on purpose, not copied from the build script
const themes = fs.readdirSync(stylesheets, { withFileTypes: true })
    .filter((e) => e.isFile() && /^theme-.+\.less$/.test(e.name))
    .map((e) => e.name.replace(/\.less$/, ''))
    .sort();

let app;
let outDir;
before(async () => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-css-'));
    app = await startApp();
});
after(async () => {
    if (app) await app.stop();
    if (outDir) fs.rmSync(outDir, { recursive: true, force: true });
});

test('package.json has no less-middleware and has a build:css script', () => {
    assert.equal(pkg.dependencies['less-middleware'], undefined);
    assert.equal(pkg.devDependencies?.['less-middleware'], undefined);
    assert.equal(typeof pkg.scripts['build:css'], 'string');
});

test('app.js does not import or use less-middleware', () => {
    const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.doesNotMatch(src, /less-middleware/);
    assert.doesNotMatch(src, /lessMiddleware/);
});

test('build:css compiles every theme to the output directory', () => {
    execFileSync('npm', ['run', '--silent', 'build:css', '--', outDir], { cwd: root, stdio: 'pipe' });
    for (const t of themes) {
        const css = fs.readFileSync(path.join(outDir, t + '.css'), 'utf8');
        assert.ok(css.length > 1000, t + '.css is non-trivial');
    }
});

test('there are themes to build (guards the directory enumeration above)', () => {
    assert.ok(themes.length >= 2, 'found ' + themes.join(', '));
});

test('build:css discovers a theme-*.less it has never heard of (fixture copy of the stylesheets dir)', () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-css-src-'));
    const fixtureOut = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-css-out-'));
    try {
        const src = path.join(fixture, 'stylesheets');
        fs.cpSync(stylesheets, src, { recursive: true });
        fs.writeFileSync(path.join(src, 'theme-fixture3.less'), '@c: #123456;\nbody { color: @c; }\n');
        // not themes: wrong prefix, wrong extension
        fs.writeFileSync(path.join(src, 'other.less'), 'a { color: red; }\n');
        fs.writeFileSync(path.join(src, 'theme-notes.txt'), 'not less\n');
        execFileSync(process.execPath, [path.join(root, 'scripts', 'build-css.js'), fixtureOut],
            { cwd: root, stdio: 'pipe', env: { ...process.env, QWS_STYLESHEETS_SRC: src } });
        assert.deepEqual(fs.readdirSync(fixtureOut).sort(), [...themes, 'theme-fixture3'].map((t) => t + '.css').sort());
        assert.match(fs.readFileSync(path.join(fixtureOut, 'theme-fixture3.css'), 'utf8'), /#123456/);
    } finally {
        fs.rmSync(fixture, { recursive: true, force: true });
        fs.rmSync(fixtureOut, { recursive: true, force: true });
    }
});

for (const t of themes) {
    test('GET /stylesheets/' + t + '.css serves the build:css output', async () => {
        const res = await fetch(app.url + '/stylesheets/' + t + '.css');
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /text\/css/);
        const built = fs.readFileSync(path.join(outDir, t + '.css'), 'utf8');
        assert.equal(await res.text(), built);
    });
}

test('QWS_STYLESHEETS_SRC changes only where themes are read from, not the default output', () => {
    // A copy of the script in its own tree: the default output lands in <tree>/public/stylesheets
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'qws-css-default-'));
    try {
        fs.mkdirSync(path.join(tree, 'scripts'));
        fs.mkdirSync(path.join(tree, 'public', 'stylesheets'), { recursive: true });
        fs.copyFileSync(path.join(root, 'scripts', 'build-css.js'), path.join(tree, 'scripts', 'build-css.js'));
        fs.symlinkSync(path.join(root, 'node_modules'), path.join(tree, 'node_modules'));
        fs.writeFileSync(path.join(tree, 'package.json'), '{"type":"module"}\n');
        const src = path.join(tree, 'elsewhere');
        fs.mkdirSync(src);
        fs.writeFileSync(path.join(src, 'theme-over.less'), '@c: #abcdef;\na { color: @c; }\n');
        execFileSync(process.execPath, [path.join(tree, 'scripts', 'build-css.js')],
            { cwd: tree, stdio: 'pipe', env: { ...process.env, QWS_STYLESHEETS_SRC: src } });
        assert.deepEqual(fs.readdirSync(path.join(tree, 'public', 'stylesheets')), ['theme-over.css']);
        assert.deepEqual(fs.readdirSync(src), ['theme-over.less']);
    } finally {
        fs.rmSync(tree, { recursive: true, force: true });
    }
});

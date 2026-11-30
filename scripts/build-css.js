// Compile every theme .less to .css. Usage: node scripts/build-css.js [outDir]
// Every top-level public/stylesheets/theme-*.less is a theme (sorted); there is no list to keep up to date.
// Default outDir is public/stylesheets (the committed .css files are served by express.static).
// QWS_STYLESHEETS_SRC overrides the directory the .less files are read from (used by the tests).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import less from 'less';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultDir = path.join(root, 'public', 'stylesheets');
const srcDir = path.resolve(process.env.QWS_STYLESHEETS_SRC || defaultDir);
const outDir = path.resolve(process.argv[2] || defaultDir);

const themes = fs.readdirSync(srcDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^theme-.+\.less$/.test(entry.name))
    .map((entry) => entry.name.replace(/\.less$/, ''))
    .sort();

fs.mkdirSync(outDir, { recursive: true });
for (const theme of themes) {
    const file = path.join(srcDir, theme + '.less');
    const input = fs.readFileSync(file, 'utf8');
    const result = await less.render(input, { filename: file, compress: true });
    fs.writeFileSync(path.join(outDir, theme + '.css'), result.css);
    console.log('built', theme + '.css');
}

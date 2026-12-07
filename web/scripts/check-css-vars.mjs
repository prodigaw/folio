import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '..', 'src');
const cssFile = path.join(srcDir, 'styles', 'index.css');

const cssText = fs.readFileSync(cssFile, 'utf8');
const defined = new Set();
for (const match of cssText.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
  defined.add(match[1]);
}

const missing = new Map();

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!/\.(ts|tsx|css)$/.test(entry.name)) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const match of text.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,|\))/g)) {
      const name = match[1];
      if (!defined.has(name) && !name.startsWith('--tw-')) {
        const rel = path.relative(srcDir, full).replace(/\\/g, '/');
        if (!missing.has(name)) missing.set(name, new Set());
        missing.get(name).add(rel);
      }
    }
  }
}

walk(srcDir);

if (missing.size > 0) {
  console.error('Undefined CSS custom properties detected:');
  for (const [token, files] of missing.entries()) {
    console.error(`  ${token}: ${[...files].join(', ')}`);
  }
  process.exit(1);
}

console.log(`CSS variable check passed: 0 undefined tokens (${defined.size} defined in src/styles/index.css).`);

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '..', 'src');
const stylesDir = path.join(srcDir, 'styles');
const styleFiles = fs
  .readdirSync(stylesDir, { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.css'))
  .map((e) => path.join(stylesDir, e.name));

const rootDefined = new Set();
const allDefined = new Set();
for (const cssFile of styleFiles) {
  const cssText = fs.readFileSync(cssFile, 'utf8');
  const strippedCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const blockMatch of strippedCss.matchAll(/(?:^|\n)[^\n{}]*(?::root(?=\s*[,{])|@theme(?=\s*\{))[^\n{}]*\{([^}]*)\}/g)) {
    for (const propMatch of blockMatch[1].matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      rootDefined.add(propMatch[1]);
    }
  }
  for (const match of strippedCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    allDefined.add(match[1]);
  }
}

const missing = new Map();
const missingInRoot = new Map();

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
      if (name.startsWith('--tw-')) continue;
      const rel = path.relative(srcDir, full).replace(/\\/g, '/');
      if (!allDefined.has(name)) {
        if (!missing.has(name)) missing.set(name, new Set());
        missing.get(name).add(rel);
      } else if (!rootDefined.has(name)) {
        if (!missingInRoot.has(name)) missingInRoot.set(name, new Set());
        missingInRoot.get(name).add(rel);
      }
    }
  }
}

walk(srcDir);

if (missing.size > 0 || missingInRoot.size > 0) {
  if (missing.size > 0) {
    console.error('Undefined CSS custom properties detected:');
    for (const [token, files] of missing.entries()) {
      console.error(`  ${token}: ${[...files].join(', ')}`);
    }
  }
  if (missingInRoot.size > 0) {
    console.error('CSS custom properties missing a base :root definition:');
    for (const [token, files] of missingInRoot.entries()) {
      console.error(`  ${token}: ${[...files].join(', ')}`);
    }
  }
  process.exit(1);
}

console.log(`CSS variable check passed: 0 undefined tokens (${rootDefined.size} base :root/@theme tokens, ${allDefined.size} total across ${styleFiles.length} file(s) in src/styles/).`);

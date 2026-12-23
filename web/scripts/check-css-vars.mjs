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

function stripMediaBlocks(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const idx = css.indexOf('@media', i);
    if (idx === -1) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, idx);
    const braceStart = css.indexOf('{', idx);
    if (braceStart === -1) break;
    let depth = 0;
    let j = braceStart;
    while (j < css.length) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          j += 1;
          break;
        }
      }
      j += 1;
    }
    i = j;
  }
  return out;
}

const rootDefined = new Set();
const allDefined = new Set();
const cnRuleViolations = [];
for (const cssFile of styleFiles) {
  const cssText = fs.readFileSync(cssFile, 'utf8');
  const strippedCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const baseCss = stripMediaBlocks(strippedCss);
  for (const blockMatch of baseCss.matchAll(/(?:^|\n)[^\n{}]*(?::root(?=\s*[,{])|@theme(?=\s*\{))[^\n{}]*\{([^}]*)\}/g)) {
    for (const propMatch of blockMatch[1].matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      rootDefined.add(propMatch[1]);
    }
  }
  for (const match of strippedCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    allDefined.add(match[1]);
  }
  for (const cnMatch of strippedCss.matchAll(/[^\n{}]*\[data-updown="cn"\][^\n{}]*\{([^}]*)\}/g)) {
    for (const propMatch of cnMatch[1].matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      if (!propMatch[1].startsWith('--market-')) {
        cnRuleViolations.push(`${path.basename(cssFile)}: ${propMatch[1]}`);
      }
    }
  }
}

const missing = new Map();
const missingInRoot = new Map();
const hardcodedMarketClasses = [];
const TW_MARKET_RE =
  /\b(?:text|bg|border|ring|from|to|via|fill|stroke|outline|decoration|shadow|divide)-(?:red|green|emerald|rose|lime)-(?:50|[1-9]00|950)\b/g;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!/\.(ts|tsx|css)$/.test(entry.name)) continue;
    const text = fs.readFileSync(full, 'utf8');
    const rel = path.relative(srcDir, full).replace(/\\/g, '/');
    const isTestFile = rel.startsWith('test/') || /\.(spec|test)\.(ts|tsx)$/.test(entry.name);

    const recordTokenRef = (name) => {
      if (name.startsWith('--tw-')) return;
      if (!allDefined.has(name)) {
        if (!missing.has(name)) missing.set(name, new Set());
        missing.get(name).add(rel);
      } else if (!rootDefined.has(name)) {
        if (!missingInRoot.has(name)) missingInRoot.set(name, new Set());
        missingInRoot.get(name).add(rel);
      }
    };

    for (const match of text.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,|\))/g)) {
      recordTokenRef(match[1]);
    }
    if (/\.(ts|tsx)$/.test(entry.name) && !isTestFile) {
      for (const match of text.matchAll(/getPropertyValue\(\s*['"](--[a-zA-Z0-9_-]+)['"]\s*\)/g)) {
        recordTokenRef(match[1]);
      }
      for (const match of text.matchAll(/readCssToken\(\s*[^,]+,\s*['"](--[a-zA-Z0-9_-]+)['"]/g)) {
        recordTokenRef(match[1]);
      }
      const twMatches = text.match(TW_MARKET_RE);
      if (twMatches) {
        for (const cls of new Set(twMatches)) {
          hardcodedMarketClasses.push(`${rel}: ${cls}`);
        }
      }
    }
  }
}

walk(srcDir);

if (missing.size > 0 || missingInRoot.size > 0 || cnRuleViolations.length > 0 || hardcodedMarketClasses.length > 0) {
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
  if (cnRuleViolations.length > 0) {
    console.error('Non-market tokens declared inside [data-updown="cn"] selector:');
    for (const v of cnRuleViolations) {
      console.error(`  ${v}`);
    }
  }
  if (hardcodedMarketClasses.length > 0) {
    console.error('Hardcoded Tailwind market color classes detected:');
    for (const v of hardcodedMarketClasses) {
      console.error(`  ${v}`);
    }
  }
  process.exit(1);
}

console.log(`CSS variable check passed: 0 undefined tokens (${rootDefined.size} base :root/@theme tokens, ${allDefined.size} total across ${styleFiles.length} file(s) in src/styles/).`);

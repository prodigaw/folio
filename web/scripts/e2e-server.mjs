import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webDir, '..');
const distDir = path.join(webDir, 'dist');

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('web/dist/index.html is missing. Run "npm run build" in web/ before running E2E tests.');
  process.exit(1);
}

const port = Number(process.env.FOLIO_E2E_PORT || 18787);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-e2e-'));
const dataDir = path.join(tmpDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const yamlEscape = (p) => p.replace(/\\/g, '/');
const cfgPath = path.join(tmpDir, 'e2e-config.yaml');
fs.writeFileSync(
  cfgPath,
  [
    'app:',
    '  host: "127.0.0.1"',
    `  port: ${port}`,
    `  data_dir: "${yamlEscape(dataDir)}"`,
    '  log_level: "warn"',
    'trading:',
    '  enabled: true',
    '  dry_run: true',
    '  require_preview: true',
    '  max_order_notional: 25000',
    'web:',
    `  static_dist_dir: "${yamlEscape(distDir)}"`,
    '  public_demo: false',
    '',
  ].join('\n'),
  'utf8'
);

const binName = process.platform === 'win32' ? 'folio.exe' : 'folio';
const candidateBins = [
  process.env.FOLIO_E2E_BIN,
  path.join(repoRoot, binName),
  path.join(repoRoot, 'build', binName),
].filter(Boolean);

function newestGoSourceMtimeMs(dir) {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestGoSourceMtimeMs(full));
    } else if ((entry.name.endsWith('.go') && !entry.name.endsWith('_test.go')) || entry.name === 'schema.sql') {
      newest = Math.max(newest, fs.statSync(full).mtimeMs);
    }
  }
  return newest;
}

const latestSrcMs = Math.max(
  newestGoSourceMtimeMs(path.join(repoRoot, 'cmd')),
  newestGoSourceMtimeMs(path.join(repoRoot, 'internal')),
  fs.statSync(path.join(repoRoot, 'go.mod')).mtimeMs
);

const existingBin = candidateBins.find((p) => {
  if (!fs.existsSync(p)) return false;
  if (p === process.env.FOLIO_E2E_BIN) return true;
  return fs.statSync(p).mtimeMs >= latestSrcMs;
});
const cmd = existingBin || 'go';
const args = existingBin
  ? ['serve', '--mock', '--config', cfgPath, '--host', '127.0.0.1', '--port', String(port)]
  : ['run', './cmd/folio', 'serve', '--mock', '--config', cfgPath, '--host', '127.0.0.1', '--port', String(port)];

const childEnv = { ...process.env };
for (const key of [
  'APP_HOST',
  'APP_PORT',
  'APP_LOG_LEVEL',
  'APP_DATA_DIR',
  'APP_DISPLAY_TIMEZONE',
  'APP_PUBLIC_URL',
  'APP_SECURITY_CONTACT',
  'LEDGER_COST_BASIS_METHOD',
  'SCHWAB_MODE',
  'SCHWAB_CLIENT_ID',
  'SCHWAB_CLIENT_SECRET',
  'SCHWAB_REDIRECT_URI',
  'SCHWAB_PROXY',
  'IBKR_ENABLED',
  'IBKR_MODE',
  'IBKR_BASE_URL',
  'IBKR_MCP_URL',
  'IBKR_OAUTH_REDIRECT_URI',
  'IBKR_OAUTH_SCOPE',
  'IBKR_KEEPALIVE_SECONDS',
  'IBKR_ACCOUNT_IDS',
  'IBKR_VERIFY_SSL',
  'IBKR_FRACTIONAL_ENABLED',
  'IBKR_AUTO_CONFIRM_WARNINGS',
  'IBKR_FLEX_TOKEN',
  'IBKR_FLEX_QUERY_ID',
  'MOOMOO_ENABLED',
  'MOOMOO_APPKEY_ID',
  'MOOMOO_APPKEY_PEM',
  'MOOMOO_GROUP',
  'TRADING_ENABLED',
  'TRADING_DRY_RUN',
  'TRADING_MAX_ORDER_NOTIONAL',
  'WEB_AUTH_USER',
  'WEB_AUTH_PASSWORD_HASH',
  'WEB_AUTH_PASSWORD_SHA256',
  'WEB_AUTH_TTL_DAYS',
  'WEB_STATIC_DIST_DIR',
  'MCP_ENABLED',
  'MCP_READONLY_TOKEN',
  'FOLIO_MASTER_KEY',
  'AI_API_KEY',
  'AI_BASE_URL',
  'AI_MODEL',
]) {
  delete childEnv[key];
}

// Keep child in the same process group as this wrapper so Playwright's
// process.kill(-pid, 'SIGKILL') on POSIX tears down both wrapper and backend
// cleanly without leaving an orphaned server holding stdio pipes open.
const child = spawn(cmd, args, {
  cwd: repoRoot,
  stdio: 'inherit',
  env: childEnv,
});

const cleanup = () => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup race on Windows
  }
};

const forwardSignal = (sig) => {
  if (!child.killed && child.pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill(sig);
    }
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));
process.on('exit', cleanup);

child.on('exit', (code, signal) => {
  cleanup();
  if (signal) {
    process.exit(0);
  }
  process.exit(code ?? 0);
});

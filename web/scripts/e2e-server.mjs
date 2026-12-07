import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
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

const existingBin = candidateBins.find((p) => fs.existsSync(p));
const cmd = existingBin || 'go';
const args = existingBin
  ? ['serve', '--mock', '--config', cfgPath, '--host', '127.0.0.1', '--port', String(port)]
  : ['run', './cmd/folio', 'serve', '--mock', '--config', cfgPath, '--host', '127.0.0.1', '--port', String(port)];

const child = spawn(cmd, args, {
  cwd: repoRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    // Ensure local config/auth env vars do not bleed into isolated mock E2E server
    FOLIO_AUTH_USER: '',
    FOLIO_AUTH_PASSWORD_HASH: '',
    FOLIO_CONFIG: '',
  },
});

const cleanup = () => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup race on Windows
  }
};

const forwardSignal = (sig) => {
  if (!child.killed) {
    child.kill(sig);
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

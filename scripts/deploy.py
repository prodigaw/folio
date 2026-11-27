"""Folio Workstation v4 Production Deployment & Atomic Upgrade Tool (Go + React -> HK VPS).

Usage:
    python scripts/deploy.py inspect          # Read-only remote inspection
    python scripts/deploy.py deploy           # Build linux binary + web/dist -> hot backup DB -> atomic upgrade -> verify
    python scripts/deploy.py rollback-prev    # Roll back to the previous /opt/folio-v3 release
    python scripts/deploy.py rollback-legacy  # Instant rollback back to untouched /opt/stockpanel Python service
    python scripts/deploy.py status           # Live service & public endpoint status
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tarfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv_deploy() -> None:
    env_file = ROOT / ".env.deploy"
    if not env_file.is_file():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv_deploy()

HOST = os.environ.get("DEPLOY_HOST", "203.0.113.10")
PORT = os.environ.get("DEPLOY_PORT", "22")
USER = os.environ.get("DEPLOY_USER", "folio")
KEY = os.environ.get("DEPLOY_KEY", r"/path/to/vps-key.pem")
JP_HOST = os.environ.get("DEPLOY_JP_HOST", "203.0.113.20")
JP_USER = os.environ.get("DEPLOY_JP_USER", "ubuntu")
JP_KEY = os.environ.get("DEPLOY_JP_KEY", r"/path/to/jump-key.key")
REMOTE_DIR = os.environ.get("DEPLOY_DIR", "/opt/folio-v3")
PUBLIC_URL = os.environ.get("DEPLOY_PUBLIC_URL", "https://folio.example.com")
KEEP_RELEASES = int(os.environ.get("DEPLOY_KEEP_RELEASES", "5"))
KEEP_BACKUPS = int(os.environ.get("DEPLOY_KEEP_BACKUPS", "10"))
KEEP_LOCAL_BUNDLES = int(os.environ.get("DEPLOY_KEEP_LOCAL_BUNDLES", "3"))
LEGACY_DIR = "/opt/stockpanel"
SOCKS_HELPER = (ROOT / "scripts" / "socks5_dial.py").as_posix()
PYTHON_POSIX = Path(sys.executable).as_posix()

_PICKED: str | None = None


def _jp_proxy_cmd() -> str:
    jp_key_posix = Path(JP_KEY).as_posix()
    return f"ssh -i {jp_key_posix} -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new {JP_USER}@{JP_HOST} -W %h:%p"


def _base_ssh(proxy: str) -> list[str]:
    cmd = [
        "ssh", "-i", KEY, "-p", PORT,
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", "ConnectTimeout=15",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=6",
    ]
    if proxy == "socks5":
        cmd += ["-o", f"ProxyCommand={PYTHON_POSIX} {SOCKS_HELPER} %h %p"]
    elif proxy == "jp":
        cmd += ["-o", f"ProxyCommand={_jp_proxy_cmd()}"]
    return cmd


def _base_scp(proxy: str) -> list[str]:
    cmd = ["scp", "-i", KEY, "-P", PORT, "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=20"]
    if proxy == "socks5":
        cmd += ["-o", f"ProxyCommand={PYTHON_POSIX} {SOCKS_HELPER} %h %p"]
    elif proxy == "jp":
        cmd += ["-o", f"ProxyCommand={_jp_proxy_cmd()}"]
    return cmd


def pick_channel(force: str = "auto") -> str:
    global _PICKED
    if _PICKED:
        return _PICKED
    order = ["none", "socks5", "jp"] if force == "auto" else [force]
    labels = {"none": "direct", "socks5": "SOCKS5 proxy", "jp": "JP jump host"}
    for mode in order:
        try:
            r = subprocess.run(_base_ssh(mode) + [f"{USER}@{HOST}", "echo ok"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=25)
            if r.returncode == 0 and "ok" in r.stdout:
                _PICKED = mode
                print(f"[INFO] SSH channel: {labels.get(mode, mode)}")
                return mode
        except Exception:
            pass
    raise SystemExit("[FAIL] Cannot connect to VPS via direct, SOCKS5 proxy, or JP jump host")


def ssh(cmd: str, *, proxy: str, check: bool = True, timeout: int = 180) -> subprocess.CompletedProcess:
    r = subprocess.run(
        _base_ssh(proxy) + [f"{USER}@{HOST}", cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
    )
    if check and r.returncode != 0:
        raise RuntimeError(f"Remote command failed (rc={r.returncode}):\nSTDOUT:\n{r.stdout}\nSTDERR:\n{r.stderr}")
    return r


def scp(local: Path, remote: str, *, proxy: str) -> None:
    r = subprocess.run(_base_scp(proxy) + [str(local), f"{USER}@{HOST}:{remote}"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    if r.returncode != 0:
        raise RuntimeError(f"SCP upload failed:\n{r.stdout}\n{r.stderr}")


def cmd_inspect(args) -> int:
    proxy = pick_channel(args.proxy)
    script = r"""
echo "ARCH=$(uname -m) OS=$(uname -s)"
echo "DISK=$(df -h /opt | tail -1)"
echo "MEM=$(free -m | awk 'NR==2{print $2"MB total, "$7"MB avail"}')"
echo "STOCKPANEL_ACTIVE=$(systemctl is-active stockpanel 2>/dev/null || true)"
echo "FOLIOV3_ACTIVE=$(systemctl is-active folio-v3 2>/dev/null || true)"
echo "--- SYSTEMD stockpanel.service ---"
cat /etc/systemd/system/stockpanel.service 2>/dev/null || true
echo "--- CADDY stock.caddy ---"
cat /etc/caddy/stock.caddy 2>/dev/null || true
echo "--- DOWNLOADS ---"
ls -la /opt/stockpanel/schwab_sync/web/static/download 2>/dev/null || true
echo "--- LEGACY DB TABLE COUNTS ---"
/opt/stockpanel/.venv/bin/python - << 'PYEOF'
import sqlite3, yaml
c = sqlite3.connect("file:/opt/stockpanel/data/state.db?mode=ro", uri=True)
for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table'"):
    print(f"  table {t}: {c.execute(f'SELECT count(*) FROM {t}').fetchone()[0]}")
print("  kv keys:", [r[0] for r in c.execute("SELECT key FROM kv")])
d = yaml.safe_load(open("/opt/stockpanel/config.yaml"))
print("--- LEGACY CONFIG SUMMARY (REDACTED) ---")
print("  schwab.mode:", d.get("schwab", {}).get("mode"), "enabled:", d.get("schwab", {}).get("enabled"))
print("  moomoo.enabled:", d.get("moomoo", {}).get("enabled"), "channel:", d.get("moomoo", {}).get("channel"), "group:", d.get("moomoo", {}).get("group"))
print("  moomoo.appkey_pem:", d.get("moomoo", {}).get("appkey_pem"), "has_appkey_id:", bool(d.get("moomoo", {}).get("appkey_id")))
print("  trading.enabled:", d.get("trading", {}).get("enabled"), "dry_run:", d.get("trading", {}).get("dry_run"))
print("  web.auth_user_set:", bool(d.get("web", {}).get("auth_user")), "has_pwd_hash:", bool(d.get("web", {}).get("auth_password_sha256")))
PYEOF
"""
    r = ssh(script, proxy=proxy, check=False)
    print(r.stdout)
    if r.stderr.strip():
        print("STDERR:", r.stderr.strip())
    return r.returncode


def build_linux_bundle(arch: str, tag: str) -> Path:
    goarch = "arm64" if arch in ("aarch64", "arm64") else "amd64"
    print(f"[INFO] Cross-compiling Go binary for linux/{goarch}...")
    bin_path = ROOT / "build" / "folio-linux"
    bin_path.parent.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env["GOOS"] = "linux"
    env["GOARCH"] = goarch
    env["CGO_ENABLED"] = "0"
    r = subprocess.run(["go", "build", "-trimpath", "-ldflags=-s -w", "-o", str(bin_path), "./cmd/folio"], cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise RuntimeError(f"Cross-compile failed:\n{r.stderr}")
    print(f"[ OK ] Built {bin_path} ({bin_path.stat().st_size // 1024} KB)")

    dist_index = ROOT / "web" / "dist" / "index.html"
    if not dist_index.is_file():
        raise RuntimeError("Missing web/dist/index.html — run frontend build first")

    out_tgz = ROOT / "build" / f"folio-v4-{tag}.tgz"
    with tarfile.open(out_tgz, "w:gz") as tf:
        info = tf.gettarinfo(str(bin_path), arcname="folio")
        info.mode = 0o755
        with open(bin_path, "rb") as f:
            tf.addfile(info, f)
        tf.add(ROOT / "web" / "dist", arcname="web/dist")
        tf.add(ROOT / "config.example.yaml", arcname="config.example.yaml")
    print(f"[ OK ] Packed release bundle: {out_tgz.name} ({out_tgz.stat().st_size // 1024} KB)")
    old_bundles = sorted(bin_path.parent.glob("folio-v4-*.tgz"), key=lambda p: p.stat().st_mtime, reverse=True)
    for stale in old_bundles[KEEP_LOCAL_BUNDLES:]:
        stale.unlink(missing_ok=True)
    return out_tgz


def cmd_deploy(args) -> int:
    proxy = pick_channel(args.proxy)
    tag = time.strftime("%Y%m%d-%H%M%S")

    # 1. Detect remote architecture
    arch = ssh("uname -m", proxy=proxy).stdout.strip()
    print(f"[INFO] Remote architecture: {arch}")

    # 2. Run local frontend & backend test/build gates
    if not args.skip_tests:
        print("[INFO] Running frontend typecheck, tests, and production build...")
        npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
        for script_name in ("typecheck", "test", "build"):
            rf = subprocess.run([npm_cmd, "run", script_name], cwd=ROOT / "web", capture_output=True, text=True, encoding="utf-8", errors="replace")
            if rf.returncode != 0:
                raise RuntimeError(f"Frontend npm run {script_name} failed:\n{rf.stdout}\n{rf.stderr}")
        print("[ OK ] Frontend typecheck + tests + build passed")

        print("[INFO] Running Go vet & backend tests...")
        rv = subprocess.run(["go", "vet", "./..."], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if rv.returncode != 0:
            raise RuntimeError(f"go vet failed:\n{rv.stdout}\n{rv.stderr}")
        r = subprocess.run(["go", "test", "./..."], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode != 0:
            raise RuntimeError(f"Go tests failed:\n{r.stdout}\n{r.stderr}")
        print("[ OK ] All Go vet & tests passed")

    bundle = build_linux_bundle(arch, tag)

    # 3. Upload bundle and perform atomic upgrade with SQLite hot backup & automatic rollback
    remote_tgz = f"/tmp/folio-v4-{tag}.tgz"
    scp(bundle, remote_tgz, proxy=proxy)
    print(f"[ OK ] Uploaded bundle to {remote_tgz}")

    setup_script = f"""
set -euo pipefail
sudo mkdir -p {REMOTE_DIR}/releases/{tag} {REMOTE_DIR}/data/downloads {REMOTE_DIR}/backups
sudo chown -R $(id -un):$(id -gn) {REMOTE_DIR}

# 0. Record current release before making any changes (for atomic rollback)
PREV_RELEASE="$(readlink -f {REMOTE_DIR}/current 2>/dev/null || true)"
echo "PREV_RELEASE=${{PREV_RELEASE:-none}}"

# 1. Unpack new release cleanly into immutable version directory
tar xzf {remote_tgz} -C {REMOTE_DIR}/releases/{tag}
chmod +x {REMOTE_DIR}/releases/{tag}/folio
rm -f {remote_tgz}

# 2a. Hot-backup existing live folio.db BEFORE atomic release upgrade
if [ -f {REMOTE_DIR}/data/folio.db ]; then
  python3 -c "import sqlite3; s=sqlite3.connect('{REMOTE_DIR}/data/folio.db', timeout=15); d=sqlite3.connect('{REMOTE_DIR}/backups/folio-db-pre-{tag}.db'); s.backup(d); d.close(); s.close()"
  chmod 600 {REMOTE_DIR}/backups/folio-db-pre-{tag}.db
  echo "[ OK ] Hot-backed up production folio.db -> {REMOTE_DIR}/backups/folio-db-pre-{tag}.db"
fi

# 2b. Hot-backup legacy SQLite DB if present (read-only, never touches original state.db!)
if [ -f {LEGACY_DIR}/data/state.db ] && [ ! -f {REMOTE_DIR}/data/folio.db ]; then
  {LEGACY_DIR}/.venv/bin/python -c "import sqlite3; s=sqlite3.connect('file:{LEGACY_DIR}/data/state.db?mode=ro', uri=True); d=sqlite3.connect('{REMOTE_DIR}/backups/legacy-state-{tag}.db'); s.backup(d); d.close(); s.close()"
  echo "[ OK ] Hot-backed up legacy state.db"
fi

# 3. Preserve Android APK downloads (only seed from legacy if not yet present, never overwrite newer APKs!)
if [ ! -f {REMOTE_DIR}/data/downloads/latest.json ] && [ -d {LEGACY_DIR}/schwab_sync/web/static/download ]; then
  cp -a {LEGACY_DIR}/schwab_sync/web/static/download/. {REMOTE_DIR}/data/downloads/
  echo "[ OK ] Seeded Android download assets from legacy"
fi

# 4. Generate {REMOTE_DIR}/config.yaml from legacy config.yaml if not yet created (preserves auth, moomoo AppKey, schwab mode!)
if [ ! -f {REMOTE_DIR}/config.yaml ]; then
  {LEGACY_DIR}/.venv/bin/python - << 'PYEOF'
import yaml
src = yaml.safe_load(open("{LEGACY_DIR}/config.yaml")) or {{}}
def sec(name):
    return src.get(name) or {{}}
app_s, schwab_s, moomoo_s, sync_s, quotes_s, trading_s, web_s = (
    sec("app"), sec("schwab"), sec("moomoo"), sec("sync"), sec("quotes"), sec("trading"), sec("web")
)
out = {{
    "app": {{
        "host": "127.0.0.1",
        "port": 8787,
        "log_level": app_s.get("log_level", "INFO"),
        "display_timezone": app_s.get("display_timezone", "Asia/Shanghai"),
        "market_timezone": app_s.get("market_timezone", "America/New_York"),
        "data_dir": "{REMOTE_DIR}/data",
        "cors_origins": [],
        "trusted_proxies": ["127.0.0.1", "::1"],
    }},
    "schwab": {{
        "enabled": schwab_s.get("enabled", True),
        "mode": schwab_s.get("mode", "csv"),
        "client_id": schwab_s.get("client_id", ""),
        "client_secret": schwab_s.get("client_secret", ""),
        "redirect_uri": schwab_s.get("redirect_uri", "https://127.0.0.1:8443/callback"),
        "scope": schwab_s.get("scope", "readonly"),
        "account_hashes": schwab_s.get("account_hashes") or [],
        "include_asset_types": schwab_s.get("include_asset_types") or ["EQUITY","ETF","COLLECTIVE_INVESTMENT","MUTUAL_FUND","FIXED_INCOME"],
        "exclude_symbols": schwab_s.get("exclude_symbols") or [],
        "verify_ssl": schwab_s.get("verify_ssl", True),
        "proxy": schwab_s.get("proxy", ""),
        "poll_seconds_market": schwab_s.get("poll_seconds_market", 30),
        "poll_seconds_offhours": schwab_s.get("poll_seconds_offhours", 300),
        "orders_poll_seconds": schwab_s.get("orders_poll_seconds", 20),
    }},
    "ibkr": {{
        "enabled": False,
        "mode": "mcp",
        "mcp_url": "https://api.ibkr.com/v1/api/mcp-public",
        "oauth_redirect_uri": "",
        "oauth_scope": "mcp.read mcp.write mcp.orders.stage",
        "currencies": ["USD"],
        "keepalive_seconds": 180,
        "base_url": "https://127.0.0.1:5000/v1/api",
        "verify_ssl": False,
        "account_ids": [],
        "fractional_enabled": True,
        "poll_seconds_market": 30,
        "poll_seconds_offhours": 300,
    }},
    "moomoo": {{
        "enabled": moomoo_s.get("enabled", True),
        "channel": "rest",
        "base_url": moomoo_s.get("base_url", "https://webapi.moomoo.com"),
        "appkey_id": moomoo_s.get("appkey_id", ""),
        "appkey_pem": moomoo_s.get("appkey_pem", ""),
        "group": moomoo_s.get("group", "Schwab"),
        "manage_mode": moomoo_s.get("manage_mode", "mirror"),
        "prune_scope": moomoo_s.get("prune_scope", "ours"),
        "market_prefix": moomoo_s.get("market_prefix", "US"),
        "quote_seconds": moomoo_s.get("quote_seconds", 20),
        "symbol_overrides": moomoo_s.get("symbol_overrides") or {{}},
    }},
    "sync": {{
        "reconcile_seconds": sync_s.get("reconcile_seconds", 600),
        "debounce_seconds": sync_s.get("debounce_seconds", 45),
        "dry_run": sync_s.get("dry_run", False),
        "min_snapshot_coverage": 0.80,
    }},
    "quotes": {{
        "provider": quotes_s.get("provider", "auto"),
    }},
    "ledger": {{
        "cost_basis_method": "hifo",
    }},
    "trading": {{
        "enabled": bool(trading_s.get("enabled", False)),
        "dry_run": bool(trading_s.get("dry_run", True)),
        "require_preview": bool(trading_s.get("require_preview", True)),
        "max_order_notional": trading_s.get("max_order_notional", 25000),
        "allowed_accounts": trading_s.get("allowed_accounts") or [],
    }},
    "web": {{
        "refresh_seconds": web_s.get("refresh_seconds", 5),
        "auth_user": web_s.get("auth_user", ""),
        "auth_password_hash": web_s.get("auth_password_sha256", ""),
        "auth_ttl_days": web_s.get("auth_ttl_days", 30),
        "public_demo": True,
        "static_dist_dir": "{REMOTE_DIR}/current/web/dist",
        "downloads_dir": "{REMOTE_DIR}/data/downloads",
    }},
}}
with open("{REMOTE_DIR}/config.yaml", "w", encoding="utf-8") as f:
    yaml.safe_dump(out, f, allow_unicode=True, sort_keys=False)
PYEOF
  chmod 600 {REMOTE_DIR}/config.yaml
  echo "[ OK ] Created {REMOTE_DIR}/config.yaml (chmod 600)"
fi

# 5. Atomic symlink flip to new release
ln -sfn {REMOTE_DIR}/releases/{tag} {REMOTE_DIR}/current

# 6. Install/update dedicated folio-v3 systemd unit (leaves stockpanel.service intact)
sudo tee /etc/systemd/system/folio-v3.service > /dev/null << 'UNIT'
[Unit]
Description=Folio Workstation v4 (Go + React)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=folio
Group=folio
WorkingDirectory={REMOTE_DIR}
ExecStart={REMOTE_DIR}/current/folio serve --config {REMOTE_DIR}/config.yaml
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths={REMOTE_DIR}/data {REMOTE_DIR}/backups
MemoryMax=512M
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload

# 7. Ensure legacy stockpanel stays stopped so single-use Schwab refresh_token cannot collide!
sudo systemctl stop stockpanel 2>/dev/null || true
sudo systemctl disable stockpanel 2>/dev/null || true

# 8. First-time read-only migration of legacy state.db + encrypted import of live schwab_tokens.json
if [ ! -f {REMOTE_DIR}/data/folio.db ] && [ -f {LEGACY_DIR}/data/state.db ]; then
  TOK_ARG=""
  if [ -f {LEGACY_DIR}/data/schwab_tokens.json ]; then
    TOK_ARG="--tokens {LEGACY_DIR}/data/schwab_tokens.json"
  fi
  {REMOTE_DIR}/current/folio migrate-legacy --config {REMOTE_DIR}/config.yaml $TOK_ARG {LEGACY_DIR}/data/state.db
  echo "[ OK ] Migrated legacy production database & encrypted Schwab OAuth tokens"
fi

# 9. Enable & restart folio-v3 with automatic atomic rollback to previous release on any health failure!
sudo systemctl enable folio-v3
sudo systemctl restart folio-v3

HEALTHY=0
for i in $(seq 1 25); do
  code=$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/api/v1/health 2>/dev/null || echo 000)
  if [ "$code" = "200" ]; then
    HEALTHY=1
    break
  fi
  sleep 1
done

if [ "$HEALTHY" != "1" ]; then
  echo "[FAIL] folio-v3 failed health check! Rolling back..." >&2
  journalctl -u folio-v3 -n 50 --no-pager >&2 || true
  if [ -n "$PREV_RELEASE" ] && [ -d "$PREV_RELEASE" ] && [ "$PREV_RELEASE" != "{REMOTE_DIR}/releases/{tag}" ]; then
    echo "[ROLLBACK] Restoring previous release $PREV_RELEASE" >&2
    sudo systemctl stop folio-v3 || true
    ln -sfn "$PREV_RELEASE" {REMOTE_DIR}/current
    if [ -f {REMOTE_DIR}/backups/folio-db-pre-{tag}.db ]; then
      cp -f {REMOTE_DIR}/backups/folio-db-pre-{tag}.db {REMOTE_DIR}/data/folio.db
      rm -f {REMOTE_DIR}/data/folio.db-wal {REMOTE_DIR}/data/folio.db-shm
      chmod 600 {REMOTE_DIR}/data/folio.db
      echo "[ROLLBACK] Restored pre-upgrade folio.db snapshot" >&2
    fi
    sudo systemctl start folio-v3 || true
  else
    echo "[ROLLBACK] Falling back to legacy stockpanel..." >&2
    sudo systemctl stop folio-v3 || true
    sudo systemctl disable folio-v3 || true
    sudo systemctl enable stockpanel || true
    sudo systemctl start stockpanel || true
  fi
  exit 1
fi

echo "{tag}" > {REMOTE_DIR}/VERSION
echo "[ OK ] Folio Workstation v4 (folio-v3.service) is LIVE and HEALTHY on 127.0.0.1:8787"

# 10. Prune old releases & DB backups to prevent VPS disk exhaustion
ls -1dt {REMOTE_DIR}/releases/* 2>/dev/null | tail -n +{KEEP_RELEASES + 1} | xargs -r rm -rf || true
ls -1t {REMOTE_DIR}/backups/folio-db-pre-*.db 2>/dev/null | tail -n +{KEEP_BACKUPS + 1} | xargs -r rm -f || true
echo "[ OK ] Retained latest {KEEP_RELEASES} releases & {KEEP_BACKUPS} DB backups"
set +eo pipefail
echo "--- DOCTOR ---"
{REMOTE_DIR}/current/folio doctor --config {REMOTE_DIR}/config.yaml
echo "--- LOCAL VERIFY ---"
echo "HEALTH=$(curl -s http://127.0.0.1:8787/api/v1/health)"
echo "SESSION=$(curl -s http://127.0.0.1:8787/api/v1/auth/session)"
echo "SPA_COCKPIT=$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/cockpit)"
echo "UNUSUAL_STATUS=$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/api/v1/unusual)"
echo "BENCHMARKS=$(curl -s http://127.0.0.1:8787/api/v1/benchmarks/pulse | head -c 160)"
echo "TAXLOTS=$(curl -s 'http://127.0.0.1:8787/api/v1/ledger/tax-lots?method=hifo' | head -c 160)"
echo "RESEARCH=$(curl -s http://127.0.0.1:8787/api/v1/research/NVDA/overview | head -c 160)"
echo "RADAR=$(curl -s http://127.0.0.1:8787/api/v1/radar/feed | head -c 160)"
echo "WATCHLIST=$(curl -s http://127.0.0.1:8787/api/v1/watchlist/us | head -c 160)"
echo "DOWNLOAD_STATUS=$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/static/download/latest.json)"
echo "SSE_LOCAL_FIRST=$(curl -sN --max-time 3 http://127.0.0.1:8787/api/v1/stream 2>/dev/null | head -n 4 | tr '\\n' ' ')"
echo "MEM_RSS=$(ps -o rss= -p $(systemctl show -p MainPID --value folio-v3) 2>/dev/null || echo ?)"
"""

    r = ssh(setup_script, proxy=proxy, check=False, timeout=240)
    print(r.stdout)
    if r.returncode != 0:
        print("STDERR:\n", r.stderr)
        return r.returncode

    # Verify external public HTTPS URL via Cloudflare + Caddy!
    base_url = PUBLIC_URL.rstrip("/")
    print(f"[INFO] Verifying public HTTPS endpoint {base_url} ...")
    pub_cmd = (
        "echo PUB_COCKPIT=$(curl -s -o /dev/null -w '%{http_code}' __PUB__/cockpit); "
        "echo PUB_SEC_TXT=$(curl -s -o /dev/null -w '%{http_code}' __PUB__/.well-known/security.txt); "
        "echo PUB_HEALTH=$(curl -s __PUB__/api/v1/health); "
        "echo PUB_SESSION=$(curl -s __PUB__/api/v1/auth/session); "
        "echo PUB_UNUSUAL=$(curl -s -o /dev/null -w '%{http_code}' __PUB__/api/v1/unusual); "
        "echo PUB_BENCH=$(curl -s __PUB__/api/v1/benchmarks/pulse | head -c 160); "
        "echo PUB_TAXLOTS=$(curl -s '__PUB__/api/v1/ledger/tax-lots?method=hifo' | head -c 160); "
        "echo PUB_RESEARCH=$(curl -s __PUB__/api/v1/research/NVDA/overview | head -c 160); "
        "echo PUB_RADAR=$(curl -s __PUB__/api/v1/radar/feed | head -c 160); "
        "echo PUB_DOWNLOAD=$(curl -s -o /dev/null -w '%{http_code}' __PUB__/static/download/latest.json); "
        "echo '--- PUB_SSE_RAW ---'; "
        "curl -sNi --max-time 4 __PUB__/api/v1/stream 2>/dev/null | head -n 25 || true"
    ).replace("__PUB__", base_url)
    pub = ssh(
        pub_cmd,
        proxy=proxy,
        check=False,
    )
    print(pub.stdout.strip())
    return 0


def cmd_rollback_prev(args) -> int:
    proxy = pick_channel(args.proxy)
    r = ssh(
        f"CUR=$(readlink -f {REMOTE_DIR}/current 2>/dev/null || true); "
        f"PREV=$(ls -1dt {REMOTE_DIR}/releases/* | grep -vxF \"$CUR\" | head -n 1 || true); "
        f"if [ -z \"$PREV\" ]; then echo '[FAIL] No previous release found' >&2; exit 1; fi; "
        f"echo \"Rolling back $CUR -> $PREV\"; "
        f"ln -sfn \"$PREV\" {REMOTE_DIR}/current; "
        f"basename \"$PREV\" > {REMOTE_DIR}/VERSION; "
        f"sudo systemctl restart folio-v3; sleep 2; "
        f"echo ACTIVE=$(systemctl is-active folio-v3); "
        f"echo VERSION=$(cat {REMOTE_DIR}/VERSION); "
        f"echo HEALTH=$(curl -s http://127.0.0.1:8787/api/v1/health)",
        proxy=proxy,
    )
    print(r.stdout.strip())
    return 0


def cmd_rollback_legacy(args) -> int:
    proxy = pick_channel(args.proxy)
    r = ssh(
        "sudo systemctl stop folio-v3 2>/dev/null || true; "
        "sudo systemctl disable folio-v3 2>/dev/null || true; "
        "sudo systemctl enable stockpanel; "
        "sudo systemctl start stockpanel; "
        "sleep 2; systemctl is-active stockpanel",
        proxy=proxy,
    )
    print(r.stdout.strip())
    return 0


def cmd_status(args) -> int:
    proxy = pick_channel(args.proxy)
    r = ssh(
        f"echo FOLIO_V3=$(systemctl is-active folio-v3 2>/dev/null || true); "
        f"echo LEGACY=$(systemctl is-active stockpanel 2>/dev/null || true); "
        f"echo VERSION=$(cat {REMOTE_DIR}/VERSION 2>/dev/null || echo none); "
        f"echo HEALTH=$(curl -s http://127.0.0.1:8787/api/v1/health); "
        f"echo SESSION=$(curl -s http://127.0.0.1:8787/api/v1/auth/session); "
        f"journalctl -u folio-v3 -n 15 --no-pager 2>/dev/null || true",
        proxy=proxy,
        check=False,
    )
    print(r.stdout.strip())
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=["inspect", "deploy", "rollback-prev", "rollback-legacy", "status"])
    ap.add_argument("--proxy", choices=["auto", "none", "socks5", "jp"], default="auto")
    ap.add_argument("--skip-tests", action="store_true")
    args = ap.parse_args()
    return {
        "inspect": cmd_inspect,
        "deploy": cmd_deploy,
        "rollback-prev": cmd_rollback_prev,
        "rollback-legacy": cmd_rollback_legacy,
        "status": cmd_status,
    }[args.command](args)


if __name__ == "__main__":
    raise SystemExit(main())

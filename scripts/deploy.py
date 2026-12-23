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
import concurrent.futures
import hashlib
import os
import shlex
import signal
import subprocess
import sys
import tarfile
import threading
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

HOST = os.environ.get("DEPLOY_HOST", "")
PORT = os.environ.get("DEPLOY_PORT", "22")
USER = os.environ.get("DEPLOY_USER", "folio")
KEY = os.environ.get("DEPLOY_KEY", "")
JP_HOST = os.environ.get("DEPLOY_JP_HOST", "")
JP_USER = os.environ.get("DEPLOY_JP_USER", "ubuntu")
JP_KEY = os.environ.get("DEPLOY_JP_KEY", "")
KNOWN_HOSTS = os.environ.get("DEPLOY_KNOWN_HOSTS", "").strip()
REMOTE_DIR = os.environ.get("DEPLOY_DIR", "/opt/folio-v3")
PUBLIC_URL = os.environ.get("DEPLOY_PUBLIC_URL", "")
KEEP_RELEASES = int(os.environ.get("DEPLOY_KEEP_RELEASES", "5"))
KEEP_BACKUPS = int(os.environ.get("DEPLOY_KEEP_BACKUPS", "10"))
KEEP_LOCAL_BUNDLES = int(os.environ.get("DEPLOY_KEEP_LOCAL_BUNDLES", "3"))
LEGACY_DIR = "/opt/stockpanel"
SOCKS_HELPER = (ROOT / "scripts" / "socks5_dial.py").as_posix()
PYTHON_POSIX = Path(sys.executable).as_posix()

_PICKED: str | None = None
_CHANNEL_LABELS = {"none": "direct", "socks5": "SOCKS5 proxy", "jp": "JP jump host"}


def _kill_proc_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            try:
                proc.kill()
            except OSError:
                pass


def _run_killable(
    cmd: list[str],
    *,
    timeout: int,
    stdin_bytes: bytes | None = None,
) -> subprocess.CompletedProcess:
    """Run a command with guaranteed Windows process-tree teardown on timeout.

    Standard subprocess.run(..., timeout=...) on Windows only terminates the top-level
    process (e.g. scp.exe/ssh.exe), leaving child ProxyCommand processes holding pipe
    handles open and causing communicate() to hang indefinitely past the timeout.
    """
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE if stdin_bytes is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=(os.name != "nt"),
    )
    try:
        out_b, err_b = proc.communicate(input=stdin_bytes, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        _kill_proc_tree(proc)
        try:
            out_b, err_b = proc.communicate(timeout=5)
        except Exception:
            out_b, err_b = b"", b""
        raise subprocess.TimeoutExpired(
            cmd,
            timeout,
            output=out_b.decode("utf-8", errors="replace"),
            stderr=err_b.decode("utf-8", errors="replace"),
        ) from exc
    return subprocess.CompletedProcess(
        cmd,
        proc.returncode,
        out_b.decode("utf-8", errors="replace"),
        err_b.decode("utf-8", errors="replace"),
    )


def _quote_proxy_arg(value: str) -> str:
    if os.name == "nt":
        escaped = value.replace('"', '\\"')
        return f'"{escaped}"'
    return shlex.quote(value)


def _jp_proxy_cmd() -> str:
    parts = ["ssh"]
    if JP_KEY:
        parts += ["-i", _quote_proxy_arg(Path(JP_KEY).as_posix())]
    parts += [
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=15",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=4",
    ]
    if KNOWN_HOSTS:
        parts += [
            "-o", "StrictHostKeyChecking=yes",
            "-o", f"UserKnownHostsFile={_quote_proxy_arg(Path(KNOWN_HOSTS).as_posix())}",
        ]
    else:
        parts += ["-o", "StrictHostKeyChecking=accept-new"]
    parts += [f"{JP_USER}@{JP_HOST}", "-W", "%h:%p"]
    return " ".join(parts)


def _base_ssh(proxy: str) -> list[str]:
    cmd = ["ssh"]
    if KEY:
        cmd += ["-i", KEY]
    cmd += [
        "-p", PORT,
        "-o", "BatchMode=yes",
        "-o", f"StrictHostKeyChecking={'yes' if KNOWN_HOSTS else 'accept-new'}",
        "-o", "ConnectTimeout=15",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=4",
    ]
    if KNOWN_HOSTS:
        cmd += ["-o", f"UserKnownHostsFile={Path(KNOWN_HOSTS).as_posix()}"]
    if proxy == "socks5":
        cmd += ["-o", f"ProxyCommand={_quote_proxy_arg(PYTHON_POSIX)} {_quote_proxy_arg(SOCKS_HELPER)} %h %p"]
    elif proxy == "jp":
        cmd += ["-o", f"ProxyCommand={_jp_proxy_cmd()}"]
    return cmd


def _probe_channel(mode: str) -> tuple[bool, bool, str]:
    """Return (reachable, is_hairpin, src_ip) for the given SSH channel."""
    if mode == "jp" and not JP_HOST:
        return False, False, ""
    try:
        r = _run_killable(
            _base_ssh(mode) + [f"{USER}@{HOST}", "echo ok; echo CONN=$SSH_CONNECTION"],
            timeout=15,
        )
        if r.returncode != 0 or "ok" not in r.stdout:
            return False, False, ""
        src_ip = ""
        for line in r.stdout.splitlines():
            if line.startswith("CONN="):
                parts = line[5:].strip().split()
                if parts:
                    src_ip = parts[0]
                break
        is_hairpin = bool(src_ip and src_ip == HOST)
        return True, is_hairpin, src_ip
    except Exception:
        return False, False, ""


def pick_channel(force: str = "auto") -> str:
    global _PICKED
    if _PICKED and force == "auto":
        return _PICKED
    if force != "auto":
        ok, is_hairpin, src_ip = _probe_channel(force)
        if ok:
            _PICKED = force
            extra = f" (WARN: self-hairpin {src_ip} -> {HOST})" if is_hairpin else ""
            print(f"[INFO] SSH channel: {_CHANNEL_LABELS.get(force, force)}{extra}", flush=True)
            return force
        raise SystemExit(f"[FAIL] Cannot connect to VPS via forced channel '{force}'")

    hairpin_fallback: str | None = None
    # Prefer direct when NOT hairpinned through HK VPS itself; otherwise automatically use JP jump host
    # to avoid Clash TUN / HK proxy self-hairpin loops that throttle bulk uploads to ~15 KB/s.
    for mode in ("none", "jp", "socks5"):
        ok, is_hairpin, src_ip = _probe_channel(mode)
        if not ok:
            continue
        if not is_hairpin:
            _PICKED = mode
            print(f"[INFO] SSH channel: {_CHANNEL_LABELS.get(mode, mode)} (peer={src_ip or 'ok'})", flush=True)
            return mode
        if hairpin_fallback is None:
            hairpin_fallback = mode
        print(
            f"[WARN] Channel '{_CHANNEL_LABELS.get(mode, mode)}' hairpins through HK VPS itself "
            f"({src_ip} -> {HOST}), which severely throttles uploads; checking cleaner route...",
            flush=True,
        )

    if hairpin_fallback is not None:
        _PICKED = hairpin_fallback
        print(
            f"[WARN] Falling back to hairpinned channel: {_CHANNEL_LABELS.get(hairpin_fallback, hairpin_fallback)}",
            flush=True,
        )
        return hairpin_fallback
    raise SystemExit("[FAIL] Cannot connect to VPS via direct, JP jump host, or SOCKS5 proxy")


def ssh(cmd: str, *, proxy: str, check: bool = True, timeout: int = 180) -> subprocess.CompletedProcess:
    try:
        r = _run_killable(_base_ssh(proxy) + [f"{USER}@{HOST}", cmd], timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"Remote command timed out after {timeout}s:\nSTDOUT:\n{exc.output}\nSTDERR:\n{exc.stderr}") from exc
    if check and r.returncode != 0:
        raise RuntimeError(f"Remote command failed (rc={r.returncode}):\nSTDOUT:\n{r.stdout}\nSTDERR:\n{r.stderr}")
    return r


def _stream_upload_once(local: Path, remote: str, *, proxy: str, expected_sha256: str, total_size: int) -> None:
    """Upload file by streaming into remote `cat` over SSH with live progress, stall watchdog, and SHA-256 check.

    Avoids Windows OpenSSH 9.5p2 SFTP/scp hang bugs and detects slow/stalled routes early.
    """
    remote_tmp = f"{remote}.part"
    q_remote = shlex.quote(remote)
    q_tmp = shlex.quote(remote_tmp)
    remote_cmd = (
        f"rm -f {q_tmp} {q_remote} && "
        f"cat > {q_tmp} && "
        f"mv -f {q_tmp} {q_remote} && "
        f"sha256sum {q_remote} | awk '{{print $1}}'"
    )
    proc = subprocess.Popen(
        _base_ssh(proxy) + [f"{USER}@{HOST}", remote_cmd],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=(os.name != "nt"),
    )
    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None

    state = {"sent": 0, "last_progress": time.monotonic(), "write_err": None, "done": False}
    t0 = time.monotonic()

    def _writer() -> None:
        try:
            with open(local, "rb") as f:
                while True:
                    chunk = f.read(65536)
                    if not chunk:
                        break
                    proc.stdin.write(chunk)
                    proc.stdin.flush()
                    state["sent"] += len(chunk)
                    state["last_progress"] = time.monotonic()
        except Exception as exc:
            state["write_err"] = exc
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass
            state["done"] = True

    wt = threading.Thread(target=_writer, daemon=True)
    wt.start()

    last_log = t0
    stall_limit = 30.0
    max_total = 240.0
    while proc.poll() is None:
        now = time.monotonic()
        elapsed = now - t0
        sent = state["sent"]
        if state["write_err"] is not None:
            _kill_proc_tree(proc)
            raise RuntimeError(f"Upload writer failed at {sent // 1024} KB: {state['write_err']}")
        if now - last_log >= 4.0 and sent > 0:
            kb_s = (sent / 1024.0) / max(elapsed, 0.1)
            pct = min(100.0, sent * 100.0 / max(total_size, 1))
            print(
                f"[INFO] Uploading via {_CHANNEL_LABELS.get(proxy, proxy)}: "
                f"{sent // 1024}/{total_size // 1024} KB ({pct:.0f}%, {kb_s:.0f} KB/s)",
                flush=True,
            )
            last_log = now
        # Abort early if stalled > 30s or average speed after 20s is still < 25 KB/s (hairpin throttle)
        if not state["done"] and (now - state["last_progress"]) > stall_limit:
            _kill_proc_tree(proc)
            raise RuntimeError(f"Upload stalled for >{int(stall_limit)}s at {sent // 1024} KB")
        if elapsed > 20.0 and sent < total_size and ((sent / 1024.0) / elapsed) < 25.0:
            _kill_proc_tree(proc)
            raise RuntimeError(f"Upload severely throttled ({(sent / 1024.0) / elapsed:.1f} KB/s)")
        if elapsed > max_total:
            _kill_proc_tree(proc)
            raise RuntimeError(f"Upload exceeded max timeout ({int(max_total)}s)")
        time.sleep(0.25)

    try:
        out_b, err_b = proc.communicate(timeout=10)
    except subprocess.TimeoutExpired as exc:
        _kill_proc_tree(proc)
        raise RuntimeError("SSH stream upload hung waiting for remote SHA-256 response") from exc
    finally:
        wt.join(timeout=5)
    out = out_b.decode("utf-8", errors="replace").strip()
    err = err_b.decode("utf-8", errors="replace").strip()
    if proc.returncode != 0:
        raise RuntimeError(f"SSH stream upload failed (rc={proc.returncode}): {err or out}")
    got_sha = out.splitlines()[-1].strip() if out else ""
    if got_sha != expected_sha256:
        raise RuntimeError(f"SHA-256 mismatch after upload: local={expected_sha256[:12]} remote={got_sha[:12]}")
    elapsed = max(time.monotonic() - t0, 0.1)
    print(
        f"[ OK ] Uploaded {local.name} ({total_size // 1024} KB) in {elapsed:.1f}s "
        f"({(total_size / 1024.0) / elapsed:.0f} KB/s, sha256={got_sha[:12]}...)",
        flush=True,
    )


def scp(local: Path, remote: str, *, proxy: str, allow_fallback: bool = True) -> str:
    """Upload release bundle with SHA-256 verification, stall protection, and automatic channel failover.

    Returns the channel actually used for the successful upload.
    """
    total_size = local.stat().st_size
    expected_sha256 = hashlib.sha256(local.read_bytes()).hexdigest()
    candidates = [proxy]
    if allow_fallback:
        for alt in ("jp", "none", "socks5"):
            if alt == "jp" and not JP_HOST:
                continue
            if alt not in candidates:
                candidates.append(alt)

    errors: list[str] = []
    for cand in candidates:
        try:
            _stream_upload_once(local, remote, proxy=cand, expected_sha256=expected_sha256, total_size=total_size)
            return cand
        except Exception as exc:
            errors.append(f"{cand}: {exc}")
            print(f"[WARN] Upload via {_CHANNEL_LABELS.get(cand, cand)} failed: {exc}", flush=True)
    raise RuntimeError("All upload channels failed:\n  " + "\n  ".join(errors))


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
    r = subprocess.run(["go", "build", "-trimpath", "-ldflags=-s -w", "-o", str(bin_path), "./cmd/folio"], cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    if r.returncode != 0:
        raise RuntimeError(f"Cross-compile failed:\n{r.stderr}")
    print(f"[ OK ] Built {bin_path} ({bin_path.stat().st_size // 1024} KB)")

    dist_index = ROOT / "web" / "dist" / "index.html"
    if not dist_index.is_file():
        raise RuntimeError("Missing web/dist/index.html — run frontend build first")

    def _posix_mode_filter(ti: tarfile.TarInfo) -> tarfile.TarInfo:
        ti.mode = 0o755 if ti.isdir() else 0o644
        return ti

    out_tgz = ROOT / "build" / f"folio-v4-{tag}.tgz"
    with tarfile.open(out_tgz, "w:gz", compresslevel=6) as tf:
        info = tf.gettarinfo(str(bin_path), arcname="folio")
        info.mode = 0o755
        with open(bin_path, "rb") as f:
            tf.addfile(info, f)
        tf.add(ROOT / "web" / "dist", arcname="web/dist", filter=_posix_mode_filter)
        tf.add(ROOT / "config.example.yaml", arcname="config.example.yaml", filter=_posix_mode_filter)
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

    # 2. Run local frontend & backend test/build gates (in parallel)
    npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
    if not args.skip_tests:
        def _run_frontend_gates() -> None:
            for script_name in ("lint", "check:css", "test", "build"):
                rf = subprocess.run(
                    [npm_cmd, "run", script_name],
                    cwd=ROOT / "web",
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=300,
                )
                if rf.returncode != 0:
                    raise RuntimeError(f"Frontend npm run {script_name} failed:\n{rf.stdout}\n{rf.stderr}")
            print("[ OK ] Frontend lint + check:css + tests + typecheck/build passed", flush=True)

        def _run_backend_gates() -> None:
            rfmt = subprocess.run(
                ["gofmt", "-l", "cmd", "internal"],
                cwd=ROOT,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=60,
            )
            if rfmt.returncode != 0 or rfmt.stdout.strip():
                raise RuntimeError(f"Unformatted Go files:\n{rfmt.stdout}\n{rfmt.stderr}")
            rv = subprocess.run(
                ["go", "vet", "./..."],
                cwd=ROOT,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=180,
            )
            if rv.returncode != 0:
                raise RuntimeError(f"go vet failed:\n{rv.stdout}\n{rv.stderr}")
            rt = subprocess.run(
                ["go", "test", "./..."],
                cwd=ROOT,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
            )
            if rt.returncode != 0:
                raise RuntimeError(f"Go tests failed:\n{rt.stdout}\n{rt.stderr}")
            print("[ OK ] All gofmt, Go vet & tests passed", flush=True)

        print("[INFO] Running frontend & backend verification gates concurrently...", flush=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            fe_fut = pool.submit(_run_frontend_gates)
            be_fut = pool.submit(_run_backend_gates)
            fe_fut.result()
            be_fut.result()
    elif not args.skip_build:
        print("[INFO] --skip-tests set; rebuilding frontend production bundle to prevent stale web/dist...")
        rf = subprocess.run([npm_cmd, "run", "build"], cwd=ROOT / "web", capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
        if rf.returncode != 0:
            raise RuntimeError(f"Frontend npm run build failed:\n{rf.stdout}\n{rf.stderr}")
        print("[ OK ] Frontend build passed")

    bundle = build_linux_bundle(arch, tag)
    bundle_sha256 = hashlib.sha256(bundle.read_bytes()).hexdigest()

    # 3. Upload bundle to a private staging dir and perform atomic upgrade with SHA-256 verification, SQLite hot backup & automatic rollback
    q_dir = shlex.quote(REMOTE_DIR)
    ssh(
        f"DIR={q_dir}; sudo mkdir -p \"$DIR/.staging\" && sudo chown $(id -un):$(id -gn) \"$DIR/.staging\" && chmod 700 \"$DIR/.staging\"",
        proxy=proxy,
    )
    remote_tgz = f"{REMOTE_DIR}/.staging/folio-v4-{tag}.tgz"
    proxy = scp(bundle, remote_tgz, proxy=proxy, allow_fallback=(args.proxy == "auto"))
    print(f"[ OK ] Uploaded bundle to {remote_tgz}", flush=True)

    q_legacy = shlex.quote(LEGACY_DIR)
    q_tag = shlex.quote(tag)
    q_tgz = shlex.quote(remote_tgz)
    q_sha = shlex.quote(bundle_sha256)
    q_public_url = shlex.quote(PUBLIC_URL)
    setup_script = f"""
set -euo pipefail
export DIR={q_dir}
export LEGACY={q_legacy}
export TAG={q_tag}
export TGZ={q_tgz}
export EXPECTED_SHA256={q_sha}
export DEPLOY_PUBLIC_URL={q_public_url}
sudo mkdir -p "$DIR/releases/$TAG" "$DIR/data/downloads" "$DIR/backups" "$DIR/.staging"
if [ "$(stat -c %U "$DIR" 2>/dev/null || true)" != "$(id -un)" ]; then
  sudo chown -R $(id -un):$(id -gn) "$DIR"
else
  sudo chown $(id -un):$(id -gn) "$DIR" "$DIR/releases" "$DIR/data" "$DIR/data/downloads" "$DIR/backups" "$DIR/.staging"
  sudo chown -R $(id -un):$(id -gn) "$DIR/releases/$TAG"
fi
chmod 700 "$DIR/.staging"

# 0. Record current release before making any changes (for atomic rollback)
PREV_RELEASE="$(readlink -f "$DIR/current" 2>/dev/null || true)"
echo "PREV_RELEASE=${{PREV_RELEASE:-none}}"

# 1. Verify bundle SHA-256, unpack cleanly into immutable version directory & prune stale staging bundles
echo "$EXPECTED_SHA256  $TGZ" | sha256sum -c -
tar xzf "$TGZ" -C "$DIR/releases/$TAG"
chmod +x "$DIR/releases/$TAG/folio"
rm -f "$TGZ" "$TGZ.part"
find "$DIR/.staging" -maxdepth 1 -name 'folio-v4-*.tgz*' -mmin +30 -delete 2>/dev/null || true

# 1b. Zero-404 rolling asset retention: hardlink non-colliding content-hashed /assets/* from the
#     previous release (modified within last 30 days) so Cache-First SWR Service Workers and Android
#     WebViews holding a cached index.html across deploys never hit a 404 while revalidating!
if [ -n "$PREV_RELEASE" ] && [ -d "$PREV_RELEASE/web/dist/assets" ] && [ -d "$DIR/releases/$TAG/web/dist/assets" ]; then
  find "$PREV_RELEASE/web/dist/assets" -maxdepth 1 -type f -mtime -30 -print0 2>/dev/null \
    | while IFS= read -r -d '' f; do
        base="$(basename "$f")"
        dst="$DIR/releases/$TAG/web/dist/assets/$base"
        if [ ! -e "$dst" ]; then
          ln "$f" "$dst" 2>/dev/null || cp -p "$f" "$dst" 2>/dev/null || true
        fi
      done
  echo "[ OK ] Retained recent content-hashed /assets/* from previous release for zero-404 SWR"
fi

# 2a. Hot-backup existing live folio.db BEFORE atomic release upgrade (umask 077 prevents transient exposure)
if [ -f "$DIR/data/folio.db" ]; then
  (umask 077 && python3 -c "import os, sqlite3; s=sqlite3.connect(os.environ['DIR']+'/data/folio.db', timeout=15); d=sqlite3.connect(os.environ['DIR']+'/backups/folio-db-pre-'+os.environ['TAG']+'.db'); s.backup(d); d.close(); s.close()")
  chmod 600 "$DIR/backups/folio-db-pre-$TAG.db"
  echo "[ OK ] Hot-backed up production folio.db -> $DIR/backups/folio-db-pre-$TAG.db"
fi

# 2b. Hot-backup legacy SQLite DB if present (read-only, never touches original state.db!)
if [ -f "$LEGACY/data/state.db" ] && [ ! -f "$DIR/data/folio.db" ]; then
  (umask 077 && "$LEGACY/.venv/bin/python" -c "import os, sqlite3; s=sqlite3.connect('file:'+os.environ['LEGACY']+'/data/state.db?mode=ro', uri=True); d=sqlite3.connect(os.environ['DIR']+'/backups/legacy-state-'+os.environ['TAG']+'.db'); s.backup(d); d.close(); s.close()")
  chmod 600 "$DIR/backups/legacy-state-$TAG.db"
  echo "[ OK ] Hot-backed up legacy state.db"
fi

# 3. Preserve Android APK downloads (only seed from legacy if not yet present, never overwrite newer APKs!)
if [ ! -f "$DIR/data/downloads/latest.json" ] && [ -d "$LEGACY/schwab_sync/web/static/download" ]; then
  cp -a "$LEGACY/schwab_sync/web/static/download/." "$DIR/data/downloads/"
  echo "[ OK ] Seeded Android download assets from legacy"
fi

# 4. Generate $DIR/config.yaml from legacy config.yaml if not yet created (preserves auth, moomoo AppKey, schwab mode!)
if [ ! -f "$DIR/config.yaml" ]; then
  (umask 077 && "$LEGACY/.venv/bin/python" - << 'PYEOF'
import os, yaml
remote_dir = os.environ["DIR"]
legacy_dir = os.environ["LEGACY"]
src = yaml.safe_load(open(legacy_dir + "/config.yaml")) or {{}}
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
        "data_dir": remote_dir + "/data",
        "public_url": os.environ.get("DEPLOY_PUBLIC_URL", ""),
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
        "verify_ssl": True,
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
        "static_dist_dir": remote_dir + "/current/web/dist",
        "downloads_dir": remote_dir + "/data/downloads",
    }},
}}
legacy_pw_hash = web_s.get("auth_password_sha256", "")
if legacy_pw_hash and not str(legacy_pw_hash).startswith("$argon2id$"):
    print("[WARN] Copied legacy non-Argon2id auth_password_sha256; run `folio hash-password` to upgrade to Argon2id")
with open(remote_dir + "/config.yaml", "w", encoding="utf-8") as f:
    yaml.safe_dump(out, f, allow_unicode=True, sort_keys=False)
PYEOF
  )
  chmod 600 "$DIR/config.yaml"
  echo "[ OK ] Created $DIR/config.yaml (chmod 600)"
fi

# 5. Atomic symlink flip to new release
ln -sfn "$DIR/releases/$TAG" "$DIR/current"

# 6. Install/update dedicated folio-v3 systemd unit (leaves stockpanel.service intact)
RUN_GROUP="$(id -gn)"
sudo tee /etc/systemd/system/folio-v3.service > /dev/null << UNIT
[Unit]
Description=Folio Workstation v4 (Go + React)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User={USER}
Group=$RUN_GROUP
WorkingDirectory={REMOTE_DIR}
ExecStart={REMOTE_DIR}/current/folio serve --config {REMOTE_DIR}/config.yaml
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
RestrictRealtime=true
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallArchitectures=native
UMask=0077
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
if [ ! -f "$DIR/data/folio.db" ] && [ -f "$LEGACY/data/state.db" ]; then
  if [ -f "$LEGACY/data/schwab_tokens.json" ]; then
    "$DIR/current/folio" migrate-legacy --config "$DIR/config.yaml" --tokens "$LEGACY/data/schwab_tokens.json" "$LEGACY/data/state.db"
  else
    "$DIR/current/folio" migrate-legacy --config "$DIR/config.yaml" "$LEGACY/data/state.db"
  fi
  echo "[ OK ] Migrated legacy production database & encrypted Schwab OAuth tokens"
fi

# 9. Enable & restart folio-v3 with automatic atomic rollback to previous release on any health failure!
sudo systemctl enable folio-v3
sudo systemctl restart folio-v3

HEALTHY=0
for i in $(seq 1 25); do
  code=$(curl -s --connect-timeout 3 --max-time 5 -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/api/v1/health 2>/dev/null || echo 000)
  if [ "$code" = "200" ]; then
    HEALTHY=1
    break
  fi
  sleep 1
done

if [ "$HEALTHY" != "1" ]; then
  echo "[FAIL] folio-v3 failed health check! Rolling back..." >&2
  journalctl -u folio-v3 -n 50 --no-pager >&2 || true
  if [ -n "$PREV_RELEASE" ] && [ -d "$PREV_RELEASE" ] && [ "$PREV_RELEASE" != "$DIR/releases/$TAG" ]; then
    echo "[ROLLBACK] Restoring previous release $PREV_RELEASE" >&2
    sudo systemctl stop folio-v3 || true
    ln -sfn "$PREV_RELEASE" "$DIR/current"
    mkdir -p "$DIR/failed-releases"
    mv "$DIR/releases/$TAG" "$DIR/failed-releases/$TAG" 2>/dev/null || rm -rf "$DIR/releases/$TAG" || true
    if [ -f "$DIR/backups/folio-db-pre-$TAG.db" ]; then
      (umask 077 && cp -f "$DIR/backups/folio-db-pre-$TAG.db" "$DIR/data/folio.db" && rm -f "$DIR/data/folio.db-wal" "$DIR/data/folio.db-shm" && chmod 600 "$DIR/data/folio.db")
      echo "[ROLLBACK] Restored pre-upgrade folio.db snapshot" >&2
    fi
    sudo systemctl start folio-v3 || true
    for j in $(seq 1 15); do
      rb_code=$(curl -s --connect-timeout 2 --max-time 3 -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/api/v1/health 2>/dev/null || echo 000)
      if [ "$rb_code" = "200" ]; then
        echo "[ROLLBACK] Previous release healthy on 127.0.0.1:8787" >&2
        break
      fi
      sleep 1
    done
  else
    echo "[ROLLBACK] Falling back to legacy stockpanel..." >&2
    sudo systemctl stop folio-v3 || true
    sudo systemctl disable folio-v3 || true
    rm -rf "$DIR/releases/$TAG" || true
    sudo systemctl enable stockpanel || true
    sudo systemctl start stockpanel || true
  fi
  exit 1
fi

echo "$TAG" > "$DIR/VERSION"
echo "[ OK ] Folio Workstation v4 (folio-v3.service) is LIVE and HEALTHY on 127.0.0.1:8787"

# 10. Prune old releases, failed releases & DB backups to prevent VPS disk exhaustion
ls -1d "$DIR"/releases/* 2>/dev/null | sort -r | tail -n +{KEEP_RELEASES + 1} | xargs -r rm -rf || true
ls -1d "$DIR"/failed-releases/* 2>/dev/null | sort -r | tail -n +{KEEP_RELEASES + 1} | xargs -r rm -rf || true
ls -1 "$DIR"/backups/folio-db-pre-*.db 2>/dev/null | sort -r | tail -n +{KEEP_BACKUPS + 1} | xargs -r rm -f || true
echo "[ OK ] Retained latest {KEEP_RELEASES} releases/failed-releases & {KEEP_BACKUPS} DB backups"
set +eo pipefail
echo "--- LOCAL VERIFY ---"
echo "HEALTH=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/health)"
echo "SESSION=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/auth/session)"
echo "SPA_COCKPIT=$(curl -s --connect-timeout 3 --max-time 10 -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/cockpit)"
echo "UNUSUAL_STATUS=$(curl -s --connect-timeout 3 --max-time 10 -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/api/v1/unusual)"
echo "BENCHMARKS=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/benchmarks/pulse | head -c 160)"
echo "TAXLOTS=$(curl -s --connect-timeout 3 --max-time 10 'http://127.0.0.1:8787/api/v1/ledger/tax-lots?method=hifo' | head -c 160)"
echo "RESEARCH=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/research/NVDA/overview | head -c 160)"
echo "RADAR=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/radar/feed | head -c 160)"
echo "WATCHLIST=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/watchlist/us | head -c 160)"
echo "DOWNLOAD_STATUS=$(curl -s --connect-timeout 3 --max-time 10 -o /dev/null -w '%{{http_code}}' http://127.0.0.1:8787/static/download/latest.json)"
echo "SSE_LOCAL_FIRST=$(curl -sN --max-time 3 http://127.0.0.1:8787/api/v1/stream 2>/dev/null | head -n 4 | tr '\\n' ' ')"
echo "MEM_RSS=$(ps -o rss= -p $(systemctl show -p MainPID --value folio-v3) 2>/dev/null || echo ?)"
echo "--- DOCTOR ---"
"$DIR/current/folio" doctor --config "$DIR/config.yaml"
"""

    r = ssh(setup_script, proxy=proxy, check=False, timeout=240)
    print(r.stdout)
    if r.returncode != 0:
        print("STDERR:\n", r.stderr)
        return r.returncode

    local_kv = {}
    for line in r.stdout.splitlines():
        if "=" in line and line.split("=", 1)[0].strip() in ("SPA_COCKPIT", "UNUSUAL_STATUS", "HEALTH", "SESSION"):
            k, v = line.split("=", 1)
            local_kv[k.strip()] = v.strip()
    local_failures = []
    if local_kv.get("SPA_COCKPIT") != "200":
        local_failures.append(f"SPA_COCKPIT={local_kv.get('SPA_COCKPIT')!r}")
    if local_kv.get("UNUSUAL_STATUS") != "404":
        local_failures.append(f"UNUSUAL_STATUS={local_kv.get('UNUSUAL_STATUS')!r}")
    if '"ok":true' not in local_kv.get("HEALTH", ""):
        local_failures.append(f"HEALTH={local_kv.get('HEALTH')!r}")
    if '"ok":true' not in local_kv.get("SESSION", ""):
        local_failures.append(f"SESSION={local_kv.get('SESSION')!r}")
    if local_failures:
        print("[FAIL] Local endpoint assertions failed: " + "; ".join(local_failures) + " — rolling back...", file=sys.stderr)
        try:
            _rollback_with_backup(proxy=proxy, tag=tag)
        except Exception as rb_exc:
            print(f"[WARN] Automatic rollback error: {rb_exc}", file=sys.stderr)
        return 1

    # Verify external public HTTPS URL via reverse proxy if configured
    base_url = PUBLIC_URL.rstrip("/")
    if not base_url:
        print("[INFO] DEPLOY_PUBLIC_URL not set; skipping external HTTPS check.", flush=True)
        return 0
    print(f"[INFO] Verifying public HTTPS endpoint {base_url} ...", flush=True)
    q_pub = shlex.quote(base_url)
    pub_cmd = (
        f"PUB={q_pub}; "
        "echo PUB_COCKPIT=$(curl -s --max-time 15 -o /dev/null -w '%{http_code}' \"$PUB/cockpit\"); "
        "echo PUB_SEC_TXT=$(curl -s --max-time 15 -o /dev/null -w '%{http_code}' \"$PUB/.well-known/security.txt\"); "
        "echo PUB_HEALTH=$(curl -s --max-time 15 \"$PUB/api/v1/health\"); "
        "echo PUB_SESSION=$(curl -s --max-time 15 \"$PUB/api/v1/auth/session\"); "
        "echo PUB_UNUSUAL=$(curl -s --max-time 15 -o /dev/null -w '%{http_code}' \"$PUB/api/v1/unusual\"); "
        "echo PUB_BENCH=$(curl -s --max-time 15 \"$PUB/api/v1/benchmarks/pulse\" | head -c 160); "
        "echo PUB_TAXLOTS=$(curl -s --max-time 15 \"$PUB/api/v1/ledger/tax-lots?method=hifo\" | head -c 160); "
        "echo PUB_RESEARCH=$(curl -s --max-time 15 \"$PUB/api/v1/research/NVDA/overview\" | head -c 160); "
        "echo PUB_RADAR=$(curl -s --max-time 15 \"$PUB/api/v1/radar/feed\" | head -c 160); "
        "echo PUB_DOWNLOAD=$(curl -s --max-time 15 -o /dev/null -w '%{http_code}' \"$PUB/static/download/latest.json\"); "
        "echo '--- PUB_SSE_RAW ---'; "
        "curl -sNi --max-time 4 \"$PUB/api/v1/stream\" 2>/dev/null | head -n 25 || true"
    )
    last_rc = 0
    pub_failures: list[str] = []
    for attempt in range(1, 4):
        pub = ssh(
            pub_cmd,
            proxy=proxy,
            check=False,
            timeout=90,
        )
        out_text = pub.stdout.strip()
        last_rc = pub.returncode
        kv = {}
        for line in out_text.splitlines():
            if line.startswith("---"):
                break
            if "=" in line:
                k, v = line.split("=", 1)
                kv[k.strip()] = v.strip()
        pub_failures = []
        if pub.returncode != 0:
            pub_failures.append(f"ssh_rc={pub.returncode}")
        if kv.get("PUB_COCKPIT") != "200":
            pub_failures.append(f"PUB_COCKPIT={kv.get('PUB_COCKPIT')!r} (expected '200')")
        if kv.get("PUB_SEC_TXT") != "200":
            pub_failures.append(f"PUB_SEC_TXT={kv.get('PUB_SEC_TXT')!r} (expected '200')")
        if '"ok":true' not in kv.get("PUB_HEALTH", ""):
            pub_failures.append(f"PUB_HEALTH missing '\"ok\":true': {kv.get('PUB_HEALTH')!r}")
        if '"ok":true' not in kv.get("PUB_SESSION", ""):
            pub_failures.append(f"PUB_SESSION missing '\"ok\":true': {kv.get('PUB_SESSION')!r}")
        if kv.get("PUB_UNUSUAL") != "404":
            pub_failures.append(f"PUB_UNUSUAL={kv.get('PUB_UNUSUAL')!r} (expected '404')")
        if '"ok":' not in kv.get("PUB_BENCH", ""):
            pub_failures.append(f"PUB_BENCH invalid API JSON: {kv.get('PUB_BENCH')!r}")
        if kv.get("PUB_DOWNLOAD") not in ("200", "404"):
            pub_failures.append(f"PUB_DOWNLOAD={kv.get('PUB_DOWNLOAD')!r} (expected '200' or '404')")
        if not pub_failures:
            print(out_text)
            print("[ OK ] Public HTTPS verification passed (cockpit=200, security.txt=200, health=ok, session=ok, unusual=404)", flush=True)
            return 0
        if attempt < 3:
            print(f"[WARN] Public HTTPS check attempt {attempt}/3 failed ({'; '.join(pub_failures)}); retrying in 3s...", flush=True)
            time.sleep(3)
        else:
            print(out_text)

    print("[FAIL] Public HTTPS verification failed after 3 attempts: " + "; ".join(pub_failures) + " — rolling back binary (preserving live DB)...", file=sys.stderr)
    try:
        _rollback_with_backup(proxy=proxy, tag=tag, restore_db=False)
    except Exception as rb_exc:
        print(f"[WARN] Automatic rollback error: {rb_exc}", file=sys.stderr)
    return last_rc or 1


def _rollback_with_backup(*, proxy: str, tag: str, restore_db: bool = True) -> None:
    q_dir = shlex.quote(REMOTE_DIR)
    q_tag = shlex.quote(tag)
    db_restore_cmd = (
        "if [ -f \"$DIR/backups/folio-db-pre-$TAG.db\" ]; then "
        "  (umask 077 && cp -f \"$DIR/backups/folio-db-pre-$TAG.db\" \"$DIR/data/folio.db\" && "
        "  rm -f \"$DIR/data/folio.db-wal\" \"$DIR/data/folio.db-shm\" && "
        "  chmod 600 \"$DIR/data/folio.db\"); "
        "fi; "
        if restore_db
        else ""
    )
    r = ssh(
        f"DIR={q_dir}; TAG={q_tag}; "
        "CUR=$(readlink -f \"$DIR/current\" 2>/dev/null || true); "
        "PREV=$(ls -1d \"$DIR\"/releases/* 2>/dev/null | sort -r | grep -vxF \"$CUR\" | head -n 1 || true); "
        "if [ -z \"$PREV\" ]; then "
        "  echo '[WARN] No previous release found; falling back to legacy stockpanel' >&2; "
        "  sudo systemctl stop folio-v3 2>/dev/null || true; "
        "  sudo systemctl disable folio-v3 2>/dev/null || true; "
        "  sudo systemctl enable stockpanel 2>/dev/null || true; "
        "  sudo systemctl start stockpanel 2>/dev/null || true; "
        "  exit 0; "
        "fi; "
        "sudo systemctl stop folio-v3 || true; "
        "ln -sfn \"$PREV\" \"$DIR/current\"; "
        "mkdir -p \"$DIR/failed-releases\"; "
        "if [ -d \"$DIR/releases/$TAG\" ] && [ \"$DIR/releases/$TAG\" != \"$PREV\" ]; then "
        "  mv \"$DIR/releases/$TAG\" \"$DIR/failed-releases/$TAG\" 2>/dev/null || rm -rf \"$DIR/releases/$TAG\" || true; "
        "fi; "
        "basename \"$PREV\" > \"$DIR/VERSION\"; "
        + db_restore_cmd
        + "sudo systemctl start folio-v3; "
        "for j in $(seq 1 15); do "
        "  c=$(curl -s --connect-timeout 2 --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/v1/health 2>/dev/null || echo 000); "
        "  [ \"$c\" = \"200\" ] && break; sleep 1; "
        "done; "
        "echo ROLLBACK_ACTIVE=$(systemctl is-active folio-v3); "
        "echo ROLLBACK_VERSION=$(cat \"$DIR/VERSION\"); "
        "echo ROLLBACK_HEALTH=$(curl -s --connect-timeout 2 --max-time 5 http://127.0.0.1:8787/api/v1/health)",
        proxy=proxy,
    )
    print(r.stdout.strip(), flush=True)


def cmd_rollback_prev(args) -> int:
    proxy = pick_channel(args.proxy)
    q_dir = shlex.quote(REMOTE_DIR)
    r = ssh(
        f"DIR={q_dir}; "
        "CUR=$(readlink -f \"$DIR/current\" 2>/dev/null || true); "
        "PREV=$(ls -1d \"$DIR\"/releases/* 2>/dev/null | sort -r | grep -vxF \"$CUR\" | head -n 1 || true); "
        "if [ -z \"$PREV\" ]; then echo '[FAIL] No previous release found' >&2; exit 1; fi; "
        "echo \"Rolling back $CUR -> $PREV\"; "
        "ln -sfn \"$PREV\" \"$DIR/current\"; "
        "basename \"$PREV\" > \"$DIR/VERSION\"; "
        "sudo systemctl restart folio-v3; "
        "for j in $(seq 1 15); do "
        "  c=$(curl -s --connect-timeout 2 --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/v1/health 2>/dev/null || echo 000); "
        "  [ \"$c\" = \"200\" ] && break; sleep 1; "
        "done; "
        "echo ACTIVE=$(systemctl is-active folio-v3); "
        "echo VERSION=$(cat \"$DIR/VERSION\"); "
        "echo HEALTH=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/health)",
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
    q_dir = shlex.quote(REMOTE_DIR)
    r = ssh(
        f"DIR={q_dir}; "
        "echo FOLIO_V3=$(systemctl is-active folio-v3 2>/dev/null || true); "
        "echo LEGACY=$(systemctl is-active stockpanel 2>/dev/null || true); "
        "echo VERSION=$(cat \"$DIR/VERSION\" 2>/dev/null || echo none); "
        "echo HEALTH=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/health); "
        "echo SESSION=$(curl -s --connect-timeout 3 --max-time 10 http://127.0.0.1:8787/api/v1/auth/session); "
        "journalctl -u folio-v3 -n 15 --no-pager 2>/dev/null || true",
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
    ap.add_argument("--skip-build", action="store_true", help="Only effective with --skip-tests; reuse existing web/dist")
    args = ap.parse_args()
    if not HOST:
        raise SystemExit(
            "[FAIL] DEPLOY_HOST is not set. Create a local .env.deploy file (ignored by Git) "
            "or export DEPLOY_HOST / DEPLOY_PORT / DEPLOY_USER / DEPLOY_KEY."
        )
    return {
        "inspect": cmd_inspect,
        "deploy": cmd_deploy,
        "rollback-prev": cmd_rollback_prev,
        "rollback-legacy": cmd_rollback_legacy,
        "status": cmd_status,
    }[args.command](args)


if __name__ == "__main__":
    raise SystemExit(main())

"""Folio app icon generator (Scheme E · "Pulse Terminal").

Concept: dark obsidian terminal tile with subtle horizontal grid lines,
glowing emerald equity pulse polyline with area wash, and luminous live endpoint node.

Usage (from repo root):
    python scripts/gen_icons.py                         # write web/public assets
    python scripts/gen_icons.py --preview DIR           # write preview sheet only
    python scripts/gen_icons.py --with-preview DIR      # write public assets + preview sheet
    python scripts/gen_icons.py --android-res DIR       # write Android mipmap + adaptive icon into res/

Rendering uses Playwright + local Chrome/Edge so PNGs match the SVG exactly.
"""

from __future__ import annotations

import argparse
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "web" / "public"

RX = 116
POINTS = [(92, 352), (160, 304), (214, 328), (286, 226), (338, 262), (420, 150)]
GRID_YS = (128, 224, 320, 416)

ANDROID_MIPMAPS = [
    ("mipmap-mdpi", 48),
    ("mipmap-hdpi", 72),
    ("mipmap-xhdpi", 96),
    ("mipmap-xxhdpi", 144),
    ("mipmap-xxxhdpi", 192),
]


def _pulse_geometry() -> tuple[str, str, int, int]:
    line = " ".join(f"{x},{y}" for x, y in POINTS)
    area = (
        f"M{POINTS[0][0]},{POINTS[0][1]} "
        + " ".join(f"L{x},{y}" for x, y in POINTS[1:])
        + f" L{POINTS[-1][0]},512 L{POINTS[0][0]},512 Z"
    )
    end_x, end_y = POINTS[-1]
    return line, area, end_x, end_y


def svg(full_bleed: bool = False, maskable_inset: bool = False, uid: str = "e") -> str:
    """Build Scheme E (Pulse Terminal) SVG markup."""
    line, area, end_x, end_y = _pulse_geometry()

    clip_def = (
        ""
        if full_bleed
        else f'\n    <clipPath id="{uid}-clip"><rect width="512" height="512" rx="{RX}"/></clipPath>'
    )
    clip_attr = "" if full_bleed else f' clip-path="url(#{uid}-clip)"'
    edge_el = (
        ""
        if full_bleed
        else f'\n  <rect x="3" y="3" width="506" height="506" rx="{RX - 3}" fill="none" stroke="#ffffff" stroke-opacity="0.10" stroke-width="6"/>'
    )

    grid = "\n".join(
        f'    <line x1="0" y1="{y}" x2="512" y2="{y}" stroke="#ffffff" stroke-opacity="0.05" stroke-width="3"/>'
        for y in GRID_YS
    )

    pulse_inner = f"""    <path d="{area}" fill="url(#{uid}-ar)"/>
    <polyline points="{line}" fill="none" stroke="#34d399" stroke-width="30" stroke-linecap="round" stroke-linejoin="round" filter="url(#{uid}-glow)" opacity="0.7"/>
    <polyline points="{line}" fill="none" stroke="url(#{uid}-ln)" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="{end_x}" cy="{end_y}" r="44" fill="#34d399" opacity="0.22"/>
    <circle cx="{end_x}" cy="{end_y}" r="24" fill="#ecfdf5"/>"""

    if maskable_inset:
        pulse_block = (
            f'    <g transform="translate(256 256) scale(0.82) translate(-256 -256)">\n'
            f"{pulse_inner}\n"
            f"    </g>"
        )
    else:
        pulse_block = pulse_inner

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="{uid}-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#11141c"/>
      <stop offset="1" stop-color="#040507"/>
    </linearGradient>
    <linearGradient id="{uid}-ar" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#34d399" stop-opacity="0.38"/>
      <stop offset="0.8" stop-color="#34d399" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="{uid}-ln" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#10b981"/>
      <stop offset="1" stop-color="#a7f3d0"/>
    </linearGradient>
    <filter id="{uid}-glow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="10"/>
    </filter>{clip_def}
    <radialGradient id="{uid}-hl" cx="0.22" cy="0.1" r="0.8">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <g{clip_attr}>
    <rect width="512" height="512" fill="url(#{uid}-bg)"/>
    <rect width="512" height="512" fill="url(#{uid}-hl)"/>
{grid}
{pulse_block}
  </g>{edge_el}
</svg>
"""


def svg_adaptive_bg(uid: str = "abg") -> str:
    """Android 8+ adaptive icon background layer (108dp full-bleed obsidian + grid)."""
    grid = "\n".join(
        f'  <line x1="0" y1="{y}" x2="512" y2="{y}" stroke="#ffffff" stroke-opacity="0.05" stroke-width="3"/>'
        for y in (112, 184, 256, 328, 400)
    )
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="{uid}-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#11141c"/>
      <stop offset="1" stop-color="#040507"/>
    </linearGradient>
    <radialGradient id="{uid}-hl" cx="0.30" cy="0.22" r="0.68">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.20"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" fill="url(#{uid}-bg)"/>
  <rect width="512" height="512" fill="url(#{uid}-hl)"/>
{grid}
</svg>
"""


def svg_adaptive_fg(uid: str = "afg") -> str:
    """Android 8+ adaptive icon foreground layer (transparent canvas, 62% scale in 66dp safe zone)."""
    line, area, end_x, end_y = _pulse_geometry()
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="{uid}-ar" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#34d399" stop-opacity="0.38"/>
      <stop offset="0.8" stop-color="#34d399" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="{uid}-ln" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#10b981"/>
      <stop offset="1" stop-color="#a7f3d0"/>
    </linearGradient>
    <filter id="{uid}-glow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="10"/>
    </filter>
  </defs>
  <g transform="translate(256 256) scale(0.62) translate(-256 -256)">
    <path d="{area}" fill="url(#{uid}-ar)"/>
    <polyline points="{line}" fill="none" stroke="#34d399" stroke-width="30" stroke-linecap="round" stroke-linejoin="round" filter="url(#{uid}-glow)" opacity="0.7"/>
    <polyline points="{line}" fill="none" stroke="url(#{uid}-ln)" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="{end_x}" cy="{end_y}" r="44" fill="#34d399" opacity="0.22"/>
    <circle cx="{end_x}" cy="{end_y}" r="24" fill="#ecfdf5"/>
  </g>
</svg>
"""


def render(
    jobs: list[tuple[str, int, pathlib.Path]],
    extra_html: tuple[str, pathlib.Path] | None = None,
) -> None:
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = None
        for channel in ("chrome", "msedge"):
            try:
                browser = p.chromium.launch(channel=channel)
                break
            except Exception:  # noqa: BLE001
                continue
        if browser is None:
            browser = p.chromium.launch()
        page = browser.new_page(device_scale_factor=1)
        for markup, size, out in jobs:
            out.parent.mkdir(parents=True, exist_ok=True)
            page.set_viewport_size({"width": size, "height": size})
            body = markup.replace("<svg ", f'<svg width="{size}" height="{size}" ', 1)
            page.set_content(
                f"<html><body style='margin:0;background:transparent'>{body}</body></html>"
            )
            page.locator("svg").screenshot(path=str(out), omit_background=True)
            print("wrote", out.relative_to(ROOT) if out.is_relative_to(ROOT) else out)
        if extra_html:
            html, out = extra_html
            page.set_viewport_size({"width": 1240, "height": 760})
            page.set_content(html)
            page.screenshot(path=str(out), full_page=True)
            print("wrote", out)
        browser.close()


def preview_sheet() -> str:
    rounded = svg(full_bleed=False, maskable_inset=False, uid="p")
    apple = svg(full_bleed=True, maskable_inset=False, uid="a")
    maskable = svg(full_bleed=True, maskable_inset=True, uid="m")
    ad_bg = svg_adaptive_bg("pbg").replace("<svg ", '<svg width="240" height="240" ', 1)
    ad_fg = svg_adaptive_fg("pfg").replace("<svg ", '<svg width="240" height="240" ', 1)

    tiles = []
    for size in (256, 180, 96, 48, 32, 16):
        sized = rounded.replace("<svg ", f'<svg width="{size}" height="{size}" ', 1)
        tiles.append(f"<div class='t'>{sized}<span>{size}px</span></div>")

    mask_circle = maskable.replace("<svg ", '<svg width="160" height="160" ', 1)
    ios_tile = apple.replace("<svg ", '<svg width="160" height="160" ', 1)
    adaptive_box = f"<div class='ad-inner'>{ad_bg}<div class='ad-fg'>{ad_fg}</div></div>"
    return f"""<html><head><meta charset="utf-8"><style>
body{{margin:0;padding:32px;font:13px system-ui;display:flex;flex-direction:column;gap:28px;background:#e5e7eb}}
.row{{display:flex;align-items:flex-end;gap:28px;padding:24px;border-radius:20px;flex-wrap:wrap}}
.light{{background:#f4f5f7;color:#555}} .dark{{background:#07080b;color:#aaa}}
.t{{display:flex;flex-direction:column;align-items:center;gap:8px}}
.circle{{width:160px;height:160px;border-radius:50%;overflow:hidden;position:relative}}
.squircle{{width:160px;height:160px;border-radius:36px;overflow:hidden;position:relative}}
.ad-inner{{width:240px;height:240px;position:absolute;top:-40px;left:-40px}}
.ad-fg{{position:absolute;inset:0}}
</style></head><body>
<div class='row light'>{''.join(tiles)}</div>
<div class='row dark'>{''.join(tiles)}
<div class='t'><div class='circle'>{mask_circle}</div><span>PWA maskable · circle</span></div>
<div class='t'><div class='squircle'>{ios_tile}</div><span>apple-touch · iOS</span></div>
<div class='t'><div class='circle'>{adaptive_box}</div><span>Android adaptive · circle</span></div>
<div class='t'><div class='squircle'>{adaptive_box}</div><span>Android adaptive · squircle</span></div></div>
</body></html>"""


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--preview",
        type=pathlib.Path,
        help="write icon-preview.png into this dir and skip web/public assets",
    )
    ap.add_argument(
        "--with-preview",
        type=pathlib.Path,
        help="write web/public assets and a preview sheet",
    )
    ap.add_argument(
        "--android-res",
        type=pathlib.Path,
        help="write Android mipmap-*/ic_launcher.png + mipmap-anydpi-v26 adaptive icon into this res/ dir",
    )
    args = ap.parse_args()

    rounded = svg(full_bleed=False, maskable_inset=False, uid="e")
    apple_bleed = svg(full_bleed=True, maskable_inset=False, uid="e")
    maskable_bleed = svg(full_bleed=True, maskable_inset=True, uid="e")

    jobs: list[tuple[str, int, pathlib.Path]] = []
    write_web = not args.preview and not args.android_res
    if write_web:
        (PUBLIC / "icon.svg").write_text(rounded, encoding="utf-8", newline="\n")
        print("wrote web/public/icon.svg")
        jobs.extend(
            [
                (rounded, 192, PUBLIC / "icon-192.png"),
                (rounded, 512, PUBLIC / "icon-512.png"),
                (maskable_bleed, 192, PUBLIC / "icon-maskable-192.png"),
                (maskable_bleed, 512, PUBLIC / "icon-maskable-512.png"),
                (apple_bleed, 180, PUBLIC / "apple-touch-icon.png"),
                (rounded, 32, PUBLIC / "favicon-32.png"),
            ]
        )

    if args.android_res:
        res = args.android_res
        for folder, size in ANDROID_MIPMAPS:
            jobs.append((maskable_bleed, size, res / folder / "ic_launcher.png"))
        jobs.append((svg_adaptive_bg(), 432, res / "drawable-nodpi" / "ic_launcher_bg.png"))
        jobs.append((svg_adaptive_fg(), 432, res / "drawable-nodpi" / "ic_launcher_fg.png"))
        anydpi = res / "mipmap-anydpi-v26"
        anydpi.mkdir(parents=True, exist_ok=True)
        (anydpi / "ic_launcher.xml").write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
            '    <background android:drawable="@drawable/ic_launcher_bg" />\n'
            '    <foreground android:drawable="@drawable/ic_launcher_fg" />\n'
            "</adaptive-icon>\n",
            encoding="utf-8",
            newline="\n",
        )
        print("wrote", anydpi / "ic_launcher.xml")

    prev_dir = args.preview or args.with_preview
    extra = None
    if prev_dir:
        prev_dir.mkdir(parents=True, exist_ok=True)
        extra = (preview_sheet(), prev_dir / "icon-preview.png")
    render(jobs, extra)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""设计验收截图 —— 用本机 Chrome headless 出五档真机等价的渲染图。

为什么要这个脚本：
    「375 上会不会挤」不能靠读 CSS 推断。必须渲染出来看。
    这个脚本把三页 × 五档固定成一次可复跑的动作，输出到 .design/shots/，
    文件名含宽度与页面，评审报告里可以直接引用路径。

用法：
    # 1) 先把 web/ 用静态服务挂出来（避免 file:// 下 /assets 绝对路径 404）
    python3 -m http.server 8099 --bind 127.0.0.1 --directory web
    # 2) 再跑本脚本
    python3 .design/shoot.py http://127.0.0.1:8099

边界（写在前面，防止有人以为截图能替代全部验收）：
    · 只截「静态壳 + 空/错误态」时，数据态需要真服务在跑才有内容
    · 不测键盘走查、不测 focus 环可见性（需交互，Chrome headless 单次截图做不到）
    · 不测 tabular-nums 是否真等宽（需并排渲染比对，见 .design/numcheck.py）
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8099"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / ".design" / "shots"
CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")

# 宽度 → 高度（够长以截到整页；宽度才是被测变量）
WIDTHS = [(375, 3400), (430, 3400), (768, 3200), (1024, 3000), (1440, 2800)]
PAGES = [("fill", "/fill.html"), ("trends", "/trends.html"), ("admin", "/admin.html")]


def shoot(name, url, w, h):
    tmp = Path(tempfile.gettempdir()) / f"shot-{name}.png"
    if tmp.exists():
        tmp.unlink()
    cmd = [
        str(CHROME), "--headless=new", "--no-sandbox", "--disable-gpu",
        "--hide-scrollbars", "--force-device-scale-factor=2",
        f"--window-size={w},{h}", f"--screenshot={tmp}", url,
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
    if not tmp.exists():
        return None, (r.stderr or r.stdout).strip().splitlines()[-1:] or ["unknown"]
    dst = OUT / f"{name}-{w}.png"
    shutil.copyfile(tmp, dst)
    return dst, None


def main():
    if not CHROME.exists():
        print(f"[N/A] 找不到 Chrome：{CHROME}")
        return 3
    OUT.mkdir(parents=True, exist_ok=True)
    ok, bad = 0, []
    for page, path in PAGES:
        for w, h in WIDTHS:
            dst, err = shoot(page, f"{BASE}{path}", w, h)
            if dst:
                ok += 1
                print(f"  ok   {dst.relative_to(ROOT)}  {dst.stat().st_size // 1024}KB")
            else:
                bad.append(f"{page}-{w}: {err}")
                print(f"  FAIL {page}-{w}  {err}")
    print(f"\n{ok} 张 / {len(bad)} 失败  →  {OUT.relative_to(ROOT)}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

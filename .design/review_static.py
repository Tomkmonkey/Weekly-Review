#!/usr/bin/env python3
"""设计侧静态预检 —— 对 web/ 实现按 .design/DESIGN.md 逐条核对。

存在的理由：设计评审最容易犯的错是「凭印象说哪里不对」。
这个脚本把能静态判定的项固定成检查，输出 file:line，让评审报告里每一条都能被核对。

用法：python3 .design/review_static.py [项目根]
退出码：0 全过 / 1 有 FAIL / 3 不适用（没有 web/）
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
WEB = ROOT / "web"
DESIGN = ROOT / ".design"

fails, warns, passes = [], [], []


def add(kind, cid, msg, where=""):
    (fails if kind == "F" else warns if kind == "W" else passes).append((cid, msg, where))


def read(p):
    try:
        return p.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""


def scan(pattern, files, flags=0):
    """返回 [(relpath, lineno, line)]"""
    out = []
    rx = re.compile(pattern, flags)
    for f in files:
        for i, line in enumerate(read(f).splitlines(), 1):
            if rx.search(line):
                out.append((str(f.relative_to(ROOT)), i, line.strip()[:120]))
    return out


if not WEB.is_dir():
    print("[N/A] 没有 web/ 目录")
    sys.exit(3)

css = sorted(WEB.rglob("*.css"))
js = sorted(WEB.rglob("*.js"))
html = sorted(WEB.rglob("*.html"))
code = css + js + html

# ── D01 禁用别名 cross（门禁同款）────────────────────────────────
hits = scan(r"\bcross\b", js + css)
add("F" if hits else "P", "D01", "图标禁用别名 cross" + ("（出现即构建失败）" if hits else "：无"), 
    "; ".join(f"{p}:{n}" for p, n, _ in hits[:4]))

# ── D02 图标 key 必须在 allowlist 内 ─────────────────────────────
tokens = {}
tp = DESIGN / "design-tokens.json"
if tp.exists():
    try:
        tokens = json.loads(tp.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        add("F", "D02", "design-tokens.json 不是合法 JSON")
allow = set(tokens.get("icon", {}).get("keys", []))
if allow:
    ip = WEB / "assets" / "icons.js"
    if ip.exists():
        body = read(ip)
        # 抓 ICONS = { key: ... } 里的 key
        keys = set(re.findall(r"^\s{0,4}(\w+)\s*:\s*`", body, re.M))
        extra = keys - allow
        add("F" if extra else "P", "D02",
            f"icons.js 导出的 key 超出 allowlist：{sorted(extra)}" if extra
            else f"icons.js 导出的 key 全在 allowlist 内（{len(keys)} 个）",
            "allowlist=" + str(sorted(allow)))
        if re.search(r"\|\|\s*ICONS\.", body):
            add("W", "D02b", "未知图标名静默降级成某个图标（拼错会变成圆点，没人发现）",
                "icons.js")

# ── D03 图标尺寸只 16 / 20 ───────────────────────────────────────
hits = scan(r"(?:width|height)\s*:\s*(?:13|24)px", css)
add("F" if hits else "P", "D03", "图标尺寸出现 13px 或 24px" if hits else "图标尺寸无 13/24",
    "; ".join(f"{p}:{n}" for p, n, _ in hits[:4]))

# ── D04 内联 style 属性（CSP）────────────────────────────────────
hits = scan(r'\sstyle\s*=\s*"', html + js)
add("F" if hits else "P", "D04", "出现内联 style 属性（CSP style-src 'self' 会拦）" if hits
    else "无内联 style 属性", "; ".join(f"{p}:{n}" for p, n, _ in hits[:4]))

# ── D05 emoji ────────────────────────────────────────────────────
emoji = re.compile("[\U0001F300-\U0001F9FF\u2600-\u26FF\u2700-\u27BF]")
hits = [(str(f.relative_to(ROOT)), len(emoji.findall(read(f)))) for f in code
        if emoji.search(read(f))]
add("F" if hits else "P", "D05", f"出现 emoji：{hits}" if hits else "无 emoji", "")

# ── D06 tabular-nums 必须在 body 上 ──────────────────────────────
body_css = read(WEB / "assets" / "base.css")
if body_css:
    m = re.search(r"body\s*\{([^}]*)\}", body_css)
    on_body = bool(m and "tabular-nums" in m.group(1))
    anywhere = "tabular-nums" in body_css
    if on_body:
        add("P", "D06", "tabular-nums 在 body 上")
    elif anywhere:
        add("W", "D06", "tabular-nums 只在局部选择器上，契约要求 body —— 没有该类的数字会摇晃", "base.css")
    else:
        add("F", "D06", "完全没有 tabular-nums —— 数字列会左右摇晃", "base.css")

# ── D07 焦点环：不许 box-shadow，必须有 outline ──────────────────
if body_css:
    if re.search(r"focus[^{]*\{[^}]*box-shadow", body_css):
        add("F", "D07", "焦点环用了 box-shadow（overflow:hidden 会被裁掉）", "base.css")
    elif not re.search(r"focus-visible\s*\{[^}]*outline", body_css):
        add("F", "D07", "找不到 :focus-visible outline 规则", "base.css")
    else:
        add("P", "D07", "焦点环用 outline", "base.css")

# ── D08 z-index 不许就地写数字 ──────────────────────────────────
hits = scan(r"z-index\s*:\s*\d{2,}", css)
add("W" if hits else "P", "D08",
    f"z-index 就地写数字（应用 --z-* 七档）" if hits else "z-index 无裸值",
    "; ".join(f"{p}:{n}" for p, n, _ in hits[:4]))

# ── D09 裸字号（只许八档令牌）──────────────────────────────────
hits = scan(r"font-size\s*:\s*\d+px", css)
add("W" if hits else "P", "D09",
    f"font-size 直接写 px（应用 --fs-*）" if hits else "font-size 全走令牌",
    "; ".join(f"{p}:{n}" for p, n, _ in hits[:4]))

# ── D10 圆角上限 8px ────────────────────────────────────────────
hits = [h for h in scan(r"border-radius\s*:\s*(\d+)px", css) if int(re.search(r"(\d+)px", h[2]).group(1)) > 8]
add("F" if hits else "P", "D10", "圆角超过 8px" if hits else "圆角无超 8px",
    "; ".join(f"{p}:{n}" for p, n, _ in hits[:4]))

# ── D11 间距刻度（padding/margin/gap 只许九档）──────────────────
SCALE = {0, 4, 8, 12, 16, 24, 32, 48, 72, 112}
bad = []
# 只取「属性: 值」这一对，值到 ; 或 } 为止；@media 行（breakpoint 数字）整行跳过
decl_rx = re.compile(r"(?:^|[;{\s])(padding|margin|gap)(?:-[a-z-]+)?\s*:\s*([^;}]+)")
for f in css:
    for lineno, line in enumerate(read(f).splitlines(), 1):
        if "@media" in line:
            continue
        for prop, value in decl_rx.findall(line):
            if "var(--" in value:
                continue
            for v in re.findall(r"(\d+)px", value):
                iv = int(v)
                if iv <= 2:          # 1px/2px 是线宽与发丝边框，不是间距
                    continue
                if iv not in SCALE:
                    bad.append(f"{f.relative_to(ROOT)}:{lineno}({prop}:{v}px)")
                    break
add("W" if bad else "P", "D11",
    f"间距出现刻度外的值：{bad[:5]}" if bad else "间距全在九档内", "")

# ── D12 写死满分 12（应取 scale_max）────────────────────────────
hits = scan(r"MAX_SCORE\s*=\s*12|满分\s*12", js)
add("F" if hits else "P", "D12",
    "写死满分 12（应取 data.scale_max，否则停用题后点会顶出轴外、读屏念错）" if hits
    else "未见写死满分 12",
    "; ".join(f"{p}:{n}" for p, n, _ in hits[:4]))

# ── D13 折线必须按连续周分段（缺周不补 0、不插值、不虚线）──────
ch = read(WEB / "assets" / "charts.js")
if ch:
    seg = ("run" in ch and "flush" in ch) or "segments" in ch
    dash = re.search(r"stroke-dasharray", ch)
    add("P" if seg and not dash else "F", "D13",
        "折线按连续周分段，且无虚线" if seg and not dash
        else ("折线用了虚线" if dash else "未见连续周分段逻辑"), "charts.js")

# ── D14 tokens 一致性（.design/tokens.css vs web/assets/base.css）──
mine_p, theirs_p = DESIGN / "tokens.css", WEB / "assets" / "base.css"
if mine_p.exists() and theirs_p.exists():
    def vars_of(text):
        i = text.find(":root")
        if i < 0:
            return {}
        return dict(re.findall(r"(--[a-z0-9-]+)\s*:\s*([^;]+);", text[i:text.index("}", i)]))
    a, b = vars_of(read(mine_p)), vars_of(read(theirs_p))
    missing = sorted(k for k in a if k not in b)
    extra = sorted(k for k in b if k not in a)
    diff = sorted(k for k in a if k in b and a[k].strip() != b[k].strip())
    msg = []
    if missing:
        msg.append(f"缺 {missing}")
    if extra:
        msg.append(f"多 {extra}")
    if diff:
        msg.append(f"同名不同值 {diff}")
    add("W" if msg else "P", "D14",
        f"tokens 与 base.css 不一致：{'；'.join(msg)}" if msg else "tokens 与 base.css 一致", "")
    if not (WEB / "assets" / "tokens.css").exists():
        add("W", "D15", "缺 web/assets/tokens.css（应为 .design/tokens.css 逐字节副本）", "")

# ── 输出 ────────────────────────────────────────────────────────
print(f"设计侧静态预检  {ROOT.name}\n")
for cid, msg, where in passes:
    print(f"  ok    {cid}  {msg}")
print()
for cid, msg, where in warns:
    print(f"  WARN  {cid}  {msg}" + (f"\n            {where}" if where else ""))
print()
for cid, msg, where in fails:
    print(f"  FAIL  {cid}  {msg}" + (f"\n            {where}" if where else ""))
print()
print(f"结论：{len(fails)} FAIL / {len(warns)} WARN / {len(passes)} PASS")
sys.exit(1 if fails else 0)

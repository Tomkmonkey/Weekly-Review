#!/usr/bin/env python3
"""量 PNG 的左右内边距与内容列宽 —— 只用标准库，不需要 PIL。

为什么要它：
    「左右边距是否相等」「容器宽是否按断点走」这类结论，靠看图说是猜。
    这个脚本把截图的像素量出来：找到每一行最左/最右的非白像素，
    取众数作为容器的左内边距，再换算回 CSS px（截图是 2x）。

用法：
    python3 .design/measure_png.py .design/shots/trends-1440.png            # 单张
    python3 .design/measure_png.py --all .design/shots                      # 全部
    python3 .design/measure_png.py --expect .design/shots                   # 按断点预期值核对

预期值（DESIGN.md §3）：
    <480 → padding-inline 16 ｜ 480–767 → 24 ｜ 768–1439 → 32 ｜ ≥1440 → 48，且容器 1200 居中
    所以「内容左沿」= 容器左边距 + padding：
      375 → 16        430 → 16        768 → 32        1024 → 32
      1440 → (1440-1200)/2 + 48 = 168
    * 截图 device-scale-factor=2，像素值要除 2
"""
import struct
import sys
import zlib
from collections import Counter
from pathlib import Path

SCALE = 2

# width → 预期内容左沿（CSS px）
EXPECT = {375: 16, 430: 16, 768: 32, 1024: 32, 1440: 168}


def load_png(path):
    data = Path(path).read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a png"
    pos, w, h, bitd, ctype, idat = 8, 0, 0, 8, 6, b""
    while pos < len(data):
        ln, typ = struct.unpack(">I4s", data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + ln]
        if typ == b"IHDR":
            w, h, bitd, ctype = struct.unpack(">IIBB", chunk[:10])
        elif typ == b"IDAT":
            idat += chunk
        elif typ == b"IEND":
            break
        pos += 12 + ln
    raw = zlib.decompress(idat)
    ch = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    stride = w * ch
    out = bytearray(w * h * ch)
    prev = bytearray(stride)
    i = 0
    for y in range(h):
        f = raw[i]
        i += 1
        line = bytearray(raw[i:i + stride])
        i += stride
        if f == 1:
            for x in range(ch, stride):
                line[x] = (line[x] + line[x - ch]) & 0xFF
        elif f == 2:
            for x in range(stride):
                line[x] = (line[x] + prev[x]) & 0xFF
        elif f == 3:
            for x in range(stride):
                left = line[x - ch] if x >= ch else 0
                line[x] = (line[x] + ((left + prev[x]) >> 1)) & 0xFF
        elif f == 4:
            for x in range(stride):
                a = line[x - ch] if x >= ch else 0
                b = prev[x]
                c = prev[x - ch] if x >= ch else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[x] = (line[x] + pr) & 0xFF
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return w, h, ch, out


def row_insets(w, h, ch, buf, y):
    """返回该行最左/最右非白像素的 x（无内容则 None）"""
    left = right = None
    base = y * w * ch
    for x in range(w):
        o = base + x * ch
        r, g, b = buf[o], buf[o + 1], buf[o + 2]
        a = buf[o + 3] if ch == 4 else 255
        if a > 8 and (r < 250 or g < 250 or b < 250):
            if left is None:
                left = x
            right = x
    return left, right


def analyse(path):
    w, h, ch, buf = load_png(path)
    lefts = []
    for y in range(0, h, 3):          # 每 3 行采样，够密又快
        l, r = row_insets(w, h, ch, buf, y)
        if l is not None and (r - l) < w * 0.995:   # 排除通栏线（几乎占满整宽）
            lefts.append(l)
    if not lefts:
        return w, h, None, None, None
    left_mode = Counter(lefts).most_common(1)[0][0]
    right_of_content = max(right for right in
                           (row_insets(w, h, ch, buf, y)[1] for y in range(0, h, 3)
                            if row_insets(w, h, ch, buf, y)[1]) if right)
    return w, h, left_mode, right_of_content, len(lefts)


def main(argv):
    args = [a for a in argv[1:] if not a.startswith("--")]
    if "--all" in argv or "--expect" in argv:
        files = sorted(Path(args[0] if args else ".design/shots").glob("*.png"))
    else:
        files = [Path(args[0])]
    rows = []
    for f in files:
        w, h, lm, rm, n = analyse(f)
        if lm is None:
            print(f"{f.name}: 全白或无法测量")
            continue
        css_l = lm / SCALE
        css_content_w = (rm - lm + 1) / SCALE if rm else None
        rows.append((f.name, w, css_l, css_content_w))
        print(f"{f.name:22s} 图宽 {w:5d}  左内边距 ≈ {css_l:6.1f}px  内容宽 ≈ {css_content_w:7.1f}px")

    if "--expect" in argv:
        print("\n按断点预期核对（DESIGN.md §3）：")
        bad = 0
        for name, w, css_l, cw in rows:
            width = int(name.rsplit("-", 1)[1].split(".")[0])
            exp = EXPECT.get(width)
            if exp is None:
                continue
            ok = abs(css_l - exp) <= 2
            if not ok:
                bad += 1
            print(f"  {'ok  ' if ok else 'FAIL'} {name:22s} 实测 {css_l:6.1f}  预期 {exp:5.1f}")
        print(f"\n{len(rows)} 张，{bad} 张偏离预期")
        return 1 if bad else 0
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

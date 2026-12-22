"""프리텐다드를 상용 한글 2,350자 + 앱·기사에 나온 글자만 남겨 fonts/pretendard.woff2 로 만든다(굵기 400~700).
원본: ../지도사2차/build/fontsrc/PretendardVariable.woff2. 사용: python tools/fonts_sub.py (fontTools·brotli 필요)"""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT.parent / "지도사2차" / "build" / "fontsrc" / "PretendardVariable.woff2"
OUT = ROOT / "fonts" / "pretendard.woff2"

text = "".join((ROOT / f).read_text(encoding="utf-8") for f in ("index.html", "app.js", "data/insights.json"))
chars = {ord(c) for c in text if ord(c) >= 0x20} | set(range(0x20, 0x7F))
for hi in range(0xB0, 0xC9):
    for lo in range(0xA1, 0xFF):
        chars.add(ord(bytes([hi, lo]).decode("euc-kr")))
font = instancer.instantiateVariableFont(TTFont(SRC), {"wght": (400, 700)})
opt = subset.Options(); opt.flavor = "woff2"; opt.layout_features = ["kern", "tnum", "ccmp", "calt"]; opt.name_IDs = ["*"]
sub = subset.Subsetter(opt); sub.populate(unicodes=sorted(chars & set(font.getBestCmap()))); sub.subset(font)
font.flavor = "woff2"; OUT.parent.mkdir(exist_ok=True); font.save(OUT)
print(f"{OUT.name} {OUT.stat().st_size // 1024} KB")

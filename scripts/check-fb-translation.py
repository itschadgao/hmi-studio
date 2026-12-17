"""核对第三方功能块的译稿。规范见 docs/design/第三方功能块翻译规范.md。

  python scripts/check-fb-translation.py 原件目录 译稿目录    译稿只改了注释，且中文注释齐全
  python scripts/check-fb-translation.py --pair 译稿目录      同名块的博途与 CODESYS 接口一致

只读文件，不访问功能块库。有错误时返回 1，提醒不影响返回值。
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "hmi"))
sys.dont_write_bytecode = True

from backend.fblib.parse import detect_platform, mask, parse_text  # noqa: E402
from backend.fblib.plcopen import parse_plcopen  # noqa: E402

SUFFIXES = {".scl", ".udt", ".db", ".st", ".exp", ".txt", ".xml"}
# Strings and quoted names are matched first so that "//" inside them is not taken for a comment.
TOKEN = re.compile(r"""'(?:\$.|[^'$\n])*'|"[^"\n]*"|//[^\n]*|\(\*.*?\*\)|/\*.*?\*/""", re.S)
CHINESE = re.compile(r"[一-鿿]")
# The library keeps these in the source but its CODESYS export leaves them out.
LOSSY = {
    r"\b(?:RETAIN|PERSISTENT)\b": "断电保持（RETAIN / PERSISTENT）", r"\bAT\s+%": "AT 地址",
    r"\b(?:EXTENDS|IMPLEMENTS)\b": "继承或接口", r"\bREFERENCE\s+TO\b": "REFERENCE TO",
    r"\{\s*attribute\b": "attribute 属性",
}
OOP = re.compile(r"(?im)^[ \t]*(METHOD|PROPERTY|ACTION|TRANSITION)\b")
SAME_TYPE = {"TON_TIME": "TON", "TOF_TIME": "TOF", "TP_TIME": "TP", "TONR_TIME": "TONR", "DATE_AND_TIME": "DT"}


def read(path):
    raw = path.read_bytes()
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise SystemExit(f"无法识别编码：{path}")


def load(folder, errors):
    blocks = {}
    files = sorted(p for p in folder.rglob("*") if p.suffix.lower() in SUFFIXES)
    if not files:
        raise SystemExit(f"没有找到源文件：{folder}")
    for path in files:
        text = read(path)
        if path.suffix.lower() == ".xml":
            found, failures = parse_plcopen(text)
        else:
            found, failures = parse_text(text, detect_platform(path.name, text))
            if dropped := sorted({m.upper() for m in OOP.findall(mask(text))}):
                errors.append(f"{path.name}：含 {'、'.join(dropped)}，导入后会丢失")
        for failure in failures:
            errors.append(f"{path.name}：{failure.name} {failure.message}")
        for block in found:
            key = block.platform, block.name.lower()
            if key in blocks:
                errors.append(f"{path.name}：{block.name} 重复出现")
            blocks[key] = block
    return blocks


def code_only(source):
    text = TOKEN.sub(lambda m: m[0] if m[0][0] in "'\"" else " ", source)
    text = re.sub(r"(?im)^\s*TITLE\s*=.*$", "", text)
    return re.sub(r"\s+", " ", text).strip()


def comments(source):
    return [m[0] for m in TOKEN.finditer(source) if m[0][0] not in "'\""]


def check_translation(before, after, errors, notes):
    for key in sorted(before.keys() - after.keys()):
        errors.append(f"{before[key].name}（{key[0]}）没有译稿")
    for key, block in sorted(after.items()):
        name = f"{block.name}（{block.platform}）"
        original = before.get(key)
        if original is None:
            errors.append(f"{name} 在原件中找不到")
        elif code_only(original.source) != code_only(block.source):
            a, b = code_only(original.source), code_only(block.source)
            at = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
            errors.append(f"{name} 注释以外的内容有改动：原“{a[max(0, at - 20):at + 30]}”，译“{b[max(0, at - 20):at + 30]}”")
        if not CHINESE.search(block.title):
            # Types have no title line in common use; their text is the description set in the library.
            (notes if block.kind in ("UDT", "GVL") else errors).append(f"{name} 没有中文标题")
        for m in block.interface:
            if m.section in ("Input", "Output", "InOut", "Member", "Global") and not CHINESE.search(m.comment):
                errors.append(f"{name} {m.section} {m.name} 没有中文注释")
        left = [c for c in comments(block.source) if re.search(r"[A-Za-z]{3,}", c) and not CHINESE.search(c)]
        if left:
            notes.append(f"{name} 还有 {len(left)} 条纯外文注释，首条：{left[0][:60]!r}")
        check_export(name, block, errors)


def check_export(name, block, errors):
    if block.platform != "codesys":
        return
    code = mask(block.source)
    for pattern, label in LOSSY.items():
        if re.search(pattern, code, re.I):
            errors.append(f"{name} 含 {label}，从库中导出 CODESYS 时会丢失，先搁置")
    if block.kind == "UDT" and not block.interface:
        errors.append(f"{name} 不是结构类型（枚举、联合或别名），导出 CODESYS 时会变成空结构，先搁置")


def shape(block):
    def plain(text):
        text = re.sub(r'["\s]', "", text).upper()
        text = re.sub(r"STRING\((\d+)\)", r"STRING[\1]", text)
        return SAME_TYPE.get(text, text)
    members = [(m.section, m.name.lower(), plain(m.type)) for m in block.interface
               if m.section in ("Input", "Output", "InOut", "Member", "Global")]
    return [("返回值", "", plain(block.return_type)), *members]


def check_pairs(blocks, errors, notes):
    names = {name for _, name in blocks}
    for name in sorted(names):
        tia, codesys = blocks.get(("tia", name)), blocks.get(("codesys", name))
        if not tia or not codesys:
            notes.append(f"{(tia or codesys).name} 只有{'博途' if tia else ' CODESYS '}源码")
            continue
        if tia.kind != codesys.kind:
            errors.append(f"{tia.name} 两个平台的类型不同：{tia.kind} / {codesys.kind}")
        a, b = shape(tia), shape(codesys)
        for x, y in zip(a, b):
            if x != y:
                errors.append(f"{tia.name} 接口不一致：博途 {x}，CODESYS {y}")
        if len(a) != len(b):
            errors.append(f"{tia.name} 参数个数不同：博途 {len(a) - 1}，CODESYS {len(b) - 1}")


def main():
    args = sys.argv[1:]
    if len(args) != 2:
        raise SystemExit(__doc__)
    errors, notes = [], []
    if args[0] == "--pair":
        blocks = load(Path(args[1]), errors)
        check_pairs(blocks, errors, notes)
    else:
        before = load(Path(args[0]), notes)
        blocks = load(Path(args[1]), errors)
        check_translation(before, blocks, errors, notes)
    for text in notes:
        print("提醒", text)
    for text in errors:
        print("错误", text)
    print(f"共 {len(blocks)} 个块，{len(errors)} 个错误，{len(notes)} 个提醒。")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())

"""Build the servo resource pack with structured alarm tables (T119).

Reads only the original manuals in the folder named by scripts/library-paths.json and the released 2026.12.1 pack. Cells come from the
ruled table grid of the PDF, so a code, its name, cause and remedy are paired by geometry, never by line
order. Nothing is filled in by hand: anything that cannot be paired stops the build.

Needs PyMuPDF on the developer machine. Usage, from the project root:
  python -X utf8 scripts/build-servo-pack.py --out tmp/<folder>
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import shutil
import sqlite3
from datetime import datetime
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[1]
LIBRARY = json.loads((ROOT / "scripts" / "library-paths.json").read_text(encoding="utf-8"))
ORIGINALS = Path(LIBRARY["manuals"])
PACKS = Path(LIBRARY["packs"])
BASE, VERSION = "2026.12.1", "2026.12.2"
BASE_SHA = "A9752C627AF1C47C78475F02629B3C789743BE73ED4417D67BDC05BA576EDD67"
CODE = re.compile(r"Er\d\d-[0-9a-f]")
BULLET = ""

SOURCES = [
    dict(path="1-说明书/伺服/DA180/DA180系列基础型交流伺服驱动器说明书_V1.2.pdf",
         sha="F4C7D01257AA7FCA58E2B4771BBFDDAD396C62242D74541F05F8ED999E15DF4B",
         title="DA180系列基础型交流伺服驱动器说明书（仅收录故障章节）", series="DA180系列", version="V1.2", offset=6,
         tables=[(235, 242, 0, "9 故障处理 / 9.1 驱动器故障代码含义及对策"),
                 (242, 243, 1, "9 故障处理 / 9.2 CANopen 通信故障代码含义及对策")]),
    dict(path="3-技术指南/伺服/DA200/DA200交流伺服驱动器CANopen技术指南中文版_V1.0.pdf",
         sha="2C3C88D435B78D26095D5B4E97711E2F0652D1BA9FD4109081E621B3072BD930",
         title="DA200交流伺服驱动器CANopen技术指南（仅收录故障章节）", series="DA200系列", version="V1.0", offset=1,
         tables=[(26, 26, 1, "5 故障及诊断 / 5.2 CANopen 通信故障表及处理方法")],
         listing=(27, 28, "5 故障及诊断 / 5.3 SV-DA200 伺服故障表及故障码")),
    dict(path="3-技术指南/伺服/DA200/DA200A-F系列交流伺服驱动器_PN通讯技术手册_V1.4.pdf",
         sha="1464E2424BE8C745B947414C59DCF27CBF9C2AD4B0E52CEC5B64E58B5AC7A46B",
         title="DA200A-F系列交流伺服驱动器PN通讯技术手册（仅收录故障章节）", series="DA200A系列",
         version="V1.4", offset=6,
         tables=[(90, 90, 0, "8 故障及诊断 / 8.1 PROFINET 通讯故障表及处理方法"),
                 (90, 105, 1, "8 故障及诊断 / 8.2 DA200A 伺服故障表及故障码")]),
]


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest().upper()


def normalize(char: str) -> str:
    code = ord(char)
    if 0xFF01 <= code <= 0xFF5E:
        char = chr(code - 0xFEE0)
    elif code == 0x3000:
        char = " "
    return char.lower() if "A" <= char <= "Z" else char


def tokens(text: str) -> str:
    """Same rules as tskb-core/src/tokenizer.rs: ASCII words whole, CJK runs as overlapping pairs."""
    result = []
    for run in re.findall(r"[a-z0-9]+|[㐀-䶿一-鿿豈-﫿]+", "".join(map(normalize, text))):
        if run[0].isascii() or len(run) == 1:
            result.append(run)
        else:
            result.extend(run[i:i + 2] for i in range(len(run) - 1))
    return " ".join(result)


def code_norm(code: str) -> str:
    return re.sub(r"[^a-z0-9]", "", "".join(map(normalize, code)))


def cell_text(page, box) -> str:
    """Characters whose centre lies in a cell. A raised smaller number becomes ^n, as in 2^31-1."""
    lines = []
    for x0, y0, x1, y1, spans in page_lines(page):
        if y1 < box[1] or y0 > box[3] or x1 < box[0] or x0 > box[2]:
            continue
        text, left = "", None
        for raised, chars in spans:
            inside = [(x, char) for x, y, char in chars if box[0] <= x < box[2] and box[1] <= y < box[3]]
            if inside:
                left = inside[0][0] if left is None else left
                part = "".join(char for _, char in inside)
                text += ("^" if raised and part.strip().isdigit() else "") + part
        if text.strip():
            lines.append((y0, y1, left, text.strip()))
    # Spans on one visual line can be split into several PDF lines.
    rows = []
    for top, bottom, x, text in sorted(lines):
        if rows and (top + bottom) / 2 < rows[-1][1] - 1:
            rows[-1][2].append((x, text))
        else:
            rows.append([top, bottom, [(x, text)]])
    return "\n".join(" ".join(text for _, text in sorted(parts)) for _, _, parts in rows)


_lines: dict = {}


def page_lines(page):
    key = (page.parent.name, page.number)
    if key not in _lines:
        _lines[key] = [(*line["bbox"], [(bool(span["flags"] & pymupdf.TEXT_FONT_SUPERSCRIPT),
                                        [((c["bbox"][0] + c["bbox"][2]) / 2, (c["bbox"][1] + c["bbox"][3]) / 2, c["c"]) for c in span["chars"]])
                                       for span in line["spans"]])
                       for block in page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)["blocks"]
                       for line in block.get("lines", [])]
    return _lines[key]


def grid(page, index):
    table = page.find_tables(strategy="lines").tables[index]
    columns = [[], [], [], []]
    for row in table.rows[1:]:
        for i, box in enumerate(row.cells[:4]):
            if box:
                columns[i].append(box)
    return table, columns


def join(left: str, right: str) -> str:
    glue = " " if re.search(r"[A-Za-z0-9]$", left) and re.match(r"[A-Za-z0-9]", right) else ""
    return left + glue + right


def items(text: str) -> list[str]:
    """Undo line wrapping. A new item starts at a list mark or at the next expected number."""
    result, expected = [], 1
    marked = BULLET in text  # "1.2倍" inside a marked list is a value, not item 1.
    for line in text.split("\n"):
        line = re.sub(r"\s+", " ", line).strip()
        if not line:
            continue
        number = re.match(r"(\d{1,2})\s*[.、]", line)
        if line.startswith(BULLET):
            result.append(line[1:].strip())
        elif number and not marked and int(number[1]) == expected:
            result.append(line)
            expected += 1
        elif result:
            result[-1] = join(result[-1], line)
        else:
            result.append(line)
    return [item for item in result if item]


def check_cells(page, number, table):
    """Compare each cell with PyMuPDF's own cell text, so that no character is lost, added or misplaced."""
    plain = lambda text: sorted(re.sub(r"[\s^]", "", text or ""))
    for row, values in zip(table.rows[1:], table.extract()[1:]):
        for box, value in zip(row.cells[:4], values[:4]):
            if box and plain(cell_text(page, box)) != plain(value):
                raise SystemExit(f"第 {number} 页单元格文字不一致：{cell_text(page, box)!r} / {value!r}")


def alarm_rows(document, first, last, index):
    rows = []
    for number in range(first, last + 1):
        page = document[number - 1]
        # The continued table of chapter 8.2 is the only one on later pages.
        position = index if number == first else 0
        table, (codes, names, causes, remedies) = grid(page, position)
        header = [re.sub(r"\s", "", value or "") for value in table.extract()[0][:4]]
        if header not in (["故障码", "名称", "原因", "对策"], ["显示", "故障名称", "故障原因", "解决办法"]):
            raise SystemExit(f"第 {number} 页表头不符：{header}")
        check_cells(page, number, table)
        found = []
        for box in codes:
            for value in page.get_text("words", clip=pymupdf.Rect(box)):
                if CODE.fullmatch(value[4]):
                    found.append((value[4], (value[1] + value[3]) / 2))
        found = sorted(set(found), key=lambda item: item[1])
        bands = []
        # One alarm occupies one name cell, so its vertical range selects the other columns.
        for box in names:
            inside = [code for code, y in found if box[1] <= y <= box[3]]
            if len(inside) > 1:
                raise SystemExit(f"第 {number} 页名称单元格含多个代码：{inside}")
            bands.append((inside[0] if inside else None, box))
        paired = [code for code, _ in bands if code]
        if sorted(paired) != sorted(code for code, _ in found) or len(set(paired)) != len(paired):
            raise SystemExit(f"第 {number} 页代码与名称未能一一对应：{found} / {paired}")

        def column(boxes, band):
            picked = []
            for box in sorted(boxes, key=lambda item: item[1]):
                overlap = min(box[3], band[3]) - max(box[1], band[1])
                if overlap > .5 * min(box[3] - box[1], band[3] - band[1]):
                    picked.append(cell_text(page, box))
            return "\n".join(part for part in picked if part)

        for position, (code, box) in enumerate(bands):
            name, cause, remedy = cell_text(page, box), column(causes, box), column(remedies, box)
            if code:
                rows.append(dict(code=code, name=name, cause=cause, remedy=remedy, page=number, end=number))
            elif position == 0 and rows:
                # Text carried over the page break belongs to the last alarm of the previous page.
                for key, value in (("name", name), ("cause", cause), ("remedy", remedy)):
                    rows[-1][key] = "\n".join(part for part in (rows[-1][key], value) if part)
                rows[-1]["end"] = number
            else:
                raise SystemExit(f"第 {number} 页有无法归属的单元格：{name!r}")
    return rows


def code_list(document):
    """DA180 section 10.4: names and attributes, used as an independent check of section 9."""
    result = {}
    for number in range(268, 272):
        for table in document[number - 1].find_tables(strategy="lines").tables:
            rows = table.extract()
            heads = [re.sub(r"\s", "", value or "") for row in rows[:4] for value in row]
            if "历史记录" not in heads:
                continue
            for row in rows:
                cells = [value for value in row if value]
                if cells and CODE.fullmatch(cells[0].strip()):
                    result[cells[0].strip()] = re.sub(r"\s", "", cells[1])
    return result


def describe(row):
    parts = []
    for label, text in (("可能的原因", row["cause"]), ("故障解决方法", row["remedy"])):
        lines = [item for item in items(text) if item not in ("-", "预留")]
        if lines:
            parts.append(label + "：" + "\n".join("• " + line for line in lines))
    return "\n".join(parts)


def build(out: Path):
    base = PACKS / f"invt-servo-{BASE}.tskb"
    if sha(base) != BASE_SHA:
        raise SystemExit("基础资源包与登记的 SHA-256 不一致")
    out.mkdir(parents=True, exist_ok=True)
    target = out / f"invt-servo-{VERSION}.tskb"
    if target.exists():
        raise SystemExit(f"目标已存在：{target}")
    log, packed = [], []
    for source in SOURCES:
        path = ORIGINALS / source["path"]
        if sha(path) != source["sha"]:
            raise SystemExit(f"原件与盘点登记不一致：{path.name}")
        document = pymupdf.open(path)
        rows = []
        for first, last, index, section in source["tables"]:
            part = alarm_rows(document, first, last, index)
            expected = []
            for number in range(first, last + 1):
                table = document[number - 1].find_tables(strategy="lines").tables[index if number == first else 0]
                expected += [c for row in table.extract() for c in CODE.findall(row[0] or "")]
            if expected != [row["code"] for row in part]:
                raise SystemExit(f"{section} 代码清单不一致")
            rows += [dict(row, section=section) for row in part]
        if source["series"] == "DA180系列":
            listed = code_list(document)
            if {row["code"] for row in rows} != set(listed):
                raise SystemExit(f"DA180 9 章与 10.4 节代码不一致：{ {r['code'] for r in rows} ^ set(listed)}")
            for row in rows:
                short = lambda text: re.sub(r"^CANopen故障-|\s", "", text, flags=re.I)
                name, other = short("".join(items(row["name"]))), short(listed[row["code"]])
                if name != other:
                    log.append((source["series"], row["code"], row["page"], "名称核对", f"9 章「{name}」，10.4 节「{other}」。按 9 章收录"))
        if "listing" in source:
            first, last, section = source["listing"]
            known = {row["code"]: row for row in rows}
            for number in range(first, last + 1):
                for cells in document[number - 1].find_tables(strategy="lines").tables[0].extract():
                    if not CODE.fullmatch(cells[0] or ""):
                        continue
                    wide = re.sub(r"\s", "", cells[2])
                    if not re.fullmatch(r"[0-9A-F]{4}-[0-9A-F]{4}h", wide):
                        raise SystemExit(f"32 位故障码格式不符：{cells}")
                    if cells[0] in known:
                        known[cells[0]]["wide"] = wide
                        continue
                    rows.append(dict(code=cells[0], name=cells[1], cause="", remedy="", page=number, end=number,
                                     section=section, wide=wide))
            seen = {}
            for row in rows:
                if row.get("wide") and row["wide"] in seen:
                    log.append((source["series"], row["code"], row["page"], "原件疑点",
                                f"32 位故障码 {row['wide']} 与 {seen[row['wide']]} 相同，按原件保留"))
                seen.setdefault(row.get("wide"), row["code"])
        packed.append((source, rows))
        document.close()

    shutil.copyfile(base, target)
    database = sqlite3.connect(target)
    try:
        with database:
            doc_id = database.execute("SELECT max(id) FROM documents").fetchone()[0]
            chunk_id = database.execute("SELECT max(id) FROM chunks").fetchone()[0]
            for source, rows in packed:
                doc_id += 1
                database.execute("INSERT INTO documents VALUES(?,?,?,?,?,?,?)",
                                 (doc_id, source["title"], "manual", source["series"], source["version"], "public", Path(source["path"]).name))
                kept, repeated = 0, {}
                for row in rows:
                    name = " ".join(items(row["name"]))
                    if name == "预留":
                        log.append((source["series"], row["code"], row["page"], "不收录", "原件标为预留"))
                        continue
                    detail = describe(row)
                    wide = f"32 位故障码：{row['wide']}" if row.get("wide") else ""
                    if not detail:
                        if not wide:
                            raise SystemExit(f"{row['code']} 缺少原因和对策")
                        detail = wide + "\n手册此处只列名称和 32 位故障码，没有列出原因和解决办法。"
                    page = row["page"]
                    same = (row["code"], re.sub(r"\s", "", detail))
                    if same in repeated:
                        log.append((source["series"], row["code"], page, "不重复收录", f"原因和对策与 PDF 第 {repeated[same]} 页相同，保留前一处"))
                        continue
                    repeated[same] = page
                    printed = page - source["offset"]
                    if f"{printed}" not in pymupdf_footer(source, page):
                        raise SystemExit(f"印刷页码不符：{source['title']} PDF {page}")
                    database.execute("INSERT INTO fault_codes(product_series,code,code_norm,name,description,document_id,section,page,print_page)"
                                     " VALUES(?,?,?,?,?,?,?,?,?)",
                                     (source["series"], row["code"], code_norm(row["code"]), name, detail, doc_id, row["section"], page, printed))
                    chunk_id += 1
                    text = "\n".join(filter(None, [f"{row['code']} {name}", "" if wide in detail else wide, detail]))
                    words = tokens(row["section"] + " " + text)
                    database.execute("INSERT INTO chunks VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                                     (chunk_id, doc_id, kept, row["section"], page, row["end"], printed, row["end"] - source["offset"], "table", text, words))
                    database.execute("INSERT INTO chunks_fts(rowid,tokens) VALUES(?,?)", (chunk_id, words))
                    kept += 1
                print(f"{source['title']}：{kept} 条")
            series = json.loads(database.execute("SELECT value FROM meta WHERE key='product_series'").fetchone()[0])
            series[1:1] = ["DA200A系列"]
            for key, value in (("pack_version", VERSION), ("product_series", json.dumps(series, ensure_ascii=False)),
                               ("built_at", datetime.now().astimezone().isoformat(timespec="seconds")),
                               ("builder", "build-servo-pack 1.0.0")):
                database.execute("UPDATE meta SET value=? WHERE key=?", (value, key))
            database.execute("INSERT INTO chunks_fts(chunks_fts) VALUES('integrity-check')")
        if database.execute("PRAGMA integrity_check").fetchone()[0] != "ok" or database.execute("PRAGMA foreign_key_check").fetchall():
            raise SystemExit("数据库校验失败")
    finally:
        database.close()
    with open(out / "伺服故障码核对.csv", "w", encoding="utf-8-sig", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(["产品系列", "代码", "PDF 页", "类别", "说明"])
        writer.writerows(log)
    print(f"{target.name}  {sha(target)}  记录 {len(log)} 条")


_documents: dict = {}


def pymupdf_footer(source, page):
    """Header or footer text of a page, where the printed page number stands."""
    document = _documents.setdefault(source["path"], pymupdf.open(ORIGINALS / source["path"]))
    leaf = document[page - 1]
    height = leaf.rect.height
    return re.findall(r"\d+", " ".join(w[4] for w in leaf.get_text("words") if w[1] > height * .88 or w[3] < height * .12))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    build(parser.parse_args().out)

"""PLC program structure templates (T021): expand a template into a framework of blocks and calls,
check it, and write TIA Portal external sources or one CODESYS PLCopen XML file.

Templates only describe structure: entries (cycle, cyclic interrupt, startup, diagnostics), empty FCs with
regions, global data blocks, data types and instances of library function blocks. No control logic is made.

  hmi/plc_defaults/templates/*.json   built-in templates (read only)
  <data>/plc/templates/<id>.json      the user's templates
  <project>/工程/PLC/<name>/程序/<time>-<template>/   generated frameworks of a PLC project
  <data>/plc/exports/frameworks/      frameworks generated without a PLC project (MCP dry runs never write)
"""
from __future__ import annotations

import json
import re
import secrets
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Literal
from xml.sax.saxutils import escape, quoteattr

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from . import engineering_folders, io_program, plc
from .fblib.parse import Member as LibMember, parse_text
from .fblib.plcopen import GLOBALVARS, NS, XHTML, _type_xml, _var_xml
from .fblib.routes import library
from .fblib.store import EXTENSIONS, LibraryError

DEFAULTS = Path(__file__).resolve().parents[1] / "plc_defaults" / "templates"
TEMPLATE_ID = re.compile(r"^[a-z][a-z0-9_-]{0,47}$")
USER_ID = re.compile(r"^u[0-9a-f]{10}$")
IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
KEY = r"^[a-z][a-z0-9_]{0,31}$"
PLACEHOLDER = re.compile(r"\$\{([a-z][a-z0-9_]*)\}")
TYPE_REF = re.compile(r"@([a-z][a-z0-9_]*)")
MAX_NAME = 120
OBJECT_ID = "http://www.3s-software.com/plcopenxml/objectid"
STRUCTURE = "http://www.3s-software.com/plcopenxml/projectstructure"
ATTRIBUTES = "http://www.3s-software.com/plcopenxml/attributes"
PlatformName = Literal["tia", "codesys"]
PLATFORM_TEXT = {"tia": "博途", "codesys": "CODESYS"}
# Kind prefixes put in front of a block's base name, unless it already starts with one.
PREFIX = {
    "tia": {"FC": "FC_", "ENTRY": "FC_", "DB": "DB_", "UDT": "UDT_", "IDB": "IDB_"},
    "codesys": {"FC": "PRG_", "ENTRY": "PRG_", "DB": "GVL_", "UDT": "UDT_", "IDB": ""},
}
ENTRY_TEXT = {"main": "主循环", "cyclic": "循环中断", "startup": "启动", "diagnostic": "诊断"}
CODESYS_TYPES = {"bool", "byte", "word", "dword", "lword", "sint", "int", "dint", "lint", "usint", "uint", "udint", "ulint",
                 "real", "lreal", "time", "ltime", "date", "tod", "dt", "time_of_day", "date_and_time", "char", "wchar",
                 "string", "wstring"}


# ---------------------------------------------------------------- template model


class Parameter(BaseModel):
    key: str = Field(pattern=KEY)
    label: str = Field(min_length=1, max_length=32)
    kind: Literal["text", "int"] = "int"
    default: str | int = 0
    min: int | None = None
    max: int | None = None
    help: str = Field(default="", max_length=120)


class TMember(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    type: str = Field(min_length=1, max_length=80)
    default: str = Field(default="", max_length=64)
    comment: str = Field(default="", max_length=120)


class TBlock(BaseModel):
    id: str = Field(pattern=KEY)
    kind: Literal["FC", "DB", "UDT"]
    name: str = Field(min_length=1, max_length=64)
    title: str = Field(default="", max_length=64)
    folder: str = Field(default="", max_length=64)
    repeat: str | None = Field(default=None, max_length=32)
    regions: list[str] = Field(default_factory=list, max_length=20)
    members: list[TMember] = Field(default_factory=list, max_length=200)
    calls: list[str] = Field(default_factory=list, max_length=50)
    retain: bool = False


class TInstance(BaseModel):
    id: str = Field(pattern=KEY)
    block: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=64)
    count: str = Field(default="1", max_length=32)
    caller: str = Field(pattern=KEY)
    db: str = Field(pattern=KEY)
    comment: str = Field(default="", max_length=120)


class TEntry(BaseModel):
    id: str = Field(pattern=KEY)
    kind: Literal["main", "cyclic", "startup", "diagnostic"]
    name: str = Field(min_length=1, max_length=64)
    title: str = Field(default="", max_length=64)
    interval: str = Field(default="", max_length=32)
    calls: list[str] = Field(default_factory=list, max_length=50)


class Template(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=500)
    parameters: list[Parameter] = Field(default_factory=list, max_length=16)
    blocks: list[TBlock] = Field(default_factory=list, max_length=100)
    instances: list[TInstance] = Field(default_factory=list, max_length=50)
    entries: list[TEntry] = Field(default_factory=list, max_length=8)

    @field_validator("name", "description")
    @classmethod
    def _strip(cls, value: str) -> str:
        return value.strip()


# ---------------------------------------------------------------- storage


def user_dir() -> Path:
    return plc.PLC_ROOT / "templates"


def _read(path: Path, builtin: bool) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    return {**Template.model_validate(data).model_dump(), "id": path.stem, "builtin": builtin,
            "updated_at": data.get("updated_at", ""), "based_on": data.get("based_on", "")}


def list_templates() -> list[dict[str, Any]]:
    found = [_read(p, True) for p in sorted(DEFAULTS.glob("*.json"))]
    folder = user_dir()
    mine = [_read(p, False) for p in folder.glob("*.json")] if folder.is_dir() else []
    return found + sorted(mine, key=lambda t: t["updated_at"], reverse=True)


def get_template(tid: str) -> dict[str, Any]:
    if USER_ID.match(tid):
        path = user_dir() / f"{tid}.json"
        if path.is_file():
            return _read(path, False)
    elif TEMPLATE_ID.match(tid) and (DEFAULTS / f"{tid}.json").is_file():
        return _read(DEFAULTS / f"{tid}.json", True)
    raise HTTPException(404, "程序模板不存在或已删除")


def save_template(tid: str, body: Template, based_on: str = "") -> dict[str, Any]:
    folder = user_dir()
    folder.mkdir(parents=True, exist_ok=True)
    data = {**body.model_dump(), "updated_at": plc.now()}
    if based_on:
        data["based_on"] = based_on
    else:
        old = folder / f"{tid}.json"
        if old.is_file():
            data["based_on"] = json.loads(old.read_text(encoding="utf-8")).get("based_on", "")
    tmp = folder / f"{tid}.json.tmp"
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(folder / f"{tid}.json")
    return get_template(tid)


# ---------------------------------------------------------------- expansion


class Problem(Exception):
    pass


@dataclass
class Out:
    """One generated block of the framework, already named for the platform."""
    key: str
    kind: str                 # FC, ENTRY, DB, UDT, IDB
    name: str
    title: str = ""
    folder: str = ""
    source_id: str = ""       # template block, entry or instance group id
    members: list[dict[str, str]] = field(default_factory=list)
    regions: list[str] = field(default_factory=list)
    calls: list[str] = field(default_factory=list)              # names of FCs this block calls
    instances: list[dict[str, Any]] = field(default_factory=list)  # instance calls made from this FC
    retain: bool = False
    fb: str = ""              # IDB: the library FB
    entry: dict[str, Any] = field(default_factory=dict)
    code: dict[str, list[str]] = field(default_factory=dict)    # statements per region, e.g. IO mapping from point tables


@dataclass
class Check:
    level: Literal["error", "warning"]
    message: str
    item: str = ""

    def as_dict(self) -> dict[str, str]:
        return {"level": self.level, "message": self.message, "item": self.item}


def resolve_values(template: dict[str, Any], given: dict[str, Any], checks: list[Check]) -> dict[str, str]:
    values: dict[str, str] = {}
    for p in template["parameters"]:
        raw = given.get(p["key"], p["default"])
        if p["kind"] == "int":
            try:
                number = int(str(raw).strip())
            except ValueError:
                checks.append(Check("error", f"“{p['label']}”需要整数", p["key"]))
                number = int(p["default"]) if str(p["default"]).lstrip("-").isdigit() else 0
            if p.get("min") is not None and number < p["min"] or p.get("max") is not None and number > p["max"]:
                checks.append(Check("error", f"“{p['label']}”应在 {p.get('min')}–{p.get('max')} 之间", p["key"]))
            values[p["key"]] = str(number)
        else:
            text = str(raw).strip()
            if text and not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,23}", text):
                checks.append(Check("error", f"“{p['label']}”只能用字母开头的字母、数字和下划线，最多 24 个字符", p["key"]))
            values[p["key"]] = text
    return values


def substitute(text: str, values: dict[str, str], where: str) -> str:
    def one(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in values:
            raise Problem(f"{where} 引用了未定义的参数 ${{{key}}}")
        return values[key]
    return PLACEHOLDER.sub(one, text)


def count_of(text: str, values: dict[str, str], where: str) -> int:
    resolved = substitute(text, values, where).strip()
    if not resolved.lstrip("-").isdigit():
        raise Problem(f"{where} 的数量“{text}”不是整数")
    return max(0, int(resolved))


def final_name(platform: str, kind: str, base: str) -> str:
    prefix = PREFIX[platform][kind]
    return base if not prefix or base.upper().startswith(prefix.upper()) else prefix + base


def plain(type_text: str) -> str:
    return type_text.strip().strip('"')


@dataclass
class Framework:
    template: dict[str, Any]
    platform: str
    values: dict[str, str]
    blocks: list[Out]
    library: list[dict[str, Any]]          # library blocks to include, in import order
    checks: list[Check]
    io: dict[str, Any] = field(default_factory=dict)       # IO mapping and alarms from point tables, when asked for

    @property
    def ok(self) -> bool:
        return not any(c.level == "error" for c in self.checks)


def expand(template: dict[str, Any], platform: str, given: dict[str, Any]) -> Framework:
    checks: list[Check] = []
    values = resolve_values(template, given, checks)
    blocks_by_id = {b["id"]: b for b in template["blocks"]}
    out: list[Out] = []
    expansions: dict[str, list[Out]] = {}

    def problem(error: Problem, item: str) -> None:
        checks.append(Check("error", str(error), item))

    seen_ids: set[str] = set()
    for item in [*template["blocks"], *template["entries"], *template["instances"]]:
        if item["id"] in seen_ids:
            checks.append(Check("error", f"编号 {item['id']} 重复", item["id"]))
        seen_ids.add(item["id"])

    # Blocks, each repeated over its parameter.
    for b in template["blocks"]:
        where = f"块“{b['title'] or b['name']}”"
        indexes: list[int | None] = [None]
        if b.get("repeat"):
            if b["repeat"] not in values:
                checks.append(Check("error", f"{where} 按未定义的参数 {b['repeat']} 重复", b["id"]))
                indexes = []
            else:
                indexes = list(range(1, count_of("${" + b["repeat"] + "}", values, where) + 1))
        made: list[Out] = []
        for i in indexes:
            local = {**values, **({"i": str(i)} if i is not None else {})}
            try:
                base = substitute(b["name"], local, where)
                title = substitute(b.get("title", ""), local, where)
                members = [{"name": substitute(m["name"], local, where), "type": substitute(m["type"], local, where),
                            "default": m.get("default", ""), "comment": substitute(m.get("comment", ""), local, where)}
                           for m in b.get("members", [])]
                regions = [substitute(r, local, where) for r in b.get("regions", [])]
            except Problem as error:
                problem(error, b["id"])
                continue
            made.append(Out(key=f"{b['id']}#{i or 0}", kind=b["kind"], name=final_name(platform, b["kind"], base),
                            title=title, folder=b.get("folder", ""), source_id=b["id"], members=members,
                            regions=regions, retain=bool(b.get("retain")), entry={"index": i}))
        expansions[b["id"]] = made
        out.extend(made)

    def callees(caller: Out | None, ids: list[str], where: str, item: str) -> list[str]:
        names: list[str] = []
        for cid in ids:
            target = blocks_by_id.get(cid)
            if target is None:
                checks.append(Check("error", f"{where} 调用了不存在的块 {cid}", item))
                continue
            if target["kind"] != "FC":
                checks.append(Check("error", f"{where} 只能调用 FC，{target['title'] or cid} 是 {target['kind']}", item))
                continue
            made = expansions.get(cid, [])
            source = blocks_by_id.get(caller.source_id) if caller else None
            if caller and source and source.get("repeat") and source.get("repeat") == target.get("repeat"):
                made = [m for m in made if m.entry.get("index") == caller.entry.get("index")]
            names.extend(m.name for m in made)
        return names

    for o in out:
        if o.kind == "FC":
            o.calls = callees(o, blocks_by_id[o.source_id].get("calls", []), f"块“{o.title or o.name}”", o.source_id)

    # Entries become dispatcher FCs (TIA) or programs (CODESYS); OBs and tasks are set up by hand.
    kinds_seen: set[str] = set()
    skipped: list[str] = []
    for e in template["entries"]:
        where = f"入口“{e['title'] or e['name']}”"
        if e["kind"] in ("main", "startup") and e["kind"] in kinds_seen:
            checks.append(Check("error", f"只能有一个{ENTRY_TEXT[e['kind']]}入口", e["id"]))
        kinds_seen.add(e["kind"])
        if e["kind"] == "diagnostic" and platform == "codesys":
            checks.append(Check("warning", f"{where}：CODESYS 没有诊断中断 OB，未生成入口；它调用的块已生成，可在异常处理中调用", e["id"]))
            skipped.extend(callees(None, e.get("calls", []), where, e["id"]))
            continue
        try:
            base = substitute(e["name"], values, where)
            interval = count_of(e["interval"], values, where) if e["kind"] == "cyclic" else 0
        except Problem as error:
            problem(error, e["id"])
            continue
        if e["kind"] == "cyclic" and not 1 <= interval <= 60000:
            checks.append(Check("error", f"{where} 的周期应在 1–60000 ms 之间", e["id"]))
        o = Out(key=f"entry:{e['id']}", kind="ENTRY", name=final_name(platform, "ENTRY", base),
                title=e.get("title") or ENTRY_TEXT[e["kind"]], folder="00_入口", source_id=e["id"],
                entry={"kind": e["kind"], "interval": interval})
        o.calls = callees(None, e.get("calls", []), where, e["id"])
        out.append(o)

    entries = {o.entry.get("kind"): o for o in out if o.kind == "ENTRY"}
    if "main" in entries and "startup" in entries:
        entries["startup"].entry["called_by_main"] = True

    # Library FB instances, called from their FC with InOut data kept in a data block.
    lib = library()
    used: dict[str, dict[str, Any]] = {}
    for g in template["instances"]:
        where = f"实例“{g['name']}”"
        try:
            with plc.lock:
                info = lib.get(g["block"])
        except LibraryError as error:
            checks.append(Check("error", f"{where}：{error}", g["id"]))
            continue
        if info["kind"] != "FB":
            checks.append(Check("error", f"{where}：{g['block']} 是 {info['kind']}，只有 FB 才能建实例", g["id"]))
            continue
        if platform not in info["platforms"]:
            checks.append(Check("error", f"{where}：库中的 {info['name']} 没有{PLATFORM_TEXT[platform]}源码", g["id"]))
            continue
        used[info["name"]] = info
        callers = expansions.get(g["caller"])
        caller_def = blocks_by_id.get(g["caller"])
        db_def = blocks_by_id.get(g["db"])
        if caller_def is None or caller_def["kind"] != "FC":
            checks.append(Check("error", f"{where} 的调用块 {g['caller']} 不是模板中的 FC", g["id"]))
            continue
        if db_def is None or db_def["kind"] != "DB":
            checks.append(Check("error", f"{where} 的数据块 {g['db']} 不是模板中的 DB", g["id"]))
            continue
        if db_def.get("repeat") and db_def.get("repeat") != caller_def.get("repeat"):
            checks.append(Check("error", f"{where} 的数据块与调用块按不同参数重复", g["id"]))
            continue
        inouts = [m for m in info["platforms"][platform]["interface"] if m["section"] == "InOut"]
        for caller in callers or []:
            i = caller.entry.get("index")
            dbs = [d for d in expansions.get(g["db"], []) if not db_def.get("repeat") or d.entry.get("index") == i]
            if not dbs:
                continue
            data = dbs[0]
            local = {**values, "i": str(i or 1)}
            try:
                n_total = count_of(g["count"], local, where)
            except Problem as error:
                problem(error, g["id"])
                break
            for n in range(1, n_total + 1):
                try:
                    base = substitute(g["name"], {**local, "n": str(n)}, where)
                except Problem as error:
                    problem(error, g["id"])
                    break
                bindings = []
                for m in inouts:
                    member = f"{base}_{m['name']}"
                    data.members.append({"name": member, "type": plain(m["type"]),
                                         "default": "", "comment": f"{base}（{info['name']}）的 {m['name']}", "fb_data": "1"})
                    bindings.append((m["name"], member))
                if platform == "codesys":
                    data.members.append({"name": base, "type": info["name"], "default": "", "comment": g.get("comment") or info.get("title", ""), "fb_data": "1"})
                    instance = f"{data.name}.{base}"
                else:
                    idb = Out(key=f"{g['id']}#{i or 0}#{n}", kind="IDB", name=final_name(platform, "IDB", base),
                              title=g.get("comment") or info.get("title", ""), folder=caller.folder, source_id=g["id"], fb=info["name"])
                    out.append(idb)
                    instance = idb.name
                caller.instances.append({"instance": instance, "fb": info["name"], "data": data.name, "bindings": bindings,
                                         "comment": g.get("comment", "")})

    # Data type references (@id) inside members.
    udts = {b["id"]: expansions.get(b["id"], []) for b in template["blocks"] if b["kind"] == "UDT"}
    for o in out:
        for m in o.members:
            def ref(match: re.Match[str], owner: Out = o) -> str:
                target = udts.get(match.group(1))
                if not target:
                    checks.append(Check("error", f"“{owner.title or owner.name}”的成员 {m['name']} 引用了不存在的数据类型 @{match.group(1)}", owner.source_id))
                    return match.group(1)
                if len(target) != 1:
                    checks.append(Check("error", f"数据类型 @{match.group(1)} 按参数重复，不能作为成员类型", owner.source_id))
                return target[0].name
            m["type"] = TYPE_REF.sub(ref, m["type"])

    # Library blocks, dependencies first.
    library_blocks: list[dict[str, Any]] = []
    if used:
        try:
            with plc.lock:
                order = lib.closure(sorted(used), True)
                index = lib.load_index()
                for name in order:
                    data = lib.read_version(name, index["blocks"][name]["current"])
                    if platform not in data["platforms"]:
                        checks.append(Check("error", f"功能块库中 {name} 没有{PLATFORM_TEXT[platform]}源码，{', '.join(n for n in used if n != name) or name} 依赖它", name))
                        continue
                    library_blocks.append({"name": name, "kind": data["kind"], "version": index["blocks"][name]["current"],
                                           "source": lib.source(name, index["blocks"][name]["current"], platform),
                                           "missing": data.get("missing", [])})
                    for missing in data.get("missing", []):
                        checks.append(Check("warning", f"功能块库中 {name} 引用的 {missing} 不在库中，导入后需自行补齐", name))
        except LibraryError as error:
            checks.append(Check("error", str(error)))

    _check_names(out, library_blocks, platform, checks)
    _check_calls(out, checks, skipped)
    return Framework(template, platform, values, out, library_blocks, checks)


def _check_names(out: list[Out], library_blocks: list[dict[str, Any]], platform: str, checks: list[Check]) -> None:
    taken: dict[str, str] = {b["name"].upper(): "功能块库" for b in library_blocks}
    for o in out:
        if not IDENT.match(o.name) or len(o.name) > MAX_NAME:
            checks.append(Check("error", f"块名 {o.name} 无效：只能用字母、数字和下划线，以字母或下划线开头，最长 {MAX_NAME} 个字符", o.source_id))
        upper = o.name.upper()
        if upper in taken:
            checks.append(Check("error", f"块名 {o.name} 重复（与{taken[upper]}冲突）", o.source_id))
        taken[upper] = "生成的其他块" if upper not in taken else taken[upper]
        names: set[str] = set()
        for m in o.members:
            if not IDENT.match(m["name"]):
                checks.append(Check("error", f"“{o.title or o.name}”的成员名 {m['name']} 无效", o.source_id))
            if m["name"].upper() in names:
                checks.append(Check("error", f"“{o.title or o.name}”中成员 {m['name']} 重复", o.source_id))
            names.add(m["name"].upper())


def _check_calls(out: list[Out], checks: list[Check], roots: list[str]) -> None:
    graph = {o.name: o.calls for o in out if o.kind in ("FC", "ENTRY")}
    state: dict[str, int] = {}

    def visit(name: str, path: list[str]) -> None:
        if state.get(name) == 2:
            return
        if state.get(name) == 1:
            cycle = path[path.index(name):] + [name]
            checks.append(Check("error", "调用形成循环：" + " → ".join(cycle)))
            return
        state[name] = 1
        for callee in graph.get(name, []):
            visit(callee, path + [name])
        state[name] = 2

    for name in graph:
        visit(name, [])
    reached: set[str] = set()

    def reach(name: str) -> None:
        if name in reached:
            return
        reached.add(name)
        for callee in graph.get(name, []):
            reach(callee)

    for o in out:
        if o.kind == "ENTRY":
            reach(o.name)
    for name in roots:
        reach(name)
    for o in out:
        if o.kind == "FC" and o.name not in reached:
            checks.append(Check("warning", f"{o.name}（{o.title or '未命名'}）没有被任何入口调用", o.source_id))


def ordered(fw: Framework) -> list[Out]:
    """Generated blocks in import order: types, data, instance DBs, FCs (callees first), entries."""
    by_name = {o.name: o for o in fw.blocks}
    done: list[Out] = []
    seen: set[str] = set()

    def visit(o: Out, depth: int = 0) -> None:
        if o.name in seen or depth > 64:
            return
        seen.add(o.name)
        for callee in o.calls:
            if callee in by_name:
                visit(by_name[callee], depth + 1)
        done.append(o)

    for kind in ("UDT", "DB", "IDB", "FC", "ENTRY"):
        for o in fw.blocks:
            if o.kind == kind:
                visit(o)
    return done


# ---------------------------------------------------------------- TIA Portal sources


def tia_type(type_text: str) -> str:
    t = type_text.strip()
    m = re.match(r"(?is)^array\s*\[(.*?)\]\s*of\s+(.+)$", t)
    if m:
        return f"Array[{m.group(1)}] of {tia_type(m.group(2))}"
    if re.match(r"(?i)^w?string(\s*\[.*\])?$", t) or t.lower() in CODESYS_TYPES or t.upper() in ("S5TIME", "DTL", "LTOD", "LDT"):
        return t
    return '"' + t.strip('"') + '"'


def tia_member(m: dict[str, str]) -> str:
    default = f" := {m['default']}" if m.get("default") else ""
    comment = f"   // {m['comment']}" if m.get("comment") else ""
    return f"      {m['name']} : {tia_type(m['type'])}{default};{comment}"


def tia_call(inst: dict[str, Any]) -> str:
    args = ", ".join(f'{param} := "{inst["data"]}".{member}' for param, member in inst["bindings"])
    return f'"{inst["instance"]}"({args});'


def tia_source(o: Out, fw: Framework) -> str:
    title = f"TITLE = {o.title}\n" if o.title else ""
    head = "{ S7_Optimized_Access := 'TRUE' }\nVERSION : 0.1\n"
    if o.kind == "UDT":
        members = "\n".join(tia_member(m) for m in o.members) or "      Reserve : Bool;   // 预留"
        return f'TYPE "{o.name}"\nVERSION : 0.1\n   STRUCT\n{members}\n   END_STRUCT;\n\nEND_TYPE\n'
    if o.kind == "DB":
        members = "\n".join(tia_member(m) for m in o.members) or "      Reserve : Bool;   // 预留"
        retain = "" if o.retain else "NON_RETAIN\n"
        section = "VAR RETAIN" if o.retain else "VAR"
        return f'DATA_BLOCK "{o.name}"\n{title}{head}{retain}   {section}\n{members}\n   END_VAR\n\nBEGIN\n\nEND_DATA_BLOCK\n'
    if o.kind == "IDB":
        return f'DATA_BLOCK "{o.name}"\n{title}{head}NON_RETAIN\n"{o.fb}"\n\nBEGIN\n\nEND_DATA_BLOCK\n'
    lines: list[str] = []
    if o.kind == "ENTRY":
        lines.append(f"\t// {entry_hint(o, 'tia')}")
    for region in [*o.regions, *(r for r in o.code if r not in o.regions)]:
        lines += [f"\tREGION {region}", *([f"\t    {c}" for c in o.code.get(region, [])] or ["\t    // 在此编写"]), "\tEND_REGION", ""]
    if o.calls:
        lines += ["\tREGION 调用"] + [f'\t    "{c}"();' for c in o.calls] + ["\tEND_REGION", ""]
    if o.instances:
        lines.append("\tREGION 设备")
        for inst in o.instances:
            lines.append(f"\t    {tia_call(inst)}" + (f"   // {inst['comment']}" if inst.get("comment") else ""))
        lines += ["\tEND_REGION", ""]
    if not o.regions and not o.code and not o.calls and not o.instances:
        lines += ["\tREGION 调用", "\t    // 在此调用各部分程序", "\tEND_REGION"]
    body = "\n".join(lines).rstrip()
    return f'FUNCTION "{o.name}" : Void\n{title}{head}\nBEGIN\n{body}\nEND_FUNCTION\n'


def entry_hint(o: Out, platform: str) -> str:
    kind = o.entry.get("kind")
    if platform == "tia":
        return {"main": "在程序循环 OB1（Main）中调用本 FC",
                "cyclic": f"在循环中断 OB30 中调用本 FC，周期 {o.entry.get('interval')} ms",
                "startup": "在启动 OB100（Startup）中调用本 FC",
                "diagnostic": "在诊断中断 OB82、机架或站故障 OB86、编程错误 OB121 中按需调用本 FC"}[kind]
    return {"main": "加到 MainTask，或在 PLC_PRG 中调用",
            "cyclic": f"新建循环任务，周期 {o.entry.get('interval')} ms，把本程序加入该任务",
            "startup": "由主循环程序在第一个周期调用一次" if o.entry.get("called_by_main") else "在第一个周期调用一次",
            "diagnostic": ""}[kind]


# ---------------------------------------------------------------- CODESYS ST and PLCopen XML


def st_type(type_text: str) -> str:
    t = type_text.strip().strip('"')
    m = re.match(r"(?is)^array\s*\[(.*?)\]\s*of\s+(.+)$", t)
    if m:
        return f"ARRAY[{m.group(1)}] OF {st_type(m.group(2))}"
    m = re.match(r"(?i)^(w?string)\s*(\[.*\])?$", t)
    if m:
        return m.group(1).upper() + (m.group(2) or "")
    return t.upper() if t.lower() in CODESYS_TYPES else t


def st_call(inst: dict[str, Any]) -> str:
    args = ", ".join(f"{param} := {inst['data']}.{member}" for param, member in inst["bindings"])
    return f"{inst['instance']}({args});"


def codesys_body(o: Out, startup: str | None) -> str:
    lines: list[str] = []
    hint = entry_hint(o, "codesys") if o.kind == "ENTRY" else ""
    if hint:
        lines.append(f"// {hint}")
    if startup:
        lines += ["IF bFirstCycle THEN", f"\t{startup}();", "\tbFirstCycle := FALSE;", "END_IF", ""]
    for region in [*o.regions, *(r for r in o.code if r not in o.regions)]:
        lines += [f"// ==== {region} ====", *(o.code.get(region) or ["// 在此编写"]), ""]
    if o.calls:
        lines += ["// ==== 调用 ===="] + [f"{c}();" for c in o.calls] + [""]
    if o.instances:
        lines.append("// ==== 设备 ====")
        for inst in o.instances:
            lines.append(st_call(inst) + (f" // {inst['comment']}" if inst.get("comment") else ""))
    if len(lines) <= (1 if hint else 0):
        lines.append("// 在此调用各部分程序")
    return "\n".join(lines).rstrip()


def codesys_source(o: Out, startup: str | None = None) -> str:
    def member(m: dict[str, str]) -> str:
        default = f" := {m['default']}" if m.get("default") else ""
        comment = f" // {m['comment']}" if m.get("comment") else ""
        return f"\t{m['name']} : {st_type(m['type'])}{default};{comment}"
    if o.kind == "UDT":
        return f"TYPE {o.name} :\nSTRUCT\n" + "\n".join(member(m) for m in o.members) + "\nEND_STRUCT\nEND_TYPE\n"
    if o.kind == "DB":
        keyword = "VAR_GLOBAL RETAIN" if o.retain else "VAR_GLOBAL"
        return f"// {o.title}\n{{attribute 'qualified_only'}}\n{keyword}\n" + "\n".join(member(m) for m in o.members) + "\nEND_VAR\n"
    header = f"// {o.title}\nPROGRAM {o.name}\n"
    local = "VAR\n\tbFirstCycle : BOOL := TRUE; // 第一个周期\nEND_VAR\n" if startup else "VAR\nEND_VAR\n"
    return header + local + "\n" + codesys_body(o, startup) + "\n"


def _object_id(name: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "hmistudio:" + name))


def _object_data(name: str, indent: str, qualified: bool = False) -> str:
    attributes = (f'{indent}  <data name="{ATTRIBUTES}" handleUnknown="implementation">\n'
                  f'{indent}    <Attributes><Attribute Name="qualified_only" Value="" /></Attributes>\n{indent}  </data>\n') if qualified else ""
    return (f'{indent}<addData>\n{attributes}{indent}  <data name="{OBJECT_ID}" handleUnknown="discard">\n'
            f'{indent}    <ObjectId>{_object_id(name)}</ObjectId>\n{indent}  </data>\n{indent}</addData>')


def _members(members: list[dict[str, str]]) -> list[LibMember]:
    return [LibMember("Member", m["name"], st_type(m["type"]), m.get("default", ""), m.get("comment", "")) for m in members]


def render_codesys(fw: Framework, name: str) -> str:
    now = datetime.now().replace(microsecond=0).isoformat()
    types: list[str] = []
    pous: list[str] = []
    gvls: list[str] = []
    folders: dict[str, list[str]] = {}
    for lb in fw.library:
        parsed, _ = parse_text(lb["source"], "codesys")
        for block in parsed:
            block.name = lb["name"]
            folders.setdefault("00_功能块库", []).append(block.name)
            doc = f'\n      <documentation><xhtml xmlns="{XHTML}">{escape(block.title)}</xhtml></documentation>' if block.title else ""
            if block.kind == "UDT":
                members = "\n".join(_var_xml(m, "            ") for m in block.interface)
                types.append(f'    <dataType name={quoteattr(block.name)}>\n      <baseType>\n        <struct>\n{members}\n        </struct>\n      </baseType>\n{_object_data(block.name, "      ")}{doc}\n    </dataType>')
            elif block.kind in ("FB", "FC"):
                pou_type = "functionBlock" if block.kind == "FB" else "function"
                ret = f"\n        <returnType>{_type_xml(block.return_type)}</returnType>" if block.kind == "FC" and block.return_type else ""
                pous.append(_pou(block.name, pou_type, ret + "\n" + _vars(block.interface), escape(block.body.strip("\n")), doc))
            elif block.kind == "GVL":
                members = "\n".join(_var_xml(m, "        ") for m in block.interface)
                gvls.append(f'      <globalVars name={quoteattr(block.name)}>\n{members}\n{_object_data(block.name, "        ")}\n      </globalVars>')
    startup = next((o.name for o in fw.blocks if o.kind == "ENTRY" and o.entry.get("kind") == "startup"), None)
    for o in ordered(fw):
        folder = o.folder or "01_程序"
        folders.setdefault(folder, []).append(o.name)
        doc = f'\n      <documentation><xhtml xmlns="{XHTML}">{escape(o.title)}</xhtml></documentation>' if o.title else ""
        if o.kind == "UDT":
            members = "\n".join(_var_xml(m, "            ") for m in _members(o.members))
            types.append(f'    <dataType name={quoteattr(o.name)}>\n      <baseType>\n        <struct>\n{members}\n        </struct>\n      </baseType>\n{_object_data(o.name, "      ")}{doc}\n    </dataType>')
        elif o.kind == "DB":
            members = "\n".join(_var_xml(m, "        ") for m in _members(o.members))
            retain = ' retain="true"' if o.retain else ""
            gvls.append(f'      <globalVars name={quoteattr(o.name)}{retain}>\n{members}\n{_object_data(o.name, "        ", qualified=True)}\n      </globalVars>')
        elif o.kind in ("FC", "ENTRY"):
            first = startup if o.kind == "ENTRY" and o.entry.get("kind") == "main" else None
            local = ""
            if first:
                local = ('        <localVars>\n          <variable name="bFirstCycle"><type><BOOL /></type>'
                         '<initialValue><simpleValue value="TRUE" /></initialValue></variable>\n        </localVars>')
            pous.append(_pou(o.name, "program", local, escape(codesys_body(o, first)), doc))
    data = []
    if gvls:
        data.append(f'    <data name="{GLOBALVARS}" handleUnknown="implementation">\n' + "\n".join(gvls) + "\n    </data>")
    structure = "\n".join(
        f'        <Folder Name={quoteattr(folder)}>\n' + "\n".join(
            f'          <Object Name={quoteattr(n)} ObjectId="{_object_id(n)}" />' for n in names) + "\n        </Folder>"
        for folder, names in folders.items())
    data.append(f'    <data name="{STRUCTURE}" handleUnknown="discard">\n      <ProjectStructure>\n{structure}\n      </ProjectStructure>\n    </data>')
    scaling = '<scaling x="1" y="1" />'
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        f'<project xmlns="{NS}">\n'
        f'  <fileHeader companyName="HMI Studio" productName="HMI Studio" productVersion="1.0" creationDateTime="{now}" />\n'
        f'  <contentHeader name={quoteattr(name)} modificationDateTime="{now}">\n'
        f'    <coordinateInfo><fbd>{scaling}</fbd><ld>{scaling}</ld><sfc>{scaling}</sfc></coordinateInfo>\n'
        '  </contentHeader>\n'
        '  <types>\n    <dataTypes>\n' + "\n".join(types) + '\n    </dataTypes>\n'
        '    <pous>\n' + "\n".join(pous) + '\n    </pous>\n  </types>\n'
        '  <instances>\n    <configurations />\n  </instances>\n'
        '  <addData>\n' + "\n".join(data) + '\n  </addData>\n'
        '</project>\n'
    )


def _vars(members: list[LibMember]) -> str:
    tags = {"Input": "inputVars", "Output": "outputVars", "InOut": "inOutVars", "Static": "localVars", "Temp": "tempVars"}
    out = []
    for section, tag in tags.items():
        for constant in (False, True):
            group = [m for m in members if m.section == section and m.constant == constant]
            if group:
                attr = ' constant="true"' if constant else ""
                out.append(f"        <{tag}{attr}>\n" + "\n".join(_var_xml(m, "          ") for m in group) + f"\n        </{tag}>")
    return "\n".join(out)


def _pou(name: str, pou_type: str, interface: str, body: str, doc: str) -> str:
    inner = interface.strip("\n")
    return (f'    <pou name={quoteattr(name)} pouType="{pou_type}">\n      <interface>\n{inner}\n      </interface>\n'
            f'      <body>\n        <ST>\n          <xhtml xmlns="{XHTML}">{body}</xhtml>\n        </ST>\n      </body>\n'
            f'{_object_data(name, "      ")}{doc}\n    </pou>')


# ---------------------------------------------------------------- files and preview


def safe_file(text: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", text).strip("._")[:60] or "framework"


def files_of(fw: Framework) -> list[dict[str, str]]:
    """Every output file with its content, in the order the engineer imports them."""
    stem = safe_file(fw.template["name"])
    files: list[dict[str, str]] = []
    if fw.platform == "tia":
        n = 0
        for lb in fw.library:
            n += 1
            ext = EXTENSIONS["tia"].get(lb["kind"], ".scl")
            files.append({"name": f"{n:02d}_{lb['name']}{ext}", "block": lb["name"], "content": lb["source"]})
        for o in ordered(fw):
            n += 1
            ext = {"UDT": ".udt", "DB": ".db", "IDB": ".db"}.get(o.kind, ".scl")
            files.append({"name": f"{n:02d}_{o.name}{ext}", "block": o.name, "content": tia_source(o, fw)})
    else:
        files.append({"name": f"{stem}.xml", "block": "", "content": render_codesys(fw, stem)})
    if fw.io.get("alarms"):
        files.append({"name": "报警清单.csv", "block": "", "content": io_program.alarm_csv(fw)})
    files.append({"name": "导入说明.txt", "block": "", "content": guide(fw, files)})
    return files


def guide(fw: Framework, files: list[dict[str, str]]) -> str:
    t = fw.template
    params = "，".join(f"{p['label']} = {fw.values.get(p['key']) or '（空）'}" for p in t["parameters"]) or "无"
    lines = [f"程序框架：{t['name']}（HMI Studio 生成，{datetime.now().strftime('%Y-%m-%d %H:%M')}）",
             f"平台：{'博途 V20 及以上（S7-1500 / S7-1200）' if fw.platform == 'tia' else 'CODESYS 3.5 SP18 及以上'}",
             f"参数：{params}", ""]
    entries = [o for o in ordered(fw) if o.kind == "ENTRY"]
    if fw.platform == "tia":
        lines += ["一、导入源文件",
                  "在项目树 PLC › 外部源文件 中“添加新的外部文件”，选中下列全部文件，再全选这些外部源文件，右键“从源生成块”。",
                  "文件已按依赖排好编号：数据类型、功能块库、数据块、实例数据块、FC、入口 FC。", ""]
        lines += [f"  {f['name']}" for f in files]
        lines += ["", "二、新建 OB 并调用入口"]
        for o in entries:
            lines.append(f"  {o.name}：{entry_hint(o, 'tia')}，写一行  \"{o.name}\"();")
        lines += ["", "三、建议的程序块文件夹（从源生成的块在“程序块”根目录，可按此拖入文件夹）"]
    else:
        lines += ["一、导入",
                  f"在 CODESYS 中选中“应用程序”（Application），菜单 工程 › 导入 PLCopenXML，选择 {files[0]['name']}，全部导入。",
                  "文件夹结构写在 XML 中；如果导入后没有出现文件夹，可按第三部分手动整理。", "",
                  "二、任务配置（XML 中不含任务，导入后在“任务配置”中设置）"]
        for o in entries:
            lines.append(f"  {o.name}：{entry_hint(o, 'codesys')}")
        lines += ["", "三、文件夹"]
    folders: dict[str, list[str]] = {}
    for o in ordered(fw):
        folders.setdefault(o.folder or "（根目录）", []).append(o.name)
    if fw.library:
        folders["00_功能块库"] = [b["name"] for b in fw.library]
    for folder, names in sorted(folders.items()):
        lines.append(f"  {folder}：{'、'.join(names)}")
    lines += io_program.guide_lines(fw)
    lines += ["", "四、说明",
              "  生成的块只有结构、区域注释和调用，区域里的控制逻辑需要自己编写。",
              "  生成结果尚未在博途和 CODESYS 实机上编译验证，导入后请先编译一次，有问题请反馈。"]
    warnings = [c.message for c in fw.checks if c.level == "warning"]
    if warnings:
        lines += ["", "五、生成时的提示"] + [f"  {w}" for w in warnings]
    return "\n".join(lines) + "\n"


def preview(fw: Framework) -> dict[str, Any]:
    files = files_of(fw) if fw.ok else []
    by_block = {f["block"]: f["content"] for f in files if f["block"]}
    startup = next((o.name for o in fw.blocks if o.kind == "ENTRY" and o.entry.get("kind") == "startup"), None)
    blocks = []
    for o in ordered(fw):
        if fw.platform == "codesys":
            first = startup if o.kind == "ENTRY" and o.entry.get("kind") == "main" else None
            source = codesys_source(o, first) if o.kind != "IDB" else ""
        else:
            source = by_block.get(o.name) or (tia_source(o, fw) if fw.ok else "")
        blocks.append({"name": o.name, "kind": o.kind, "title": o.title, "folder": o.folder, "source_id": o.source_id,
                       "calls": o.calls, "instances": [{"instance": i["instance"], "fb": i["fb"]} for i in o.instances],
                       "members": len(o.members), "entry": o.entry if o.kind == "ENTRY" else None,
                       "hint": entry_hint(o, fw.platform) if o.kind == "ENTRY" else "", "source": source})
    lib = [{"name": b["name"], "kind": b["kind"], "version": b["version"], "source": b["source"]} for b in fw.library]
    counts: dict[str, int] = {}
    for o in fw.blocks:
        counts[o.kind] = counts.get(o.kind, 0) + 1
    return {"template": fw.template["id"], "platform": fw.platform, "values": fw.values, "ok": fw.ok,
            "checks": [c.as_dict() for c in fw.checks], "blocks": blocks, "library": lib, "counts": counts,
            "files": [{"name": f["name"], "size": len(f["content"].encode("utf-8"))} for f in files],
            "guide": next((f["content"] for f in files if f["name"] == "导入说明.txt"), ""), "io": fw.io}


def write(fw: Framework, folder: Path) -> dict[str, Any]:
    if not fw.ok:
        first = next(c.message for c in fw.checks if c.level == "error")
        raise HTTPException(400, f"框架有错误，未生成：{first}")
    files = files_of(fw)
    folder.mkdir(parents=True, exist_ok=True)
    written = []
    for f in files:
        path = folder / f["name"]
        # TIA reads external sources as UTF-8 with a byte order mark; the guide gets one for Notepad.
        bom = "﻿" if fw.platform == "tia" or f["name"].endswith((".txt", ".csv")) else ""
        path.write_text(bom + f["content"], encoding="utf-8", newline="\r\n" if f["name"].endswith(".txt") else None)
        written.append(str(path))
    return {"folder": str(folder), "files": written}


# ---------------------------------------------------------------- routes


class TemplateBody(Template):
    based_on: str = Field(default="", max_length=64)


class IoOptions(BaseModel):
    """IO mapping and alarms from the project's point tables (see io_program)."""
    io_workfiles: list[str] = Field(default_factory=list, max_length=50)
    alarms: bool = False
    alarm_points: list[str] | None = Field(default=None, max_length=2000)
    full_scale: int = Field(default=27648, ge=1, le=65535)


class GenerateBody(IoOptions):
    template: str = Field(min_length=1, max_length=64)
    values: dict[str, str | int] = Field(default_factory=dict)


def with_points(fw: Framework, pid: str, options: IoOptions) -> Framework:
    """Write IO mapping and alarms into an expanded framework, then check the added data blocks' names."""
    io_program.check_workfiles(pid, options.io_workfiles)
    names = {o.name.upper() for o in fw.blocks} | {b["name"].upper() for b in fw.library}
    io_program.apply(fw, pid, options.io_workfiles, options.alarms, options.alarm_points, options.full_scale)
    for o in fw.blocks:
        if o.source_id in ("io_image", "io_alarm") and o.name.upper() in names:
            fw.checks.append(Check("error", f"点表生成的数据块 {o.name} 与模板中的块重名，请换块名前缀", o.source_id))
    return fw


def parse_values(text: str | None) -> dict[str, Any]:
    if not text:
        return {}
    try:
        data = json.loads(text)
    except ValueError as error:
        raise HTTPException(400, "参数格式无效") from error
    if not isinstance(data, dict):
        raise HTTPException(400, "参数格式无效")
    return data


router = APIRouter(prefix="/api/plc", dependencies=[Depends(plc.ready)])


@router.get("/templates")
def templates_route():
    return {"templates": list_templates()}


@router.get("/templates/{tid}")
def template_route(tid: str):
    return get_template(tid)


@router.post("/templates")
def create_template(body: TemplateBody):
    tid = "u" + secrets.token_hex(5)
    with plc.lock:
        return save_template(tid, Template.model_validate(body.model_dump(exclude={"based_on"})), body.based_on or "blank")


@router.post("/templates/{tid}")
def update_template(tid: str, body: Template):
    if not USER_ID.match(tid):
        raise HTTPException(400, "内置模板不能修改，请先复制为我的模板")
    get_template(tid)
    with plc.lock:
        return save_template(tid, body)


@router.delete("/templates/{tid}")
def delete_template(tid: str):
    if not USER_ID.match(tid):
        raise HTTPException(400, "内置模板不能删除")
    path = user_dir() / f"{tid}.json"
    if not path.is_file():
        raise HTTPException(404, "程序模板不存在或已删除")
    trash = user_dir() / ".trash"
    with plc.lock:
        trash.mkdir(parents=True, exist_ok=True)
        path.replace(trash / f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{tid}.json")
    return {"deleted": tid}


@router.get("/templates/{tid}/preview")
def preview_route(tid: str, platform: PlatformName = "tia", values: str | None = None):
    """Expand a template without writing anything; reading stays open without a licence."""
    return preview(expand(get_template(tid), platform, parse_values(values)))


def project_frameworks(pid: str) -> Path:
    return plc.delivery_dir(pid) / engineering_folders.PROGRAM


def framework_dir(pid: str, record: dict[str, Any]) -> Path | None:
    """Where a generated framework is now. Records keep an absolute path, which a renamed, moved or copied
    project outdates, so only the folder name counts. Output from before 工程 existed is still found."""
    leaf = re.split(r"[\\/]", str(record.get("folder", "")))[-1]
    if not leaf or leaf.endswith((".", " ")) or ":" in leaf:
        raise ValueError("程序框架记录无效")
    current = engineering_folders.existing(plc.store_root(), "PLC", pid)
    for root in ([current / engineering_folders.PROGRAM] if current else []) + [plc.projects_dir() / pid / "frameworks"]:
        if (root / leaf).is_dir():
            return root / leaf
    return None


def frameworks_of(pid: str, data: dict[str, Any]) -> list[dict[str, Any]]:
    found = []
    for record in data.get("frameworks", []):
        try:
            folder = framework_dir(pid, record)
        except ValueError:
            continue
        if folder:
            found.append({**record, "folder": str(folder)})
    return found


@router.get("/projects/{pid}/frameworks")
def list_frameworks(pid: str):
    data = plc.read_project(plc.project_dir(pid))
    return {"frameworks": frameworks_of(pid, data), "platform": data.get("platform", "tia")}


@router.get("/projects/{pid}/frameworks/preview")
def project_preview_route(pid: str, template: str, values: str | None = None, io: str = "", alarms: bool = False,
                          alarm_points: str | None = None, full_scale: int = 27648):
    """Preview for this project's platform, optionally with IO mapping and alarms from its point tables."""
    project = plc.read_project(plc.project_dir(pid))
    try:
        options = IoOptions(io_workfiles=[n for n in io.split(",") if n], alarms=alarms, full_scale=full_scale,
                            alarm_points=None if alarm_points is None else [n for n in alarm_points.split(",") if n])
    except ValueError as error:
        raise HTTPException(400, "IO 映射参数无效") from error
    plc.refuse_smart(project.get("platform", "tia"), "程序框架")
    fw = expand(get_template(template), project.get("platform", "tia"), parse_values(values))
    return preview(with_points(fw, pid, options))


@router.post("/projects/{pid}/frameworks")
def generate_route(pid: str, body: GenerateBody):
    folder = plc.project_dir(pid)
    project = plc.read_project(folder)
    plc.refuse_smart(project.get("platform", "tia"), "程序框架")
    template = get_template(body.template)
    fw = with_points(expand(template, project.get("platform", "tia"), body.values), pid, body)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    result = write(fw, project_frameworks(pid) / f"{stamp}-{safe_file(template['name'])}")
    record = {"template": template["id"], "template_name": template["name"], "platform": fw.platform, "values": fw.values,
              "folder": result["folder"], "files": len(result["files"]), "blocks": len(fw.blocks) + len(fw.library),
              "created_at": plc.now()}
    if fw.io:
        record["io"] = {"workfiles": fw.io["workfiles"] if fw.io["mapping"] else [], "inputs": fw.io["inputs"],
                        "outputs": fw.io["outputs"], "alarms": len(fw.io["alarms"])}
    with plc.lock:
        data = plc.read_project(folder)
        data["frameworks"] = ([record] + data.get("frameworks", []))[:20]
        data["updated_at"] = plc.now()
        plc.write_project(folder, data)
    return {**result, **record, "checks": [c.as_dict() for c in fw.checks]}


@router.post("/projects/{pid}/frameworks/reveal")
def reveal_frameworks(pid: str, folder: str | None = None):
    root = project_frameworks(pid)
    if folder:
        try:
            target = framework_dir(pid, {"folder": folder})
        except ValueError:
            target = None
        if target is None:
            raise HTTPException(404, "生成的框架文件夹不存在")
        return plc.reveal(target)
    return plc.reveal(root)

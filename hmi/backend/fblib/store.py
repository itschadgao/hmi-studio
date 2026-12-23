"""Function block library on disk.

  <root>/index.json                          current version, category, description and tags per block
  <root>/blocks/<name>/<version>/block.json  kind, interfaces, dependencies of that version
  <root>/blocks/<name>/<version>/tia.scl     TIA Portal source (optional)
  <root>/blocks/<name>/<version>/codesys.st  CODESYS source (optional)
  <root>/.trash/<time>/<name>/               deleted blocks

A version is never rewritten, with one exception: a platform the version does not have yet may be
added to it, because that does not change what the other platform's users already exported.
"""
from __future__ import annotations

import json
import re
import shutil
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from .parse import NAME_PATTERN, Block, Failure, detect_platform, parse_text
from .plcopen import parse_plcopen, render_plcopen

SOURCE_FILE = {"tia": "tia.scl", "codesys": "codesys.st"}
CATEGORIES = {
    "motor": "电机控制", "valve": "阀门控制", "analog": "模拟量处理", "pid": "PID 与调节",
    "alarm": "报警与联锁", "algo": "算法与队列", "comm": "通讯", "utils": "工具函数", "types": "数据类型", "data": "数据块",
}
_GUESS = [
    ("types", None), ("motor", r"motor|mtr|pump|pmp|fan|vfd|drive"), ("valve", r"valve|vlv|damper"),
    ("analog", r"analog|scale|ana|ai_|ao_|norm"), ("pid", r"pid|ctrl|loop|regul"), ("alarm", r"alarm|alm|interlock|ilk|fault"),
    ("algo", r"fifo|lifo|queue|stack|sort|kalman|crc"), ("comm", r"comm|modbus|tcp|send|recv|rcv|mqtt|opc"),
]
# Shipped sources with a declaration conflict. A library still holding exactly these gets the corrected ones as a new version.
FAULTY = {
    # Input ManOpen and static manOpen differ only in case, which both platforms ignore.
    "FB_Valve2Pos": {"tia": "47188edc628f6270",
                     "codesys": "36c267f11b2e4b12"},
}
# Built-in blocks of the versions that did not record what they had imported.
STARTERS = ["UDT_Motor", "FB_MotorDol", "FB_Valve2Pos", "FC_AnalogScale", "FB_AlarmLatch", "FB_Totalizer"]
EXTENSIONS = {"tia": {"UDT": ".udt", "DB": ".db"}, "codesys": {}}


class LibraryError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def guess_category(name: str, kind: str) -> str:
    if kind in ("UDT",):
        return "types"
    if kind in ("DB", "GVL"):
        return "data"
    lower = name.lower()
    for category, pattern in _GUESS:
        if pattern and re.search(pattern, lower):
            return category
    return "utils"


def _version_key(version: str) -> tuple[int, ...]:
    return tuple(int(p) for p in re.findall(r"\d+", version)) or (0,)


def next_version(current: str, declared: str, existing: list[str]) -> str:
    if declared and declared not in existing and _version_key(declared) > _version_key(current):
        return declared
    parts = list(_version_key(current)) + [0]
    major, minor = parts[0], parts[1]
    while True:
        minor += 1
        candidate = f"{major}.{minor}"
        if candidate not in existing:
            return candidate


def interface_signature(members: list[dict]) -> list[tuple[str, str]]:
    """What a caller sees: parameter names and directions, case-insensitive, without locals."""
    return [(m["section"], m["name"].lower()) for m in members if m["section"] in ("Input", "Output", "InOut", "Member", "Global")]


@dataclass
class Item:
    """One parsed block in an import, with what committing it would do."""
    id: str
    file: str
    platform: str
    name: str
    kind: str = ""
    status: str = "error"  # new | new_version | new_platform | duplicate | error
    version: str = ""
    previous: str = ""
    message: str = ""
    warnings: list[str] = field(default_factory=list)
    block: Block | None = None

    def view(self) -> dict[str, Any]:
        b = self.block
        return {
            "id": self.id, "file": self.file, "platform": self.platform, "name": self.name, "kind": self.kind,
            "status": self.status, "version": self.version, "previous": self.previous, "message": self.message,
            "warnings": self.warnings, "title": b.title if b else "",
            "inputs": sum(1 for m in b.interface if m.section == "Input") if b else 0,
            "outputs": sum(1 for m in b.interface if m.section == "Output") if b else 0,
        }


class Library:
    def __init__(self, root: Path):
        self.root = root
        self.staged: dict[str, list[Item]] = {}

    # ------------------------------------------------------------ files

    @property
    def index_path(self) -> Path:
        return self.root / "index.json"

    def exists(self) -> bool:
        return self.index_path.is_file()

    def load_index(self) -> dict[str, Any]:
        if not self.index_path.is_file():
            return {"blocks": {}}
        return json.loads(self.index_path.read_text(encoding="utf-8"))

    def save_index(self, index: dict[str, Any]) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        tmp = self.index_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.index_path)

    def key(self, index: dict[str, Any], name: str) -> str | None:
        """Block names are matched case-insensitively, as CODESYS does."""
        lower = name.lower()
        return next((k for k in index["blocks"] if k.lower() == lower), None)

    def version_dir(self, name: str, version: str) -> Path:
        return self.root / "blocks" / name / version

    def read_version(self, name: str, version: str) -> dict[str, Any]:
        path = self.version_dir(name, version) / "block.json"
        if not path.is_file():
            raise LibraryError(f"{name} 没有版本 {version}", 404)
        return json.loads(path.read_text(encoding="utf-8"))

    def versions(self, name: str) -> list[str]:
        folder = self.root / "blocks" / name
        found = [p.name for p in folder.iterdir() if (p / "block.json").is_file()] if folder.is_dir() else []
        return sorted(found, key=_version_key)

    def source(self, name: str, version: str, platform: str) -> str:
        path = self.version_dir(name, version) / SOURCE_FILE[platform]
        return path.read_text(encoding="utf-8") if path.is_file() else ""

    # ------------------------------------------------------------ reading

    def list(self) -> list[dict[str, Any]]:
        index = self.load_index()
        out = []
        for name, meta in sorted(index["blocks"].items(), key=lambda kv: kv[0].lower()):
            try:
                data = self.read_version(name, meta["current"])
            except LibraryError:
                continue
            first = next(iter(data["platforms"].values()), {"interface": []})
            out.append({
                "name": name, "kind": data["kind"], "version": meta["current"], "category": meta.get("category", "utils"),
                "description": meta.get("description", ""), "tags": meta.get("tags", []), "builtin": meta.get("builtin", False),
                "platforms": sorted(data["platforms"]), "title": data.get("title", ""),
                "inputs": sum(1 for m in first["interface"] if m["section"] == "Input"),
                "outputs": sum(1 for m in first["interface"] if m["section"] == "Output"),
                "dependencies": data.get("dependencies", []), "updated_at": meta.get("updated_at", ""),
                "search": " ".join([m["name"] + " " + m.get("comment", "") for p in data["platforms"].values() for m in p["interface"]]),
            })
        return out

    def get(self, name: str, version: str | None = None) -> dict[str, Any]:
        index = self.load_index()
        key = self.key(index, name)
        if key is None:
            raise LibraryError(f"库中没有 {name}", 404)
        meta = index["blocks"][key]
        version = version or meta["current"]
        data = self.read_version(key, version)
        used_by = sorted(n for n, m in index["blocks"].items() if n != key
                         and key in self._safe(n, m["current"]).get("dependencies", []))
        return {
            **data, "name": key, "version": version, "current": meta["current"], "versions": self.versions(key),
            "category": meta.get("category", "utils"), "description": meta.get("description", ""),
            "tags": meta.get("tags", []), "builtin": meta.get("builtin", False), "used_by": used_by,
            "sources": {p: self.source(key, version, p) for p in data["platforms"]},
        }

    def _safe(self, name: str, version: str) -> dict[str, Any]:
        try:
            return self.read_version(name, version)
        except LibraryError:
            return {}

    # ------------------------------------------------------------ import

    def parse_files(self, files: list[dict[str, str]]) -> list[Item]:
        items: list[Item] = []
        for f in files:
            filename, text = f.get("name", ""), f.get("text", "")
            platform_hint = f.get("platform")
            if filename.lower().endswith(".xml") or text.lstrip("﻿ \r\n\t").startswith("<?xml"):
                blocks, failures = parse_plcopen(text)
            else:
                platform = platform_hint if platform_hint in ("tia", "codesys") else detect_platform(filename, text)
                blocks, failures = parse_text(text, platform)  # type: ignore[arg-type]
                for block in blocks:
                    if block.kind == "GVL" and block.name == "GVL":
                        stem = re.sub(r"\W", "_", Path(filename).stem) or "GVL"
                        block.name = stem if NAME_PATTERN.match(stem) else "GVL_" + stem
            for block in blocks:
                items.append(Item(uuid.uuid4().hex[:8], filename, block.platform, block.name, block.kind,
                                  warnings=list(block.warnings), block=block))
            for failure in failures:
                items.append(Item(uuid.uuid4().hex[:8], filename, failure.platform, failure.name, message=failure.message))
        return items

    def plan(self, items: list[Item]) -> list[Item]:
        """Decide each item's fate against the library and the items before it in the same import."""
        index = self.load_index()
        state: dict[str, dict[str, Any]] = {}  # lower name -> {kind, version, versions, platforms: {p: hash}, interface}
        for name, meta in index["blocks"].items():
            data = self._safe(name, meta["current"])
            if data:
                state[name.lower()] = {
                    "name": name, "kind": data["kind"], "version": meta["current"], "versions": self.versions(name),
                    "platforms": {p: v["hash"] for p, v in data["platforms"].items()},
                    "interface": {p: v["interface"] for p, v in data["platforms"].items()},
                    "body_hashes": {v.get("body_hash") for v in data["platforms"].values()},
                }
        seen: set[tuple[str, str]] = set()
        body_owner = {h: s["name"] for s in state.values() for h in s["body_hashes"] if h}
        for item in items:
            block = item.block
            if block is None:
                item.status = "error"
                continue
            if (block.name.lower(), block.platform) in seen:
                item.status, item.message = "error", "同一次导入里重复出现，只保留第一个"
                continue
            seen.add((block.name.lower(), block.platform))
            current = state.get(block.name.lower())
            interface = [m.as_dict() for m in block.interface]
            owner = body_owner.get(block.body_hash())
            if owner and owner.lower() != block.name.lower():
                item.warnings.append(f"源码与库中的 {owner} 相同，只是名称不同")
            if current is None:
                item.status, item.version = "new", block.version or "1.0"
                state[block.name.lower()] = {"name": block.name, "kind": block.kind, "version": item.version, "versions": [item.version],
                                             "platforms": {block.platform: block.hash()}, "interface": {block.platform: interface}, "body_hashes": set()}
                continue
            item.name = current["name"]
            if current["kind"] != block.kind:
                item.status, item.message = "error", f"库中的 {current['name']} 是 {current['kind']}，这里是 {block.kind}"
                continue
            item.previous = current["version"]
            if block.platform not in current["platforms"]:
                item.status, item.version = "new_platform", current["version"]
                for other, members in current["interface"].items():
                    if interface_signature(members) != interface_signature(interface):
                        item.warnings.append(f"接口与 {'博途' if other == 'tia' else 'CODESYS'} 版本不一致，请核对参数")
                current["platforms"][block.platform] = block.hash()
                current["interface"][block.platform] = interface
            elif current["platforms"][block.platform] == block.hash():
                item.status, item.version = "duplicate", current["version"]
            else:
                item.status = "new_version"
                item.version = next_version(current["version"], block.version, current["versions"])
                old = current["interface"].get(block.platform, [])
                if interface_signature(old) != interface_signature(interface):
                    item.warnings.append("接口有变化，已有调用处需要检查")
                current["versions"].append(item.version)
                current["version"] = item.version
                current["platforms"][block.platform] = block.hash()
                current["interface"][block.platform] = interface
        return items

    def stage(self, files: list[dict[str, str]]) -> dict[str, Any]:
        items = self.plan(self.parse_files(files))
        import_id = uuid.uuid4().hex[:12]
        # Only the latest few previews are kept; a stale one is simply parsed again by the client.
        while len(self.staged) >= 8:
            self.staged.pop(next(iter(self.staged)))
        self.staged[import_id] = items
        return {"import_id": import_id, "items": [i.view() for i in items]}

    def commit(self, import_id: str, skip: list[str], builtin: bool = False, catalog: dict[str, Any] | None = None) -> dict[str, Any]:
        items = self.staged.pop(import_id, None)
        if items is None:
            raise LibraryError("导入预览已过期，请重新选择文件", 409)
        chosen = [i for i in items if i.block is not None and i.id not in skip and i.status != "error"]
        # Re-plan against the library as it is now, in case it changed since the preview.
        for item in self.plan(chosen):
            if item.status in ("new", "new_version", "new_platform"):
                self._write(item, builtin, (catalog or {}).get(item.name, {}))
        written = [i for i in chosen if i.status in ("new", "new_version", "new_platform")]
        return {
            "added": sum(1 for i in written if i.status == "new"),
            "versions": sum(1 for i in written if i.status == "new_version"),
            "platforms": sum(1 for i in written if i.status == "new_platform"),
            "skipped": len(items) - len(written),
            "names": sorted({i.name for i in written}),
        }

    def _write(self, item: Item, builtin: bool, catalog: dict[str, Any]) -> None:
        block = item.block
        assert block is not None
        index = self.load_index()
        key = self.key(index, block.name) or block.name
        target = self.version_dir(key, item.version)
        if item.status == "new_platform":
            data = self.read_version(key, item.version)
        elif item.status == "new_version":
            data = self.read_version(key, item.previous)
            target.mkdir(parents=True, exist_ok=True)
            for platform in data["platforms"]:
                if platform != block.platform:
                    shutil.copyfile(self.version_dir(key, item.previous) / SOURCE_FILE[platform], target / SOURCE_FILE[platform])
            data = {**data, "version": item.version, "created_at": now()}
        else:
            data = {"name": key, "kind": block.kind, "version": item.version, "platforms": {}, "created_at": now()}
        target.mkdir(parents=True, exist_ok=True)
        (target / SOURCE_FILE[block.platform]).write_text(block.source, encoding="utf-8", newline="\n")
        data["platforms"] = {**data["platforms"], block.platform: {
            "interface": [m.as_dict() for m in block.interface], "hash": block.hash(), "body_hash": block.body_hash(),
            "declared_version": block.version, "file": item.file, "imported_at": now(),
            "refs": sorted(block.refs), "quoted_refs": sorted(block.quoted_refs), "warnings": item.warnings,
        }}
        data["return_type"] = data.get("return_type") or block.return_type
        data["instance_of"] = data.get("instance_of") or block.instance_of
        data["title"] = data.get("title") or block.title
        (target / "block.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        meta = index["blocks"].get(key, {})
        meta.update({"current": item.version, "updated_at": now()})
        meta.setdefault("category", catalog.get("category") or guess_category(key, block.kind))
        meta.setdefault("description", catalog.get("description") or block.title)
        meta.setdefault("tags", list(catalog.get("tags", [])))
        if builtin:
            meta["builtin"] = True
        index["blocks"][key] = meta
        self.save_index(index)
        self.resolve_dependencies()

    def resolve_dependencies(self) -> None:
        """Dependencies are the references that name another block in the library."""
        index = self.load_index()
        names = {n.lower(): n for n in index["blocks"]}
        for name, meta in index["blocks"].items():
            for version in self.versions(name):
                path = self.version_dir(name, version) / "block.json"
                data = json.loads(path.read_text(encoding="utf-8"))
                refs = {r for p in data["platforms"].values() for r in p.get("refs", [])}
                quoted = {r for p in data["platforms"].values() for r in p.get("quoted_refs", [])}
                deps = sorted({names[r.lower()] for r in refs if r.lower() in names and r.lower() != name.lower()})
                missing = sorted(r for r in quoted if r.lower() not in names and r.lower() != name.lower())
                if data.get("dependencies") != deps or data.get("missing") != missing:
                    data["dependencies"], data["missing"] = deps, missing
                    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    # ------------------------------------------------------------ editing

    def update_meta(self, name: str, category: str | None, description: str | None, tags: list[str] | None, current: str | None) -> dict[str, Any]:
        index = self.load_index()
        key = self.key(index, name)
        if key is None:
            raise LibraryError(f"库中没有 {name}", 404)
        meta = index["blocks"][key]
        if category is not None:
            if category not in CATEGORIES:
                raise LibraryError("分类无效")
            meta["category"] = category
        if description is not None:
            meta["description"] = description.strip()[:500]
        if tags is not None:
            meta["tags"] = sorted({t.strip()[:24] for t in tags if t.strip()})[:12]
        if current is not None:
            if current not in self.versions(key):
                raise LibraryError(f"{key} 没有版本 {current}")
            meta["current"] = current
        meta["updated_at"] = now()
        self.save_index(index)
        return self.get(key)

    def delete(self, name: str) -> dict[str, Any]:
        index = self.load_index()
        key = self.key(index, name)
        if key is None:
            raise LibraryError(f"库中没有 {name}", 404)
        users = self.get(key)["used_by"]
        trash = self.root / ".trash" / datetime.now().strftime("%Y%m%d-%H%M%S")
        trash.mkdir(parents=True, exist_ok=True)
        source = self.root / "blocks" / key
        if source.is_dir():
            shutil.move(str(source), str(trash / key))
        (trash / f"{key}.meta.json").write_text(json.dumps(index["blocks"].pop(key), ensure_ascii=False, indent=2), encoding="utf-8")
        self.save_index(index)
        self.resolve_dependencies()
        return {"deleted": key, "trash": str(trash), "used_by": users}

    # ------------------------------------------------------------ export

    def closure(self, names: list[str], include_dependencies: bool) -> list[str]:
        """Blocks in import order: everything a block needs comes before it."""
        index = self.load_index()
        order: list[str] = []
        visiting: set[str] = set()

        def visit(name: str) -> None:
            key = self.key(index, name)
            if key is None:
                raise LibraryError(f"库中没有 {name}", 404)
            if key in order or key in visiting:
                return
            visiting.add(key)
            if include_dependencies:
                for dep in self.read_version(key, index["blocks"][key]["current"]).get("dependencies", []):
                    visit(dep)
            visiting.discard(key)
            order.append(key)

        for name in names:
            visit(name)
        rank = {"UDT": 0, "GVL": 1, "FC": 2, "FB": 2, "DB": 3}
        # Stable sort keeps dependency order within a kind; TIA wants types before blocks before DBs.
        return sorted(order, key=lambda n: rank.get(self.read_version(n, index["blocks"][n]["current"])["kind"], 2))

    def export(self, names: list[str], platform: str, include_dependencies: bool, folder: Path) -> dict[str, Any]:
        if platform not in SOURCE_FILE:
            raise LibraryError("平台无效")
        if not names:
            raise LibraryError("请选择要导出的块")
        index = self.load_index()
        order = self.closure(names, include_dependencies)
        missing = [n for n in order if platform not in self.read_version(n, index["blocks"][n]["current"])["platforms"]]
        exported = [n for n in order if n not in missing]
        if not exported:
            raise LibraryError(f"所选块都没有{'博途' if platform == 'tia' else 'CODESYS'}源码")
        folder.mkdir(parents=True, exist_ok=True)
        files: list[str] = []
        if platform == "tia":
            for n in exported:
                kind = self.read_version(n, index["blocks"][n]["current"])["kind"]
                path = folder / (n + EXTENSIONS["tia"].get(kind, ".scl"))
                path.write_text("﻿" + self.source(n, index["blocks"][n]["current"], "tia"), encoding="utf-8")
                files.append(str(path))
            guide = folder / "导入顺序.txt"
            guide.write_text(
                "在博途项目树“外部源文件”中按下列顺序添加并“从源生成块”：\n\n"
                + "\n".join(f"{i + 1}. {Path(f).name}" for i, f in enumerate(files)) + "\n", encoding="utf-8")
            files.append(str(guide))
        else:
            blocks: list[Block] = []
            for n in exported:
                parsed, _ = parse_text(self.source(n, index["blocks"][n]["current"], "codesys"), "codesys")
                for block in parsed:
                    block.name = n
                    blocks.append(block)
            first = self.key(index, names[0]) or names[0]
            stem = first if len(names) == 1 else "功能块库"
            path = folder / f"{stem}.xml"
            path.write_text(render_plcopen(blocks, stem), encoding="utf-8")
            files.append(str(path))
        unresolved = sorted({r for n in exported for r in self.read_version(n, index["blocks"][n]["current"]).get("missing", [])})
        return {"folder": str(folder), "files": files, "order": exported, "missing": missing, "unresolved": unresolved}

    # ------------------------------------------------------------ starter blocks

    def seed(self, defaults: Path) -> None:
        """Import the built-in blocks: all of them on first use, later only those added by an update.

        Blocks offered before are never offered again, so a deleted one stays deleted. A block of the user's own
        that has the same name is left as it is.
        """
        if not defaults.is_dir():
            return
        fresh, index = not self.exists(), self.load_index()
        offered = {n.lower() for n in index.get("seeded", [] if fresh else STARTERS)}
        known = offered | {n.lower() for n in index["blocks"]}
        files = [{"name": f.name, "text": f.read_text(encoding="utf-8-sig"), "platform": f.parent.name}
                 for sub in ("tia", "codesys") if (defaults / sub).is_dir() for f in sorted((defaults / sub).iterdir())
                 if f.stem.lower() not in known]
        if files:
            catalog_path = defaults / "catalog.json"
            catalog = json.loads(catalog_path.read_text(encoding="utf-8")).get("blocks", {}) if catalog_path.is_file() else {}
            self.commit(self.stage(files)["import_id"], [], builtin=True, catalog=catalog)
            index = self.load_index()
        self._correct(defaults)
        index = self.load_index()
        names = {f.stem for sub in ("tia", "codesys") if (defaults / sub).is_dir() for f in (defaults / sub).iterdir()}
        seeded = sorted(names | {n for n in index.get("seeded", []) if n not in names})
        if fresh or index.get("seeded") != seeded:
            self.save_index({**index, "seeded": seeded})

    def _correct(self, defaults: Path) -> None:
        """Add the corrected sources of FAULTY blocks as one new version. A block with other versions was already handled."""
        for name, faulty in FAULTY.items():
            meta = self.load_index()["blocks"].get(name)
            data = self._safe(name, meta["current"]) if meta and len(self.versions(name)) == 1 else None
            if not data or {p: v["hash"] for p, v in data["platforms"].items()} != faulty:
                continue
            items = self.plan(self.parse_files([
                {"name": f.name, "text": f.read_text(encoding="utf-8-sig"), "platform": f.parent.name}
                for sub in ("tia", "codesys") for f in sorted((defaults / sub).glob(name + ".*"))]))
            for item in items:
                if item is not items[0]:
                    item.status, item.version = "new_platform", items[0].version
                self._write(item, True, {})


__all__ = ["Library", "LibraryError", "CATEGORIES", "Failure"]

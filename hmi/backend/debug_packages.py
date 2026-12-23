"""Portable, user-selected commissioning data. Only the renderer can write or restore it."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import struct
import tempfile
from datetime import datetime
from typing import Annotated
import zipfile
import zlib

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from . import assemblies, cams, commissioning_review, plc, pm_link, sequences, vsim_scene, vsim_validation, vsims
from .runtime import VERSION

FORMAT = "HMIStudio.DebugPackage"
DIRECTORY = "调试包"
MIB = 1024 * 1024
MAX_PACKAGE = 256 * MIB  # PM snapshot single-file limit
MAX_TOTAL = 512 * MIB
MAX_FILES = 1024
ID = re.compile(r"[0-9a-f]{12}")
FILE = re.compile(r"调试-\d{8}-\d{6}-[0-9a-f]{12}\.zip")
ENTRY = re.compile(r"(?:(?:sequences|assemblies|cams)/[0-9a-f]{12}\.json|"
                   r"vsims/[0-9a-f]{12}/(?:vsim\.json|report\.json|scene\.glb)|assemblies/assets/[0-9a-f]{64}\.glb)")
Short = pm_link.Short
Hash = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Selection(Strict):
    vsimIds: list[Short] = Field(min_length=1, max_length=64)
    assemblyIds: list[Short] = Field(default_factory=list, max_length=128)


class Export(Selection):
    linkId: pm_link.Id
    review: Hash | None = None


class Import(Strict):
    linkId: pm_link.Id
    file: str = Field(pattern=f"^{FILE.pattern}$")
    review: Hash | None = None


class Member(Strict):
    path: str
    size: int = Field(gt=0, le=MAX_TOTAL)
    sha256: Hash


class Manifest(Selection):
    format: str
    version: int
    appVersion: str = Field(max_length=64)
    projectId: pm_link.ProjectId
    workspaceId: pm_link.Id
    createdAt: datetime
    files: list[Member] = Field(min_length=1, max_length=MAX_FILES)


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()


def _hash(data):
    return hashlib.sha256(data).hexdigest()


def _digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _object(data):
    def reject_constant(value):
        raise ValueError("调试数据含无效数值")

    def unique(pairs):
        result = {}
        for key, value in pairs:
            _require(key not in result, "JSON 含重复字段")
            result[key] = value
        return result
    value = json.loads(data, object_pairs_hook=unique, parse_constant=reject_constant)
    _require(isinstance(value, dict), "文件内容应为 JSON 对象")
    return value


def _limit(name):
    if name.endswith("scene.glb"):
        return MAX_PACKAGE
    if name.endswith(".glb") or name.endswith("report.json"):
        return 64 * MIB
    return 8 * MIB


def _entry(root, name):
    _require(ENTRY.fullmatch(name), "调试包中存在不支持的文件名")
    return pm_link._plain(root / name)


def _read_member(archive, info, out, limit):
    count = 0
    sha = hashlib.sha256()
    with archive.open(info) as stream:
        while chunk := stream.read(1024 * 1024):
            count += len(chunk)
            _require(count <= limit, "解包后文件超出上限")
            sha.update(chunk)
            out.write(chunk)
    _require(count == info.file_size, "调试包成员长度不符")
    return sha.hexdigest()


def unpack(package, stage, link):
    _require(package.is_file() and package.stat().st_size <= MAX_PACKAGE, "找不到调试包或包超过 256 MiB")
    with zipfile.ZipFile(package) as archive:
        infos = archive.infolist()
        _require(1 < len(infos) <= MAX_FILES + 1, "调试包文件数量异常")
        actual = {}
        for item in infos:
            name = item.filename
            _require(name == item.orig_filename and name not in actual and
                     (name == "manifest.json" or ENTRY.fullmatch(name)), "调试包含重复或不允许的路径")
            _require(stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG) and not item.flag_bits & 1 and
                     item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED), "不支持链接、加密或该压缩格式")
            actual[name] = item
        info = actual.pop("manifest.json", None)
        _require(info and 0 < info.file_size <= MIB, "调试包清单缺失或过大")
        with archive.open(info) as stream:
            raw = stream.read(MIB + 1)
        _require(len(raw) == info.file_size, "调试包清单长度不符")
        manifest = Manifest.model_validate(_object(raw))
        _require(manifest.format == FORMAT and manifest.version == 1, "不支持此调试包格式或版本")
        _require(manifest.workspaceId == link.workspaceId and manifest.projectId == link.projectId,
                 "包与当前客户工程或工作区不匹配，请先打开对应 PM 工程")
        _require(len(manifest.files) == len(actual) and {m.path for m in manifest.files} == set(actual),
                 "清单与文件数量或路径不一致")
        _require(sum(m.size for m in manifest.files) <= MAX_TOTAL, "展开后超过 512 MiB，请将仿真分批导出")
        for m in manifest.files:
            dest = _entry(stage, m.path)
            item = actual[m.path]
            _require(item.file_size == m.size <= _limit(m.path), "文件尺寸异常：" + m.path)
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as out:
                _require(_read_member(archive, item, out, m.size) == m.sha256, "SHA-256 校验失败：" + m.path)
    return manifest


def _cam_refs(record):
    for device in record.get("devices", []):
        coupling = device.get("params", {}).get("coupling", {})
        if device.get("kind") == "follower" and coupling.get("mode") == "cam" and coupling.get("cam"):
            yield coupling["cam"]


class Contents:
    """Walk the same dependency graph on export and after extraction; never enumerate unrelated libraries."""

    def __init__(self, root, *, legacy_cam_root=None):
        self.legacy_cam_root = legacy_cam_root
        self.root = root
        self.files = {}
        self.objects = {}
        self.items = []
        self.notes = []
        self.total = 0

    def source(self, name):
        path = _entry(self.root, name)
        if self.legacy_cam_root is not None and name.startswith("cams/") and not path.exists():
            return _entry(self.legacy_cam_root, name)
        return path

    def include_cam(self, cid):
        return bool(ID.fullmatch(cid)) and self.source(f"cams/{cid}.json").is_file()

    def add(self, name):
        path = self.source(name)
        if name not in self.files:
            _require(path.is_file(), "缺少依赖：" + name)
            size = path.stat().st_size
            self.total += size
            _require(0 < size <= _limit(name), "文件为空或过大：" + name)
            _require(self.total <= MAX_TOTAL and len(self.files) < MAX_FILES, "总量超过 512 MiB 或文件超过 1024 个，请分批导出")
            self.files[name] = Member(path=name, size=size, sha256=_digest(path))
        return path

    def obj(self, name):
        if name not in self.objects:
            raw = self.add(name).read_bytes()
            _require(_hash(raw) == self.files[name].sha256, "文件在读取时发生变化，请重新检查")
            self.objects[name] = _object(raw)
        return self.objects[name]

    def library(self, kind, ident, model):
        _require(isinstance(ident, str) and ID.fullmatch(ident), "关联对象编号无效")
        name = f"{kind}/{ident}.json"
        if name in self.objects:
            return self.objects[name]
        data = self.obj(name)
        _require(data.get("id") == ident, "对象编号与文件名不一致：" + name)
        model.model_validate(data)
        revision = data.get("revision") if kind == "assemblies" else data.get("updated_at")
        _require(isinstance(revision, str) and revision, "缺少对象版本：" + name)
        self.items.append(dict(kind=kind, id=ident, name=data["name"], revision=revision))
        if kind == "assemblies":
            for part in data["parts"]:
                if asset := part.get("asset"):
                    member = "assemblies/assets/" + asset + ".glb"
                    if member not in self.files:
                        path = self.add(member)
                        _require(self.files[member].sha256 == asset, "自定义模型内容与编号不符")
                        _require(vsim_scene.inspect_scene(path)["triangles"], "自定义模型中没有可用网格")
        return data

    def simulation(self, vid):
        name = f"vsims/{vid}/"
        conf = self.obj(name + "vsim.json")
        _require(conf.get("id") == vid and isinstance(conf.get("updatedAt"), str) and conf["updatedAt"], "仿真编号或修订无效")
        seq = self.library("sequences", conf["sequenceId"], sequences.Sequence)
        model = vsim_validation.VSim.model_validate(conf)
        checks = vsim_validation.check(model, seq)
        if checks["errors"]:
            issue = next(i for i in checks["issues"] if i["level"] == "error")
            raise ValueError(f"{conf['name']} 无法运行：{issue['text']}")
        scene = conf["scene"]
        origin = (scene.get("spatial") or {}).get("origin")
        if scene.get("file"):
            info = vsim_scene.inspect_scene(self.add(name + "scene.glb"))
            nodes = {node["name"] for node in info["nodes"]}
            _require(all(row["node"] in nodes for row in scene["bindings"]), "场景中找不到绑定节点")
            _require((info.get("spatial") or {}) == (scene.get("spatial") or {}), "GLB 与已保存空间传感器或刚体定义不符")
            _require(not scene.get("zones") or scene["zones"] == info["zones"], "GLB 干涉区域与配置不符")
            if info.get("assemblyId"):
                _require(not origin or origin == info["assemblyId"], "3D 场景引用不一致")
                origin = info["assemblyId"]
            if not origin:
                self.notes.append(conf["name"] + " 的 GLB 没有来源编号。如需继续编辑，请另选对应的 3D 场景。")
        else:
            _require(not (origin or scene.get("bindings") or scene.get("spatial") or scene.get("zones")), "三维配置缺少已应用场景")
        if origin and ID.fullmatch(origin):
            self.library("assemblies", origin, assemblies.Assembly)
            self.notes.append(conf["name"] + " 同时包含已应用场景和最新保存的场景，两者可能不同。")
        for cam in _cam_refs(conf):
            cid = cam["id"]
            if self.include_cam(cid):
                current = self.library("cams", cid, cams.CamProfile)
                if cams.CamProfile.model_validate(current) != cams.CamProfile.model_validate(cam["profile"]):
                    self.notes.append(cam["name"] + " 的库版本与试验不同，仿真继续使用内置曲线快照。")
            else:
                self.notes.append(cam["name"] + " 使用仿真自带的凸轮快照，未包含独立曲线。")
        state = "missing"
        report_file = name + "report.json"
        if _entry(self.root, report_file).is_file():
            report = self.obj(report_file)
            vsims.Report.model_validate(report)
            state = commissioning_review.report_review(report, conf, seq)["state"]
        self.items.append(dict(kind="vsims", id=vid, name=conf["name"], revision=conf["updatedAt"],
                               report=state, scene=bool(scene.get("file")), sensors=len((scene.get("spatial") or {}).get("probes", []))))

    def inspect(self, selection):
        _require(len(set(selection.vsimIds)) == len(selection.vsimIds) and
                 len(set(selection.assemblyIds)) == len(selection.assemblyIds), "请勿重复选择对象")
        for vid in selection.vsimIds:
            self.simulation(vid)
        for aid in selection.assemblyIds:
            self.library("assemblies", aid, assemblies.Assembly)
        return self

def _destination(kind, ident):
    return pm_link._plain(plc.automation_path(kind) / (ident if kind == "vsims" else ident + ".json"))


def _preview(data, link, archive_hash=None):
    for row in data.items:
        if archive_hash:
            row["copy"] = os.path.lexists(_destination(row["kind"], row["id"]))
    shared = []
    for name, member in data.files.items():
        if name.startswith("assemblies/assets/") and archive_hash:
            target = _entry(plc.automation_path(), name)
            if target.exists():
                _require(target.is_file() and _digest(target) == member.sha256, "已有同编号模型校验不符，停止恢复")
                shared.append(name)
    members = [f.model_dump() for f in sorted(data.files.values(), key=lambda f: f.path)]
    token = _hash(_json([link.model_dump(), members, data.items, shared, archive_hash]))
    return {"items": data.items, "files": len(data.files), "size": data.total, "notes": data.notes,
            "models": sum(n.startswith("assemblies/assets/") for n in data.files),
            "reuse": len(shared), "review": token, "checksum": archive_hash}


def _verify_review(token, preview):
    if not secrets.compare_digest(token, preview["review"]):
        raise HTTPException(409, "文件、关联或冲突情况已变化，请重新核对")


def _pack(data, body, link, folder):
    manifest = Manifest(version=1, format=FORMAT, appVersion=VERSION, projectId=link.projectId,
                        workspaceId=link.workspaceId, createdAt=datetime.now().astimezone(),
                        vsimIds=body.vsimIds, assemblyIds=body.assemblyIds, files=list(data.files.values()))
    directory = pm_link._plain(folder / DIRECTORY)
    directory.mkdir(exist_ok=True)
    name = datetime.now().strftime("调试-%Y%m%d-%H%M%S-") + secrets.token_hex(6) + ".zip"
    with tempfile.TemporaryDirectory(dir=directory, prefix=".export-") as tmp:
        staged = Path(tmp) / name
        with zipfile.ZipFile(staged, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=5) as archive:
            archive.writestr("manifest.json", _json(manifest.model_dump(mode="json")))
            for key, meta in data.files.items():
                with data.source(key).open("rb") as src, archive.open(key, "w") as out:
                    sha = hashlib.sha256()
                    while block := src.read(MIB):
                        sha.update(block)
                        out.write(block)
                    _require(sha.hexdigest() == meta.sha256, "导出期间内容已改变，请重新核对")
        size = staged.stat().st_size
        _require(size <= MAX_PACKAGE, "调试包超过 PM 单个文件 256 MiB 上限，请分批导出")
        with zipfile.ZipFile(staged) as archive:
            _require(archive.testzip() is None, "压缩文件校验失败")
        checksum = _digest(staged)
        target = directory / name
        _require(not os.path.lexists(target), "存在同名调试包，请重试")
        staged.rename(target)
    return {"file": name, "packedSize": size, "checksum": checksum}


def _relink_scene(path, designs):
    # Update just the editable design reference. Leave binary geometry and textures unchanged.
    if not any(a != b for a, b in designs.items()):
        return
    with path.open("rb") as src:
        header = src.read(20)
        length = struct.unpack_from("<I", header, 12)[0]
        gltf = _object(src.read(length))
        scenes = gltf.get("scenes", [])
        index = gltf.get("scene", 0)
        if not vsim_scene._index(index, scenes):
            return
        extras = vsim_scene._extras(scenes[index])
        changed = False
        for record, key in ((extras, "studioAssembly"), (extras.get("studioSpatial") or {}, "origin")):
            old = record.get(key)
            if isinstance(old, str) and old in designs and designs[old] != old:
                record[key] = designs[old]
                changed = True
        if not changed:
            return
        payload = json.dumps(gltf, allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
        payload += b" " * (-len(payload) % 4)
        total = path.stat().st_size - length + len(payload)
        scratch = path.with_suffix(".new")
        with scratch.open("xb") as out:
            out.write(struct.pack("<4sIII4s", b"glTF", 2, total, len(payload), b"JSON"))
            out.write(payload)
            shutil.copyfileobj(src, out)
    scratch.replace(path)
    vsim_scene.inspect_scene(path)


def _prepare(data):
    mapping = {kind: {} for kind in ("vsims", "sequences", "assemblies", "cams")}
    reserved = {r["id"] for r in data.items}
    for row in data.items:
        kind, old = row["kind"], row["id"]
        ident = old
        if row["copy"]:
            while ident in reserved or os.path.lexists(_destination(kind, ident)):
                ident = secrets.token_hex(6)
            reserved.add(ident)
        mapping.setdefault(kind, {})[old] = ident
        row["restoredId"] = ident
    for row in data.items:
        kind, old = row["kind"], row["id"]
        filename = f"vsims/{old}/vsim.json" if kind == "vsims" else f"{kind}/{old}.json"
        obj = data.objects[filename]
        original = _json(obj)
        if old != row["restoredId"]:
            obj["id"] = row["restoredId"]
            obj["name"] = obj["name"][:52] + "（副本 " + obj["id"][:5] + "）"
        if kind == "vsims":
            seq = obj["sequenceId"]
            obj["sequenceId"] = mapping["sequences"][seq]
            for c in _cam_refs(obj):
                if c["id"] in mapping["cams"]:
                    c["id"] = mapping["cams"][c["id"]]
            spatial = obj["scene"].get("spatial") or {}
            origin = spatial.get("origin")
            if origin in mapping["assemblies"]:
                spatial["origin"] = mapping["assemblies"][origin]
            if obj["scene"].get("file"):
                _relink_scene(data.root / f"vsims/{old}/scene.glb", mapping["assemblies"])
            report_file = f"vsims/{old}/report.json"
            report = data.objects.get(report_file)
            if report and report["sequenceId"] == seq and obj["sequenceId"] != seq:
                report["sequenceId"] = obj["sequenceId"]
                (data.root / report_file).write_bytes(_json(report))
        updated = _json(obj)
        if updated != original:
            (data.root / filename).write_bytes(updated)
    return mapping


def _publish(data, mapping):
    # Staging and final library live on the same volume. Publish assets before their owners.
    created, folders = [], []
    try:
        for name in sorted(data.files):
            if name.startswith("assemblies/assets/"):
                dest = _entry(plc.automation_path(), name)
                if dest.exists():
                    _require(_digest(dest) == data.files[name].sha256, "模型内容已变化，停止恢复")
                    continue
            else:
                kind, old = name.split("/")[:2]
                if kind == "vsims":
                    continue
                dest = _destination(kind, mapping[kind][old[:-5]])
            dest.parent.mkdir(parents=True, exist_ok=True)
            with (data.root / name).open("rb") as src, dest.open("xb") as out:
                created.append(dest)
                shutil.copyfileobj(src, out)
        for old, ident in mapping["vsims"].items():
            dest = _destination("vsims", ident)
            dest.mkdir(parents=True, exist_ok=False)
            folders.append(dest)
            for filename in ("scene.glb", "report.json", "vsim.json"):
                source = data.root / "vsims" / old / filename
                if source.exists():
                    target = dest / filename
                    with source.open("rb") as src, target.open("xb") as out:
                        created.append(target)
                        shutil.copyfileobj(src, out)
    except Exception:
        for path in reversed(created):
            path.unlink(missing_ok=True)
        for folder in reversed(folders):
            folder.rmdir()
        raise


def _validate_context(catalog, wid, expected):
    folder, link, _ = pm_link._resolve(catalog, wid)
    if link.linkId != expected or plc.store_root() != folder / pm_link.DIRECTORY:
        raise HTTPException(409, "工作区或 PM 关联已变化，请重新打开调试包")
    return folder, link


def _restore(catalog, wid, body, folder, link):
    package = pm_link._plain(folder / DIRECTORY / body.file)
    plc.automation_path().mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=plc.automation_path(), prefix=".restore-") as tmp:
        stage = Path(tmp)
        manifest = unpack(package, stage, link)
        data = Contents(stage).inspect(manifest)
        _require(set(data.files) == {m.path for m in manifest.files}, "调试包包含与所选仿真无关的文件")
        result = _preview(data, link, _digest(package))
        result.update(createdAt=manifest.createdAt, appVersion=manifest.appVersion)
        if manifest.appVersion != VERSION:
            result["notes"].append("调试包来自不同软件版本，请在导入后重新验证行为。")
        if body.review:
            _verify_review(body.review, result)
            mapping = _prepare(data)
            _validate_context(catalog, wid, link.linkId)
            _publish(data, mapping)
            result.update(restored=True, vsimIds=[mapping["vsims"][vid] for vid in manifest.vsimIds])
        return result


def create_router(catalog):
    router = APIRouter(prefix="/api/plc/debug-packages")

    @router.get("")
    def inventory(workspaceId: pm_link.Id, request: Request):
        assemblies.window(request)
        folder, link, project = pm_link._resolve(catalog, workspaceId)
        directory = pm_link._plain(folder / DIRECTORY)
        packages = []
        if directory.is_dir():
            for path in sorted(directory.glob("*.zip"), reverse=True):
                if FILE.fullmatch(path.name) and pm_link._plain(path).is_file():
                    packages.append({"file": path.name, "size": path.stat().st_size})
        return {"project": project, "linkId": link.linkId, "folder": str(directory), "packages": packages,
                "assemblies": assemblies.list_assemblies()["items"]}

    @router.post("/reveal")
    def reveal_directory(workspaceId: pm_link.Id, request: Request):
        assemblies.window(request)
        folder, _, _ = pm_link._resolve(catalog, workspaceId)
        directory = pm_link._plain(folder / DIRECTORY)
        if not directory.is_dir():
            raise HTTPException(404, "尚无调试包目录")
        return plc.reveal(directory)

    @router.post("/export")
    def export_package(workspaceId: pm_link.Id, body: Export, request: Request):
        assemblies.window(request)
        with plc.lock:
            folder, link = _validate_context(catalog, workspaceId, body.linkId)
            try:
                data = Contents(plc.automation_path(), legacy_cam_root=plc.PLC_ROOT).inspect(body)
                result = _preview(data, link)
                if body.review:
                    _verify_review(body.review, result)
                    _validate_context(catalog, workspaceId, body.linkId)
                    result.update(_pack(data, body, link, folder))
                return result
            except (ValueError, TypeError, AttributeError, LookupError, OSError, zipfile.BadZipFile, RecursionError, OverflowError) as exc:
                _invalid(exc)

    @router.post("/import")
    def import_package(workspaceId: pm_link.Id, body: Import, request: Request):
        assemblies.window(request)
        with plc.lock:
            folder, link = _validate_context(catalog, workspaceId, body.linkId)
            try:
                return _restore(catalog, workspaceId, body, folder, link)
            except (ValueError, TypeError, AttributeError, LookupError, OSError, zipfile.BadZipFile, zipfile.LargeZipFile,
                    EOFError, zlib.error, RuntimeError, NotImplementedError, RecursionError, OverflowError) as exc:
                _invalid(exc)

    return router


def _invalid(exc):
    if isinstance(exc, ValidationError):
        detail = "配置校验失败：" + ".".join(map(str, exc.errors()[0]["loc"]))
    elif isinstance(exc, ValueError):
        detail = str(exc)[:256]
    else:
        detail = "文件损坏、缺失或不可读，请检查源文件和剩余磁盘空间。"
    raise HTTPException(422, detail) from exc

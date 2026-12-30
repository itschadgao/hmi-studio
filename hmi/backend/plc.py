"""PLC projects and their IO point tables (point table functions merged from PLC Studio).

A workspace holds PLC projects next to its HMI projects:
  <workspace data>/plc-projects/<id>/project.json        name, platform, CPU, address
  <workspace data>/plc-projects/<id>/work/*.points.json  point workfiles
  <workspace data>/plc-projects/<id>/work/sources/       uploaded Excel / CSV point tables
  <project>/工程/PLC/<name>/变量表/<stem>/                exports of one workfile (see engineering_folders)
  <workspace data>/plc-projects/.trash/                  deleted projects

Knowledge shared by every project stays in the app data directory (<data>/plc):
  rules/naming.md   naming rules and the term dictionary (seeded from hmi/plc_defaults)
  profiles/         saved column mappings
  library/          function block library
"""
from __future__ import annotations

import glob
import json
import os
import re
import shutil
import subprocess
import threading
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from . import engineering_folders
from .runtime import DATA_ROOT

PLC_ROOT = DATA_ROOT / "plc"
PROJECTS = "plc-projects"
RULES = "rules/naming.md"
SUFFIX = ".points.json"
SOURCE_TYPES = (".xlsx", ".xlsm", ".xls", ".csv")
MAX_UPLOAD = 20 * 1024 * 1024
PROJECT_ID = re.compile(r"^[a-f0-9]{12}$")
LEGACY_NAME = "已有点表"
# The kernel is plain functions over files; one writer at a time keeps workfiles consistent.
lock = threading.Lock()


def _local_root() -> Path:
    return DATA_ROOT


# The data folder of the workspace this request is for; app.py points it at the active workspace.
store_root: Callable[[], Path] = _local_root


# Bind the project to this request, including its worker threads. Never change the
# kernel's process-wide library directory when switching between customers.
_automation = ContextVar[Path | None]("automation_root", default=None)


@contextmanager
def automation_scope(store: Path | None):
    token = _automation.set(store / "plc" if store is not None else None)
    try:
        yield
    finally:
        _automation.reset(token)


def automation_path(*parts: str) -> Path:
    root = _automation.get()
    return automation_file((root or PLC_ROOT).joinpath(*parts))


def automation_file(path: Path) -> Path:
    if _automation.get() is None:
        return path
    from .pm_link import _plain
    return _plain(path)


def configure(root: Path) -> None:
    """Point the kernel at the HMI Studio data directory and seed the default naming rules once."""
    os.environ["PLC_STUDIO_DATA"] = str(root)
    os.environ["PLC_STUDIO_WORK"] = str(root / "work")
    from plc_kernel.paths import get_project_root
    defaults = get_project_root() / "rules"
    target = root / "rules"
    if not (target / "naming.md").is_file() and defaults.is_dir():
        shutil.copytree(defaults, target, dirs_exist_ok=True)
    (root / "profiles").mkdir(parents=True, exist_ok=True)


from plc_kernel import api  # noqa: E402  (paths are read from the environment at call time)
from plc_kernel.errors import KernelError  # noqa: E402

_configured: Path | None = None


def ready() -> None:
    """Configure the kernel on first use, so importing the app never touches the data directory."""
    global _configured
    if _configured != PLC_ROOT:
        configure(PLC_ROOT)
        _configured = PLC_ROOT


@contextmanager
def scoped(work: Path):
    """Hold the kernel lock with its work directory set to one PLC project."""
    with lock:
        os.environ["PLC_STUDIO_WORK"] = str(work)
        work.mkdir(parents=True, exist_ok=True)
        try:
            yield
        except KernelError as error:
            raise HTTPException(400, error.message) from error


def kernel(work: Path, function, *args, **kwargs):
    with scoped(work):
        return function(*args, **kwargs)


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def reveal(path: Path) -> dict[str, bool]:
    path.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        subprocess.Popen(["explorer.exe", str(path.resolve())])
    return {"ok": True}


# ---------------------------------------------------------------- PLC projects


def projects_dir() -> Path:
    return store_root() / PROJECTS


def project_dir(pid: str) -> Path:
    if not PROJECT_ID.match(pid):
        raise HTTPException(400, "PLC 工程编号无效")
    folder = projects_dir() / pid
    if not (folder / "project.json").is_file():
        raise HTTPException(404, "PLC 工程不存在或已删除")
    return folder


def delivery_dir(pid: str) -> Path:
    """The visible folder of a project: what the engineer hands to the customer."""
    data = read_project(project_dir(pid))
    try:
        return engineering_folders.ensure(store_root(), "PLC", pid, data["name"])
    except (OSError, ValueError) as error:
        raise HTTPException(409, f"无法准备工程文件夹：{error}") from error


def tables_dir(pid: str, name: str) -> Path:
    return delivery_dir(pid) / engineering_folders.TABLES / name[: -len(SUFFIX)]


def read_project(folder: Path) -> dict[str, Any]:
    return json.loads((folder / "project.json").read_text(encoding="utf-8"))


def write_project(folder: Path, data: dict[str, Any]) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    tmp = folder / "project.json.tmp"
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(folder / "project.json")


def summarize(folder: Path) -> dict[str, Any]:
    data = read_project(folder)
    work = folder / "work"
    files = current_workfiles(work)["workfiles"] if work.is_dir() else []
    return {**data, "workfiles": len(files), "points": sum(f["points_count"] for f in files),
            "pending": sum(f["pending_count"] for f in files), "errors": sum(f["error_count"] for f in files)}


def linked_hmi_projects(pid: str) -> list[dict[str, str]]:
    """HMI projects in the same workspace that take variables from this PLC project."""
    found = []
    for folder in ("projects", "weintek-projects"):
        for path in sorted((store_root() / folder).glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if pid in data.get("plcProjects", []):
                found.append({"id": data.get("id", path.stem), "name": data.get("name", path.stem)})
    return found


def new_project(values: dict[str, Any]) -> Path:
    pid = uuid.uuid4().hex[:12]
    folder = projects_dir() / pid
    write_project(folder, {"id": pid, **values, "created_at": now(), "updated_at": now()})
    (folder / "work").mkdir(parents=True, exist_ok=True)
    engineering_folders.attempt(store_root(), "PLC", pid, values["name"])
    return folder


def migrate_legacy() -> None:
    """Point tables made before PLC projects existed lived in <data>/plc/work; copy them into a project once.

    Only the local workspace takes them, and the originals stay where they were.
    """
    legacy = PLC_ROOT / "work"
    marker = legacy / ".migrated"
    if store_root().resolve() != DATA_ROOT.resolve() or marker.exists() or not any(legacy.glob("*" + SUFFIX)):
        return
    folder = new_project({"name": LEGACY_NAME, "platform": "tia", "platform_version": "", "cpu": "", "address": "",
                          "station": "", "description": "升级前的 IO 点表，从数据目录 plc\\work 复制而来。"})
    shutil.copytree(legacy, folder / "work", dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns(".trash", "library-exports", ".migrated"))
    marker.write_text(folder.name, encoding="utf-8")


Platform = Literal["tia", "codesys", "s7_200_smart"]
SMART = "s7_200_smart"
SMART_LIMIT = "S7-200 SMART 不支持 SCL 和 ST，不能使用{}。请在 STEP 7-Micro/WIN SMART 中编写程序。"


def refuse_smart(platform: str, feature: str) -> None:
    if platform == SMART:
        raise HTTPException(409, SMART_LIMIT.format(feature))


class ProjectBody(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    platform: Platform
    platform_version: str = Field(default="", max_length=32)
    cpu: str = Field(default="", max_length=64)
    address: str = Field(default="", max_length=64)
    station: str = Field(default="", max_length=64)
    description: str = Field(default="", max_length=500)


class ProjectPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    platform: Platform | None = None
    platform_version: str | None = Field(default=None, max_length=32)
    cpu: str | None = Field(default=None, max_length=64)
    address: str | None = Field(default=None, max_length=64)
    station: str | None = Field(default=None, max_length=64)
    description: str | None = Field(default=None, max_length=500)


# ---------------------------------------------------------------- point tables


def work_dir(pid: str) -> Path:
    return project_dir(pid) / "work"


def workfile_path(pid: str, name: str) -> Path:
    if not name.endswith(SUFFIX) or "/" in name or "\\" in name or name.startswith("."):
        raise HTTPException(400, "点表名称无效")
    path = work_dir(pid) / name
    if not path.is_file():
        raise HTTPException(404, "点表不存在或已删除")
    return path


def current_workfiles(work: Path) -> dict[str, Any]:
    """Tables directly in the work folder. The kernel also scans one level down, where replaced versions are archived."""
    listed = kernel(work, api.list_workfiles, str(work))
    top = work.resolve()
    return {**listed, **{key: [f for f in listed.get(key, []) if Path(f["path"]).parent == top] for key in ("workfiles", "corrupted")}}


def safe_stem(name: str) -> str:
    stem = re.sub(r'[\\/:*?"<>|\s]+', "_", Path(name).stem).strip("._") or "points"
    return stem[:80]


def unique_workfile(work: Path, stem: str) -> Path:
    path, n = work / f"{stem}{SUFFIX}", 2
    while path.exists():
        path, n = work / f"{stem}-{n}{SUFFIX}", n + 1
    return path


class PipelineBody(BaseModel):
    source: str
    mapping: dict[str, Any]
    # A new version of an existing point table: the old one moves to work/history and its manual names carry over.
    replace: str | None = None


class NameItem(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,32}$")
    name: str = Field(min_length=1, max_length=64)
    status: Literal["manual", "confirmed"] = "manual"


class NamesBody(BaseModel):
    names: list[NameItem] = Field(max_length=5000)


class Term(BaseModel):
    zh: str = Field(min_length=1, max_length=64)
    en: str = Field(min_length=1, max_length=64)
    abbr: str = Field(min_length=1, max_length=32)
    category: str = ""


class TermsBody(BaseModel):
    terms: list[Term] = Field(min_length=1, max_length=500)


class ExportBody(BaseModel):
    formats: list[Literal["tia", "codesys", "s7_200_smart", "organized"]] = Field(min_length=1)
    force: bool = False


router = APIRouter(prefix="/api/plc", dependencies=[Depends(ready)])


@router.get("/projects")
def list_projects():
    with lock:
        migrate_legacy()
    root = projects_dir()
    folders = sorted((p for p in root.iterdir() if (p / "project.json").is_file()), key=lambda p: p.name) if root.is_dir() else []
    projects = [summarize(folder) for folder in folders]
    return {"projects": sorted(projects, key=lambda p: p.get("updated_at", ""), reverse=True)}


@router.post("/projects")
def create_project(body: ProjectBody):
    with lock:
        folder = new_project(body.model_dump())
    return summarize(folder)


@router.get("/projects/{pid}")
def get_project(pid: str):
    return {**summarize(project_dir(pid)), "hmi_projects": linked_hmi_projects(pid)}


@router.post("/projects/{pid}")
def update_project(pid: str, body: ProjectPatch):
    folder = project_dir(pid)
    with lock:
        data = read_project(folder)
        data.update({k: v.strip() if isinstance(v, str) else v for k, v in body.model_dump(exclude_none=True).items()})
        data["updated_at"] = now()
        write_project(folder, data)
        engineering_folders.attempt(store_root(), "PLC", pid, data["name"])
    return get_project(pid)


@router.delete("/projects/{pid}")
def delete_project(pid: str):
    folder = project_dir(pid)
    trash = projects_dir() / ".trash" / f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{pid}"
    with lock:
        trash.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(folder), str(trash))
        engineering_folders.forget(store_root(), "PLC", pid)
    return {"deleted": pid, "trash": str(trash)}


@router.post("/projects/{pid}/reveal")
def reveal_project(pid: str):
    return reveal(delivery_dir(pid))


@router.get("/projects/{pid}/workfiles")
def list_workfiles(pid: str):
    return current_workfiles(work_dir(pid))


@router.get("/projects/{pid}/workfiles/{name}")
def get_workfile(pid: str, name: str):
    return kernel(work_dir(pid), api.get_workfile, str(workfile_path(pid, name)))


@router.delete("/projects/{pid}/workfiles/{name}")
def delete_workfile(pid: str, name: str):
    workfile_path(pid, name)
    work = work_dir(pid)
    return kernel(work, api.delete_workfile, name, str(work))


@router.post("/projects/{pid}/sources")
async def upload_source(pid: str, request: Request, name: str):
    """Store an uploaded point table and return its structure with a suggested column mapping."""
    work = work_dir(pid)
    if Path(name).suffix.lower() not in SOURCE_TYPES:
        raise HTTPException(400, "请选择 Excel（.xlsx / .xls）或 CSV 点表")
    body = await request.body()
    if not body:
        raise HTTPException(400, "文件是空的")
    if len(body) > MAX_UPLOAD:
        raise HTTPException(413, "点表文件超过 20 MB")
    sources = work / "sources"
    sources.mkdir(parents=True, exist_ok=True)
    target = sources / (safe_stem(name) + Path(name).suffix.lower())
    target.write_bytes(body)
    inspection = kernel(work, api.inspect_workbook, str(target))
    mapping = kernel(work, api.suggest_mapping, inspection=inspection)
    return {"source": target.name, "filename": name, "inspection": inspection, "mapping": mapping}


def touch(pid: str) -> None:
    """A changed point table changes the project."""
    folder = projects_dir() / pid
    data = read_project(folder)
    data["updated_at"] = now()
    write_project(folder, data)


def first_point(work: Path, previous: Path | None) -> int:
    """Number the points on from the project's other tables, so that an ID names one point. A new version keeps its range."""
    def numbers(path):
        try:
            points = json.loads(path.read_text(encoding="utf-8")).get("points", [])
        except (OSError, ValueError, AttributeError):
            return []
        return [int(p["id"][1:]) for p in points if re.fullmatch(r"P[0-9]{1,9}", str(p.get("id")))]
    if previous:
        return min(numbers(previous), default=1)
    return max((n for path in work.glob("*" + SUFFIX) for n in numbers(path)), default=0) + 1


@router.post("/projects/{pid}/workfiles")
def create_workfile(pid: str, body: PipelineBody):
    """Read points with the confirmed mapping, then organize, name and validate them."""
    work = work_dir(pid)
    sources = work / "sources"
    source = sources / body.source
    if source.parent != sources or not source.is_file():
        raise HTTPException(400, "请重新选择点表文件")
    previous = workfile_path(pid, body.replace) if body.replace else None
    target = unique_workfile(work, safe_stem(body.source))
    kept = 0
    try:
        with scoped(work):
            loaded = api.load_points(str(source), mapping=body.mapping, out_workfile=str(target), rules_path=RULES,
                                     first_id=first_point(work, previous))
            api.organize(str(target), rules_path=RULES)
            named = api.name_points(str(target), rules_path=RULES)
            if previous:
                kept = carry_names(previous, target)
                if kept:
                    named = {**named, "pending_count": sum(1 for p in json.loads(target.read_text(encoding="utf-8"))["points"]
                                                           if p.get("name_status") == "pending" and not p.get("spare"))}
                archived = archive_workfile(previous)
                target = target.replace(previous)
            checked = api.validate(str(target), rules_path=RULES)
            touch(pid)
    except HTTPException:
        target.unlink(missing_ok=True)
        raise
    result = {"workfile": target.name, "points": loaded["points_count"], "pending": named["pending_count"],
              "pending_terms": named["pending_terms_count"], "summary": checked["summary"]}
    if previous:
        result.update(replaced=previous.name, history=archived.name, names_kept=kept)
    return result


HISTORY = "history"
KEEP_VERSIONS = 20


def archive_workfile(path: Path) -> Path:
    """Move a point table aside before a new version takes its name; keep the latest few versions."""
    folder = path.parent / HISTORY
    folder.mkdir(parents=True, exist_ok=True)
    stem = path.name[: -len(SUFFIX)]
    target = folder / f"{stem}@{datetime.now().strftime('%Y%m%d-%H%M%S-%f')}{SUFFIX}"
    path.replace(target)
    versions = sorted(folder.glob(f"{glob.escape(stem)}@*{SUFFIX}"))
    for extra in versions[:-KEEP_VERSIONS]:
        extra.unlink(missing_ok=True)
    return target


def address_of(point: dict[str, Any]) -> tuple | None:
    a = point.get("address") or {}
    if a.get("area") is None or a.get("byte") is None:
        return None
    return (a.get("area"), a.get("width"), a.get("byte"), a.get("bit"))


def carry_names(old: Path, new: Path) -> int:
    """Names the engineer set by hand in the previous version stay on the point at the same address."""
    before = {address_of(p): p for p in json.loads(old.read_text(encoding="utf-8")).get("points", [])
              if p.get("name") and p.get("name_status") in ("manual", "confirmed") and address_of(p)}
    names = []
    for point in json.loads(new.read_text(encoding="utf-8")).get("points", []):
        match = before.get(address_of(point))
        if match and not point.get("spare") and (point.get("name") != match["name"] or point.get("name_status") != match["name_status"]):
            names.append({"id": point["id"], "name": match["name"], "status": match["name_status"]})
    if names:
        api.set_names(str(new), names)
    return len(names)


def revalidate(path: Path) -> dict[str, Any]:
    return api.validate(str(path), rules_path=RULES)["summary"]


@router.post("/projects/{pid}/workfiles/{name}/names")
def set_names(pid: str, name: str, body: NamesBody):
    path = workfile_path(pid, name)
    with scoped(path.parent):
        api.set_names(str(path), [item.model_dump() for item in body.names])
        touch(pid)
        return {"summary": revalidate(path)}


@router.post("/projects/{pid}/workfiles/{name}/rename")
def rename_points(pid: str, name: str):
    """Run automatic naming again, e.g. after the dictionary changed. Manual names are kept by the kernel."""
    path = workfile_path(pid, name)
    with scoped(path.parent):
        named = api.name_points(str(path), rules_path=RULES)
        return {"pending": named["pending_count"], "summary": revalidate(path)}


@router.get("/projects/{pid}/workfiles/{name}/pending-terms")
def pending_terms(pid: str, name: str):
    path = workfile_path(pid, name)
    return {"terms": kernel(path.parent, api.get_pending_terms, str(path))}


@router.post("/projects/{pid}/workfiles/{name}/terms")
def add_terms(pid: str, name: str, body: TermsBody):
    """Add dictionary terms (shared by all projects), then rename and validate this workfile with them."""
    path = workfile_path(pid, name)
    with scoped(path.parent):
        added = api.add_terms(RULES, [t.model_dump(exclude_defaults=True) for t in body.terms])
        named = api.name_points(str(path), rules_path=RULES)
        return {"added": added, "pending": named["pending_count"], "summary": revalidate(path)}


@router.post("/projects/{pid}/workfiles/{name}/exports")
def export(pid: str, name: str, body: ExportBody):
    path = workfile_path(pid, name)
    stem = name[: -len(SUFFIX)]
    folder = tables_dir(pid, name)
    files: list[str] = []
    warnings: list[dict] = []
    with scoped(path.parent):
        for kind in dict.fromkeys(body.formats):
            if kind == "tia":
                result = api.export_tia(str(path), str(folder / f"{stem}-TIA变量表.xlsx"), rules_path=RULES,
                                        force=body.force, overwrite=True)
            elif kind == SMART:
                result = api.export_s7_200_smart(str(path), str(folder / f"{stem}-SMART符号表.xlsx"), rules_path=RULES,
                                                 force=body.force, overwrite=True)
            elif kind == "codesys":
                result = api.export_codesys(str(path), str(folder / "codesys"), rules_path=RULES,
                                            force=body.force, overwrite=True)
            else:
                result = api.export_organized(str(path), str(folder / f"{stem}-整理.xlsx"), rules_path=RULES,
                                              force=body.force, overwrite=True)
            files += [str(result[key]) for key in ("out_file", "st_file", "xml_file") if result.get(key)]
            warnings += [{"format": kind, **row} for row in result.get("warnings", [])]
    return {"folder": str(folder), "files": files, "warnings": warnings}


@router.post("/projects/{pid}/workfiles/{name}/reveal")
def reveal_exports(pid: str, name: str):
    workfile_path(pid, name)
    return reveal(tables_dir(pid, name))


@router.get("/rules")
def rules_summary():
    with lock:
        rules = api.get_rules(RULES)
    return {"path": str(Path(os.environ["PLC_STUDIO_DATA"]) / RULES), "terms": len(rules.get("raw_terms", [])),
            "warnings": rules.get("warnings", [])}


@router.post("/rules/reveal")
def reveal_rules():
    return reveal(Path(os.environ["PLC_STUDIO_DATA"]) / "rules")

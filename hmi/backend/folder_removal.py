"""Send a registered project or workspace folder to the Windows recycle bin, after showing what is in it.

The window names a registration and the path it displayed. Both must still match, so a stale or forged request
cannot point this at another folder. Nothing is ever deleted permanently: what the bin cannot hold is refused.
"""
import ctypes
import json
import os
import shutil
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from . import pm_link
from .project_delete import recycle_paths
from .runtime import RESOURCE_ROOT
from .storage import valid_id
from .workspaces import DIRECTORY

PATH_LIMIT = 259  # The shell cannot recycle longer paths and might remove them for good.
PERSONAL = ("Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos", "AppData")


class Removal(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["project", "support", "group"]
    id: str = Field(default="", max_length=32)  # Empty for a project known only to project management.
    projectId: str = Field(default="", max_length=200)
    path: str = Field(min_length=3, max_length=4096)


def _same(a, b):
    return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))


def _inside(path, root):
    path, root = (Path(os.path.normcase(os.path.normpath(item))) for item in (path, root))
    return path != root and path.is_relative_to(root)


def _read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _management(folder, project_id):
    """A project management folder carries its own marker, which must still name the project on screen."""
    source = next((folder / name / "project.json" for name in ("pm", "_pm")
                   if (folder / name / "project.json").is_file()), None)
    if source is None:
        raise ValueError("目录中没有项目管理标记，不能在这里删除文件")
    if (pm_link._read(source).get("project_id") or "") != project_id:
        raise ValueError("项目编号与列表不符，请刷新后核对")


def _supports(data):
    rows = []
    for source in (data / "support").glob("*/project.json"):
        try:
            rows.append((valid_id(source.parent.name), _read(source)))
        except (OSError, ValueError):
            continue  # One unreadable registration must not block unrelated folders.
    return rows


def _guard(folder, data):
    resolved = folder.resolve(strict=True)
    if not _same(resolved, folder):
        raise ValueError("目录位置含链接，请在资源管理器中处理")
    if str(folder).startswith("\\\\") or folder == Path(folder.anchor):
        raise ValueError("磁盘根目录和网络目录不能在这里删除")
    home = Path.home()
    protected = [data, RESOURCE_ROOT.parent, home, *(home / name for name in PERSONAL)]
    protected += [Path(value) for name, value in os.environ.items() if value and (
        name.upper() in ("APPDATA", "LOCALAPPDATA", "PUBLIC", "PROGRAMDATA") or name.upper().startswith("ONEDRIVE"))]
    system = [Path(os.environ[name]) for name in ("SystemRoot", "ProgramFiles", "ProgramFiles(x86)") if os.environ.get(name)]
    if any(_same(folder, item) or _inside(item, folder) for item in (*protected, *system)):
        raise ValueError("这是系统、个人或软件使用的目录，不能在这里删除")
    if any(_inside(folder, item) for item in (*system, RESOURCE_ROOT.parent)):
        raise ValueError("目录在系统或软件安装目录中，不能在这里删除")
    own = {data / name for name in ("workspaces", "support-projects", "workspace-folders")}
    if _inside(folder, data) and not any(_same(folder.parent, item) for item in own):
        raise ValueError("目录属于本机数据，不能在这里删除")


def _target(catalog, groups, body):
    """Match the request against the registrations. Returns the folder and everything recycled with it."""
    folder = Path(body.path)
    if not folder.is_absolute() or ".." in folder.parts:
        raise ValueError("项目目录无效")
    data = catalog.data.resolve()
    registered = catalog.registrations()
    supports = _supports(data)
    if body.kind == "group":
        if not any(g.id == body.id and _same(g.path, folder) for g in groups):
            raise ValueError("工作区登记已变化，请刷新后核对")
    elif body.kind == "support":
        row = dict(supports).get(valid_id(body.id))
        if not row or not row.get("registered") or not _same(row["path"], folder):
            raise ValueError("技术支持项目登记已变化，请刷新后核对")
    elif body.id:
        row = registered.get(valid_id(body.id))
        own = Path(row["path"]) if row else None
        # A joint project is the folder above its HMI workspace.
        joint = own and own.name.lower() == "hmi" and _same(own.parent, folder)
        if not own or not (joint or _same(own, folder)):
            raise ValueError("项目登记已变化，请刷新后核对")
        if not catalog.available(body.id, own):
            raise ValueError("项目目录不可用或标记不符，只能移除登记")
    if not folder.is_dir():
        raise ValueError("目录不存在或无法访问，只能移除登记")
    pm_link._plain(folder)
    _guard(folder, data)
    if body.kind == "project" and (not body.id or not _same(registered[body.id]["path"], folder)):
        _management(folder, body.projectId)

    nested = [g.name for g in groups if g.id != body.id and (_inside(g.path, folder) or _same(g.path, folder))]
    private = []
    for identity, row in supports:
        path = str(row.get("path", ""))
        if identity == body.id or (path and _inside(path, folder)):
            if row.get("registered") and identity != body.id and body.kind != "group":
                nested.append(str(row.get("name")))
            private.append(data / "support" / identity)
    stores = []
    for identity, row in registered.items():
        if not (_same(row["path"], folder) or _inside(row["path"], folder)):
            continue
        if identity != body.id and body.kind != "group":
            nested.append(row["name"])
        stores.append(Path(row["path"]) / DIRECTORY)
    if nested:
        raise ValueError("目录中还有其他已登记的项目或工作区，请先分别移除：" + "、".join(nested[:5]))
    for store in stores:
        for job in (store / "jobs").glob("*.json"):
            if _read(job).get("status") in ("queued", "running"):
                raise ValueError("项目正在导出，请等待完成后再删除")
    return folder, private, stores


def _scan(paths):
    files = size = 0
    long = ""
    pending = list(paths)
    while pending:
        with os.scandir(pending.pop()) as entries:
            for entry in entries:
                if len(entry.path) > PATH_LIMIT:
                    long = long or entry.path
                info = entry.stat(follow_symlinks=False)
                # Never walk through junctions. The bin takes the link, not what it points to.
                if entry.is_dir(follow_symlinks=False) and not getattr(info, "st_file_attributes", 0) & 0x400:
                    pending.append(entry.path)
                else:
                    files += 1
                    size += info.st_size
    return files, size, long


def bin_capacity(folder):
    """Bytes the recycle bin of this volume accepts. Zero when Explorer is set to delete immediately."""
    if os.name != "nt":
        raise OSError("仅支持 Windows 回收站")
    import winreg
    anchor = Path(folder).anchor
    if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(anchor)) != 3:
        return 0
    volume = ctypes.create_unicode_buffer(64)
    found = ctypes.windll.kernel32.GetVolumeNameForVolumeMountPointW(ctypes.c_wchar_p(anchor), volume, 64)
    if not found:
        return 0
    base = r"Software\Microsoft\Windows\CurrentVersion"
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, base + r"\Policies\Explorer") as key:
                if winreg.QueryValueEx(key, "NoRecycleFiles")[0]:
                    return 0
        except OSError:
            pass
    guid = volume.value[volume.value.index("{"):].rstrip("\\")
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, base + r"\Explorer\BitBucket\Volume" + "\\" + guid) as key:
            if winreg.QueryValueEx(key, "NukeOnDelete")[0]:
                return 0
            return winreg.QueryValueEx(key, "MaxCapacity")[0] * 1024 * 1024
    except OSError:
        return shutil.disk_usage(anchor).total // 20  # Never customised: Windows reserves at least this much.


def _check(paths, measure):
    files, size, long = _scan(paths)
    if long:
        raise ValueError("有文件的路径过长，回收站无法接收，请在资源管理器中处理：" + long)
    by_volume = {}
    for path in paths:
        by_volume.setdefault(os.path.normcase(path.anchor), path)
    for path in by_volume.values():
        if size >= measure(path):
            raise ValueError("文件夹超过该磁盘回收站的容量，或回收站已关闭，删除后将无法恢复。请在资源管理器中处理")
    return files, size


def inspect(catalog, groups, body, measure=bin_capacity):
    """What the confirmation shows. A refusal is an answer here, so the dialog can still offer to unregister."""
    try:
        folder, private, _ = _target(catalog, groups, body)
        files, size = _check([folder, *private], measure)
        with os.scandir(folder) as found:
            entries = sorted(((not item.is_dir(follow_symlinks=False), item.name) for item in found),
                             key=lambda item: (item[0], item[1].casefold()))
        return {"blocked": "", "files": files, "bytes": size, "tickets": bool(private),
                "entries": [name + ("" if is_file else "\\") for is_file, name in entries]}
    except (OSError, ValueError, KeyError, TypeError, pm_link.HTTPException) as error:
        reason = getattr(error, "detail", None) or str(error)
        return {"blocked": reason, "files": 0, "bytes": 0, "tickets": False, "entries": []}


def _probe(paths):
    """Ask for delete access everywhere first, so a file in use stops the operation before anything moves."""
    if os.name != "nt":
        return
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p, ctypes.c_uint,
                                   ctypes.c_uint, ctypes.c_void_p]
    kernel.CreateFileW.restype = ctypes.c_void_p
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    pending = [str(path) for path in paths]
    while pending:
        path = pending.pop()
        handle = kernel.CreateFileW(path, 0x10000, 7, None, 3, 0x02200000, None)
        if handle == ctypes.c_void_p(-1).value:
            raise OSError("文件正在使用或无权删除，未删除任何内容：" + path)
        kernel.CloseHandle(handle)
        info = os.lstat(path)
        if os.path.isdir(path) and not getattr(info, "st_file_attributes", 0) & 0x400:
            pending.extend(entry.path for entry in os.scandir(path))


def recycle(catalog, groups, body, recycler=recycle_paths, measure=bin_capacity):
    folder, private, stores = _target(catalog, groups, body)
    paths = [folder, *private]
    _check(paths, measure)
    _probe(paths)
    for store in stores:
        catalog.stores.pop(store, None)
    recycler(paths)

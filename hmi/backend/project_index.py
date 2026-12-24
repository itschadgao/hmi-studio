"""The visible index files that open projects. Every project has its own, and a folder with several projects has one for all.

An index names projects; the folder itself stays the truth.
"""
import json
import os
from pathlib import Path

from fastapi import HTTPException

from . import pm_link
from .folder_identity import DEPTH, _managed, _same, project, projects_inside
from .storage import atomic_json
from .workspaces import DIRECTORY, SUPPORT_MARKER

SUFFIX = ".hmistudio"
APP = "HMI Studio"
PERSONAL = {"desktop", "documents", "downloads", "桌面", "文档", "下载"}


def find(folder):
    """The index of a folder. People may rename it, so only the extension counts."""
    try:
        return next((path for path in sorted(folder.glob("*" + SUFFIX)) if path.is_file()), None)
    except OSError:
        return None


def _home(path):
    """The folder an index speaks for. Projects from older versions have no index, so their own marker file works too."""
    name, parent = path.name.lower(), path.parent
    if path.suffix.lower() == SUFFIX or name == SUPPORT_MARKER.lower():
        folder = parent
    elif (name, parent.name.lower()) in {("workspace.json", DIRECTORY), ("project.json", "pm"), ("project.json", "_pm")}:
        folder = parent.parent
    else:
        return None
    # The screens of a joint project are part of it.
    return folder.parent if folder.name.lower() == "hmi" and _managed(folder.parent) else folder


def chosen(raw):
    path = Path(raw)
    if (not path.is_absolute() or str(path).startswith("\\\\") or ".." in path.parts
            or not path.is_file() or not _home(path)):
        raise ValueError(f"请选择可用的项目索引文件（*{SUFFIX}）")
    return pm_link._plain(path)


def _entries(path):
    """Listed projects as (relative path, name, id). None means a newer version wrote the file."""
    try:
        if path.stat().st_size > 1 << 20:
            return []
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if data.get("app") == APP and isinstance(data.get("version"), int) and data["version"] > 1:
            return None
        rows = []
        for item in data["projects"]:
            relative = Path(item["path"])
            if relative.anchor or ".." in relative.parts or not relative.parts:
                continue
            rows.append((relative, str(item.get("name") or relative.name), str(item.get("id") or "")))
        return rows
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return []  # A damaged index is rebuilt from the folder.


def inside(catalog, folder, index):
    """Projects found in the folder, whether the search was cut short, and names in the index that are gone."""
    rows, partial = projects_inside(catalog, folder)
    missing = []
    for relative, name, identity in (_entries(index) or [] if index else []):
        target = folder / relative
        if any(_same(row["path"], target) or identity and row["id"] == identity for row in rows):
            continue
        try:
            # The search stops early in very large folders. The index still knows these.
            row = project(catalog, pm_link._plain(target)) if target.is_dir() else None
        except (OSError, ValueError, HTTPException):
            row = None
        if row:
            rows.append(row)
        else:
            missing.append(name)
    return rows, partial, missing


def allowed(catalog, folder):
    """Whether a new index may appear here without surprising anyone."""
    data = catalog.data.resolve()
    if (folder == Path(folder.anchor) or str(folder).startswith("\\\\") or data.is_relative_to(folder) or folder.is_relative_to(data)
            or _same(folder, Path.home()) or folder.name.lower() in PERSONAL):
        return False
    try:
        return not any(project(catalog, item) for item in (folder, *folder.parents) if item != Path(item.anchor))
    except ValueError:
        return False


def _write(catalog, folder, index, own=None):
    if index.exists() and _entries(index) is None:
        return
    rows = [own] if own else inside(catalog, folder, index if index.exists() else None)[0]
    note = "用画面工坊打开本文件，可打开这个项目。" if own else "用画面工坊打开本文件，可列出这个文件夹里的项目。"
    value = {"app": APP, "version": 1, "note": note + "内容由软件更新。",
             "projects": [{"name": row["name"], "path": Path(os.path.relpath(row["path"], folder)).as_posix(),
                           **({"id": row["id"]} if row["id"] else {})} for row in sorted(rows, key=lambda row: row["path"].casefold())]}
    try:
        if json.loads(index.read_text(encoding="utf-8-sig")) == value:
            return
    except (OSError, ValueError):
        pass
    atomic_json(index, value)


def _project(catalog, folder):
    try:
        return project(catalog, folder)
    except ValueError:
        return None


def update(catalog, raw, create=False, own=False):
    """Bring a project's own index and the indexes above it up to date.

    With create, make one in the folder that holds the project where none covers it. With own, stop at the project's own.
    """
    folder = Path(raw)
    if not folder.is_absolute() or str(folder).startswith("\\\\") or ".." in folder.parts or not folder.is_dir():
        raise ValueError("项目位置无效")
    folder = pm_link._plain(folder).resolve(strict=True)
    written = []
    row = _project(catalog, folder)
    if row:
        index = pm_link._plain(find(folder) or folder / (folder.name + SUFFIX))
        _write(catalog, folder, index, row)
        written.append(str(index))
        folder = folder.parent
    if own:
        return written
    covering = [(item, index) for item in (folder, *folder.parents)[:DEPTH] if (index := find(item)) and not _project(catalog, item)]
    if not covering and create and allowed(catalog, folder):
        covering = [(folder, folder / (folder.name + SUFFIX))]
    for item, index in covering:
        _write(catalog, item, pm_link._plain(index))
    return written + [str(index) for _, index in covering]


def identify(catalog, raw):
    """What an index opens: the project it lies in, or else the projects of its folder."""
    file = chosen(raw)
    folder = _home(file).resolve(strict=True)
    if folder == Path(folder.anchor):
        raise ValueError("不能使用磁盘根目录，请把索引文件放进项目所在的文件夹")
    if catalog.data.resolve().is_relative_to(folder):
        raise ValueError("这个文件夹里有画面工坊自己的数据，不能从这里打开")
    row = project(catalog, folder)
    if row:
        return {**row, "projects": [row], "partial": False, "missing": []}
    if _entries(file) is None:
        raise ValueError("这个索引文件由更新版本的画面工坊生成，请先更新软件")
    rows, partial, missing = inside(catalog, folder, file)
    return {"kind": "several", "path": str(folder), "name": file.stem, "id": "", "copyOf": "", "projects": rows,
            "partial": partial, "missing": missing}

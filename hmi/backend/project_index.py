"""The visible index file of a folder with several projects. It names them; the folder itself stays the truth."""
import json
import os
from pathlib import Path

from fastapi import HTTPException

from . import pm_link
from .folder_identity import DEPTH, _same, project, projects_inside
from .storage import atomic_json

SUFFIX = ".hmistudio"
APP = "HMI Studio"
PERSONAL = {"desktop", "documents", "downloads", "桌面", "文档", "下载"}


def find(folder):
    """The index of a folder. People may rename it, so only the extension counts."""
    try:
        return next((path for path in sorted(folder.glob("*" + SUFFIX)) if path.is_file()), None)
    except OSError:
        return None


def chosen(raw):
    path = Path(raw)
    if (not path.is_absolute() or str(path).startswith("\\\\") or ".." in path.parts
            or path.suffix.lower() != SUFFIX or not path.is_file()):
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


def describe(catalog, folder):
    """The existing index, or the name a new one would get."""
    index = find(folder)
    return {"index": str(index) if index else "",
            "indexName": index.name if index else folder.name + SUFFIX if allowed(catalog, folder) else ""}


def _write(catalog, folder, index):
    if index.exists() and _entries(index) is None:
        return
    rows, _, _ = inside(catalog, folder, index if index.exists() else None)
    value = {"app": APP, "version": 1, "note": "用画面工坊打开本文件，可列出这个文件夹里的项目。内容由软件更新。",
             "projects": [{"name": row["name"], "path": Path(os.path.relpath(row["path"], folder)).as_posix(),
                           **({"id": row["id"]} if row["id"] else {})} for row in sorted(rows, key=lambda row: row["path"].casefold())]}
    try:
        if json.loads(index.read_text(encoding="utf-8-sig")) == value:
            return
    except (OSError, ValueError):
        pass
    atomic_json(index, value)


def update(catalog, raw, create):
    """Bring the indexes above a changed project up to date. With create, make one where none covers the folder."""
    folder = Path(raw)
    if not folder.is_absolute() or str(folder).startswith("\\\\") or ".." in folder.parts or not folder.is_dir():
        raise ValueError("项目位置无效")
    folder = pm_link._plain(folder).resolve(strict=True)
    covering = [(item, index) for item in (folder, *folder.parents)[:DEPTH] if (index := find(item))]
    if not covering and create and allowed(catalog, folder):
        covering = [(folder, folder / (folder.name + SUFFIX))]
    for item, index in covering:
        _write(catalog, item, pm_link._plain(index))
    return [str(index) for _, index in covering]


def identify(catalog, raw):
    """Open an index: always the projects of its folder, never the folder as a project."""
    index = chosen(raw)
    folder = index.parent.resolve(strict=True)
    if folder == Path(folder.anchor):
        raise ValueError("不能使用磁盘根目录，请把索引文件放进项目所在的文件夹")
    if catalog.data.resolve().is_relative_to(folder):
        raise ValueError("这个文件夹里有画面工坊自己的数据，不能从这里打开")
    if _entries(index) is None:
        raise ValueError("这个索引文件由更新版本的画面工坊生成，请先更新软件")
    rows, partial, missing = inside(catalog, folder, index)
    return {"kind": "several", "path": str(folder), "name": index.stem, "id": "", "copyOf": "", "projects": rows,
            "partial": partial, "missing": missing, "index": str(index), "indexName": index.name}

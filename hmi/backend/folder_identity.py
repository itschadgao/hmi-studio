"""Tell what a chosen folder is, so the window needs only one way to open any of them. Reads only."""
import json
import os
import time
from pathlib import Path

from . import pm_link
from .workspaces import DIRECTORY, LOCAL, SUPPORT_MARKER

DEPTH = 3
FOLDER_LIMIT = 3000
SECONDS = 4
SKIPPED = {"node_modules", "$recycle.bin", "system volume information"}


def _same(a, b):
    return os.path.normcase(str(a)) == os.path.normcase(str(b))


def _managed(folder):
    return next((path for path in (folder / name / "project.json" for name in ("pm", "_pm")) if path.is_file()), None)


def _name(path, folder):
    try:
        name = json.loads(path.read_text(encoding="utf-8-sig")).get("name")
        return name if isinstance(name, str) and name.strip() else folder.name
    except (OSError, ValueError, AttributeError):
        return folder.name


def project(catalog, folder):
    """The project stored in this very folder, or None."""
    row = {"path": str(folder), "name": folder.name, "id": "", "copyOf": ""}
    if (folder / SUPPORT_MARKER).is_file():
        return {**row, "kind": "support", "name": _name(folder / SUPPORT_MARKER, folder)}
    managed = _managed(folder)
    if os.path.lexists(folder / DIRECTORY):
        try:
            identity, name = catalog.manifest(folder)
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
            if not managed:
                raise ValueError(f"“{folder.name}”的项目标记缺失或已损坏，无法打开。请核对其中的 {DIRECTORY}\\workspace.json") from error
        else:
            known = catalog.registrations().get(identity)
            here = bool(known) and _same(known["path"], folder)
            if here or not managed:
                elsewhere = known and not here and catalog.available(identity, Path(known["path"]))
                return {**row, "kind": "hmi", "id": identity, "name": name, "copyOf": known["path"] if elsewhere else ""}
    if managed:
        return {**row, "kind": "managed", "name": _name(managed, folder)}
    return None


def _children(folder):
    try:
        with os.scandir(folder) as entries:
            return sorted((Path(entry.path) for entry in entries
                           if entry.is_dir(follow_symlinks=False) and not entry.name.startswith(".")
                           and entry.name.lower() not in SKIPPED
                           and not entry.stat(follow_symlinks=False).st_file_attributes & 0x400), key=lambda path: path.name.casefold())
    except OSError:
        return []  # One folder without access must not hide the others.


def projects_inside(catalog, root):
    """Projects below a folder. A project is not searched any further. The second value tells whether the search was cut short."""
    found, queue, seen, end = [], [(root, 0)], 0, time.monotonic() + SECONDS
    data = catalog.data.resolve()
    while queue:
        folder, depth = queue.pop(0)
        for child in _children(folder):
            seen += 1
            if seen > FOLDER_LIMIT or time.monotonic() > end:
                return found, True
            if _same(child, data):
                continue
            try:
                row = project(catalog, child)
            except ValueError:
                continue
            if row:
                found.append(row)
            elif depth + 1 < DEPTH:
                queue.append((child, depth + 1))
    return found, False


def identify(catalog, raw):
    folder = Path(raw)
    if not folder.is_absolute() or str(folder).startswith("\\\\") or not folder.is_dir():
        raise ValueError("请选择可用的本机文件夹")
    folder = pm_link._plain(folder).resolve(strict=True)
    data = catalog.data.resolve()
    # Picking a folder inside the project is a common slip, and its parent is what was meant.
    if folder.name.lower() == DIRECTORY or (folder.name == "工程" and (folder.parent / DIRECTORY).is_dir()):
        folder = folder.parent
    if folder.name.lower() == "hmi" and _managed(folder.parent):
        folder = folder.parent
    row = {"path": str(folder), "name": folder.name or str(folder), "id": "", "copyOf": "", "projects": [], "partial": False}
    if _same(folder, data):
        return {**row, "kind": "hmi", "id": LOCAL, "name": "本机项目"}
    own = project(catalog, folder)
    if own:
        return {**row, **own}
    if folder == Path(folder.anchor):
        raise ValueError("不能使用磁盘根目录，请选择其中的文件夹")
    if data.is_relative_to(folder):
        raise ValueError("这个文件夹里有画面工坊自己的数据，不能用作项目。请选择其中的子文件夹")
    row["projects"], row["partial"] = projects_inside(catalog, folder)
    return {**row, "kind": "several" if row["projects"] else "plain"}

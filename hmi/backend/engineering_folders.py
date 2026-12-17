"""Visible folders holding what may leave the company, one per PLC or HMI project.

  <project>/工程/PLC/<name>/原厂工程/        the TIA Portal or CODESYS project, kept here by the engineer
  <project>/工程/PLC/<name>/程序/<time>-<template>/  generated program frameworks
  <project>/工程/PLC/<name>/变量表/<point table>/    exported variable tables and IO records
  <project>/工程/HMI/<name>/<name>.mcp       latest export
  <project>/工程/历史版本/<name>/            exports somebody changed in the vendor tool before a newer one arrived

Editable sources, plans, AI edits and simulations stay in the workspace data directory. Folder names follow the
project names, so <workspace data>/engineering-folders.json remembers which folder belongs to which project ID.
Nothing here deletes a folder: engineers keep vendor projects in it.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import threading
import uuid
from datetime import datetime
from pathlib import Path

from .storage import atomic_json
from .workspaces import DIRECTORY

ROOT = "工程"
INDEX = "engineering-folders.json"
VENDOR = "原厂工程"
PROGRAM = "程序"
TABLES = "变量表"
HISTORY = "历史版本"
KINDS = ("PLC", "HMI")
SUFFIX = ".points.json"
_lock = threading.RLock()


def root_of(store: Path) -> Path:
    """Next to the workspace data. A joint project keeps its HMI workspace in hmi/, so go one level further up."""
    if store.name != DIRECTORY:  # The local workspace.
        return store / ROOT
    home = store.parent
    if home.name.lower() == "hmi" and any((home.parent / pm / "project.json").is_file() for pm in ("pm", "_pm")):
        home = home.parent
    return home / ROOT


def _plain(path: Path) -> Path:
    # Covers symbolic links, junctions and other reparse points.
    if path.is_symlink() or os.path.lexists(path) and getattr(path.lstat(), "st_file_attributes", 0) & 0x400:
        raise ValueError("工程文件夹是链接，已停止写入：" + str(path))
    return path


def _entries(store: Path) -> dict[str, dict[str, str]]:
    try:
        data = json.loads((store / INDEX).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as error:
        raise ValueError("工程文件夹索引无法读取，请检查 " + str(store / INDEX)) from error
    return {key: row for key, row in data.items()
            if isinstance(row, dict) and row.get("folder") and row["folder"] == safe_name(row["folder"])}


def safe_name(name: str) -> str:
    name = re.sub(r'[\x00-\x1f\\/:*?"<>|]+', "_", name).strip()[:80].rstrip(" .") or "未命名"
    return "_" + name if re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\..*)?", name, re.I) else name


def existing(store: Path, kind: str, ident: str) -> Path | None:
    """The folder of a project when it has one. Never creates anything."""
    row = _entries(store).get(f"{kind}:{ident}")
    path = root_of(store) / kind / row["folder"] if row else None
    return path if path and path.is_dir() else None


def _previous_plc(store: Path, ident: str, stage: Path) -> None:
    """Bring files generated before this layout existed. The originals stay where they were."""
    project = store / "plc-projects" / ident
    if (project / "frameworks").is_dir():
        shutil.copytree(project / "frameworks", stage / PROGRAM, dirs_exist_ok=True)
    for table in (project / "work").glob("*" + SUFFIX):
        stem = table.name[: -len(SUFFIX)]
        if (table.parent / stem).is_dir():
            shutil.copytree(table.parent / stem, stage / TABLES / stem, dirs_exist_ok=True)


def _previous_hmi(store: Path, ident: str, stage: Path, name: str) -> dict[str, str]:
    jobs = []
    for meta in (store / "jobs").glob("*.json"):
        try:
            job = json.loads(meta.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if job.get("projectId") == ident and job.get("status") == "succeeded":
            jobs.append((job.get("finished") or job.get("started") or "", meta.stem, job))
    for _, number, job in sorted(jobs, key=lambda row: row[:2], reverse=True):
        extension = (job.get("validation") or {}).get("extension", ".mcp")
        source = store / "exports" / number / ("project" + extension)
        if extension in {".mcp", ".emtp", ".cmtp", ".zip"} and source.is_file():
            shutil.copy2(source, stage / (name + extension))
            return {"file": name + extension, "sha256": _digest(source)}
    return {}


def ensure(store: Path, kind: str, ident: str, name: str) -> Path:
    """Folder of one project, created or renamed to match its current name."""
    if kind not in KINDS:
        raise ValueError("工程类型无效")
    with _lock:
        entries, key = _entries(store), f"{kind}:{ident}"
        parent = _plain(_plain(root_of(store)) / kind)
        row = entries.get(key)
        current = _plain(parent / row["folder"]) if row else None
        present = current is not None and current.is_dir()
        if present and row["name"] == name:
            return current
        wanted = safe_name(name)
        taken = {other["folder"].casefold() for k, other in entries.items() if k != key and k.startswith(kind + ":")}

        def free(folder: str) -> bool:
            return folder.casefold() not in taken and (
                not os.path.lexists(parent / folder) or present and folder.casefold() == current.name.casefold())
        folder, n = wanted, 2
        while not free(folder):
            folder, n = f"{wanted} {n}", n + 1
        target = parent / folder
        published = {k: row[k] for k in ("file", "sha256") if k in row} if present else {}
        if present:
            try:
                current.rename(target)
            except OSError:
                return current  # A vendor tool has it open. The next call tries again.
        else:
            parent.mkdir(parents=True, exist_ok=True)
            stage = parent / (".new-" + uuid.uuid4().hex[:12])
            stage.mkdir()
            try:
                if kind == "PLC":
                    for sub in (VENDOR, PROGRAM, TABLES):
                        (stage / sub).mkdir()
                    _previous_plc(store, ident, stage)
                else:
                    published = _previous_hmi(store, ident, stage, wanted)
                stage.rename(target)
            finally:
                if stage.exists():
                    shutil.rmtree(stage, ignore_errors=True)
        entries[key] = {"name": name, "folder": folder, **published}
        atomic_json(store / INDEX, entries)
        return target


def attempt(store: Path, kind: str, ident: str, name: str) -> None:
    """Keep the folder in step with a project that was just created or renamed, without failing that change."""
    try:
        ensure(store, kind, ident, name)
    except (OSError, ValueError):
        logging.exception("Engineering folder was not updated")


def forget(store: Path, kind: str, ident: str) -> None:
    """The project is gone. Its folder stays, and a new project of the same name gets another one."""
    try:
        with _lock:
            entries = _entries(store)
            if entries.pop(f"{kind}:{ident}", None):
                atomic_json(store / INDEX, entries)
    except (OSError, ValueError):
        logging.exception("Engineering folder index was not updated")


def _digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def publish(store: Path, ident: str, name: str, source: Path) -> Path:
    """Put a finished HMI export into its folder in place of the last one. Every export also stays in the workspace
    data, so only a file changed in the vendor tool is set aside, outside the folder the customer gets."""
    with _lock:
        folder = ensure(store, "HMI", ident, name)
        entries, key = _entries(store), f"HMI:{ident}"
        row = entries[key]
        target = folder / (safe_name(name) + source.suffix)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        staged = folder / f".{stamp}.tmp"
        # The last export may still carry the name from before a rename.
        last = [folder / row["file"]] if row.get("file") and row["file"] == Path(row["file"]).name else []
        try:
            shutil.copyfile(source, staged)
            for old in dict.fromkeys([*last, target]):
                if not old.is_file():
                    continue
                try:
                    if old in last and _digest(old) == row.get("sha256"):
                        old.unlink()
                    else:
                        aside = _plain(_plain(folder.parent.parent / HISTORY) / folder.name)
                        aside.mkdir(parents=True, exist_ok=True)
                        old.rename(aside / f"{old.stem}-{stamp}{old.suffix}")
                except OSError:  # Open in the vendor tool. Leave it and put the new export beside it.
                    if old == target:
                        target = folder / f"{target.stem}-{stamp}{target.suffix}"
            staged.rename(target)
        finally:
            staged.unlink(missing_ok=True)
        entries[key] = {**row, "file": target.name, "sha256": _digest(target)}
        atomic_json(store / INDEX, entries)
        return target

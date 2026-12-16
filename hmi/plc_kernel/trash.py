"""Recycle-bin helpers shared by workfile and HMI project deletion (T30).

The kernel never deletes user files directly. Deletion means moving files into
``work/.trash/<timestamp>/`` while preserving their relative paths, so anything
can be recovered manually.

All entry points validate every requested path BEFORE moving anything:
- paths must be relative to ``work/`` (no absolute paths),
- must not contain ``..`` segments,
- the resolved location must stay inside ``work/``,
- the recycle bin itself (``work/.trash``) and the hidden list
  (``work/.recent-hidden.json``) can never be moved.
If any single path is illegal, nothing is moved at all.
"""

from __future__ import annotations

import json
import shutil
from datetime import datetime
from pathlib import Path
from typing import Optional, Union

from .errors import KernelError
from .paths import get_project_root, work_dir as _default_work_dir

TRASH_DIRNAME = ".trash"
HIDDEN_FILENAME = ".recent-hidden.json"
WORKFILE_SUFFIX = ".points.json"


def get_work_root(work_dir: Optional[Union[str, Path]] = None) -> Path:
    """Resolve the work/ directory (absolute)."""
    if work_dir is not None:
        p = Path(work_dir)
        if not p.is_absolute():
            p = get_project_root() / p
        return p.resolve()
    return _default_work_dir().resolve()


def get_hidden_path(work_dir: Optional[Union[str, Path]] = None) -> Path:
    """Absolute path of the hidden-workfiles list file."""
    return get_work_root(work_dir) / HIDDEN_FILENAME


def load_hidden_names(work_dir: Optional[Union[str, Path]] = None) -> set[str]:
    """Load hidden workfile filenames (tolerates missing/corrupt files)."""
    p = get_hidden_path(work_dir)
    try:
        if not p.is_file():
            return set()
        raw = json.loads(p.read_text(encoding="utf-8"))
        items = raw.get("hidden", raw) if isinstance(raw, dict) else raw
        if isinstance(items, list):
            return {str(x) for x in items if isinstance(x, str) and x}
        return set()
    except Exception:
        return set()


def save_hidden_names(
    names: set[str], work_dir: Optional[Union[str, Path]] = None
) -> list[str]:
    """Persist hidden workfile filenames, return the sorted list."""
    p = get_hidden_path(work_dir)
    ordered = sorted(names)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(
        json.dumps({"hidden": ordered}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return ordered


def normalize_workfile_filename(name: str) -> str:
    """Accept a bare name, filename, or (absolute/relative) path; return the *.points.json filename."""
    if name is None:
        raise KernelError("INVALID_ARGUMENT", "Workfile name must not be empty")
    base = Path(str(name)).name.strip()
    if not base:
        raise KernelError("INVALID_ARGUMENT", "Workfile name must not be empty")
    if not base.endswith(WORKFILE_SUFFIX):
        base = base + WORKFILE_SUFFIX
    return base


def find_workfile_path(filename: str, work_root: Path) -> Optional[Path]:
    """Locate a workfile by filename (top level first, then one sub-directory deep)."""
    direct = work_root / filename
    if direct.is_file():
        return direct
    for sub in sorted(work_root.iterdir()):
        if sub.is_dir() and sub.name not in (TRASH_DIRNAME,):
            cand = sub / filename
            if cand.is_file():
                return cand
    return None


def _validate_single_rel(rel: str, work_root: Path) -> Path:
    """Validate one work-relative path, return its resolved absolute path."""
    if not isinstance(rel, str) or not rel.strip():
        raise KernelError("INVALID_ARGUMENT", "Trash target path must be a non-empty string")
    text = rel.strip().replace("\\", "/")
    p = Path(text)
    if p.is_absolute() or text.startswith("/"):
        raise KernelError(
            "PATH_NOT_ALLOWED",
            f"Refusing to move absolute path into trash: {rel!r}",
        )
    if ".." in p.parts:
        raise KernelError(
            "PATH_NOT_ALLOWED",
            f"Refusing to move path containing '..': {rel!r}",
        )
    norm = text
    while norm.startswith("./"):
        norm = norm[2:]
    if norm in (TRASH_DIRNAME, HIDDEN_FILENAME) or norm.startswith(TRASH_DIRNAME + "/"):
        raise KernelError(
            "PATH_NOT_ALLOWED",
            f"Refusing to move recycle-bin internals: {rel!r}",
        )
    resolved = (work_root / text).resolve()
    try:
        resolved.relative_to(work_root)
    except ValueError:
        raise KernelError(
            "PATH_NOT_ALLOWED",
            f"Refusing to move path outside work/: {rel!r}",
        ) from None
    if resolved == work_root:
        raise KernelError("PATH_NOT_ALLOWED", "Refusing to move the work/ directory itself")
    if not resolved.exists():
        raise KernelError("FILE_NOT_FOUND", f"Trash target does not exist: {rel!r}")
    return resolved


def validate_trash_targets(
    relative_paths: list[str], work_root: Path
) -> list[tuple[str, Path]]:
    """Validate ALL targets first; raise before anything is moved on any failure."""
    if not isinstance(relative_paths, list) or len(relative_paths) == 0:
        raise KernelError("INVALID_ARGUMENT", "No paths given to move into trash")
    seen: set[str] = set()
    validated: list[tuple[str, Path]] = []
    for rel in relative_paths:
        key = str(rel).strip().replace("\\", "/")
        if key in seen:
            continue
        seen.add(key)
        validated.append((key, _validate_single_rel(rel, work_root)))
    return validated


def _project_relative_display(path: Path) -> str:
    """Render a path as work/... (posix) when under the project root, else absolute."""
    try:
        return str(path.relative_to(get_project_root())).replace("\\", "/")
    except ValueError:
        return str(path)


def move_to_trash(
    relative_paths: list[str],
    work_dir: Optional[Union[str, Path]] = None,
) -> dict:
    """Move work-relative files/dirs into work/.trash/<timestamp>/ (all-or-nothing).

    Returns {"success": True, "trash_dir": "work/.trash/<ts>", "moved": [rel, ...]}.
    """
    work_root = get_work_root(work_dir)
    if not work_root.is_dir():
        raise KernelError("FILE_NOT_FOUND", f"Work directory does not exist: {work_root}")
    validated = validate_trash_targets(relative_paths, work_root)

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    trash_root = work_root / TRASH_DIRNAME / stamp
    trash_root.mkdir(parents=True, exist_ok=True)

    moved: list[str] = []
    try:
        for rel, src in validated:
            dest = trash_root / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dest))
            moved.append(rel)
    except Exception as exc:
        raise KernelError(
            "TRASH_FAILED",
            f"Failed moving {len(moved)}/{len(validated)} targets into trash: {exc}",
            detail={"moved": moved},
        ) from exc

    return {
        "success": True,
        "trash_dir": _project_relative_display(trash_root),
        "moved": moved,
    }

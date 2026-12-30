"""Unified API registry and RPC execution engine for PLC Kernel.

Provides implementations for all 35 kernel methods, shared identically
between plck rpc and MCP server.
"""

from __future__ import annotations

import io
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional, Union

from . import __version__
from .cli import get_kernel_info
from .errors import KernelError
from .env_tools import detect_engineering_tools as _detect_engineering_tools
from .excel import (
    inspect_workbook as _inspect_workbook,
    list_profiles as _list_profiles,
    load_points as _load_points,
    save_profile as _save_profile,
    suggest_mapping as _suggest_mapping,
)
from .export import (
    export_codesys as _export_codesys,
    export_organized as _export_organized,
    export_s7_200_smart as _export_s7_200_smart,
    export_tia as _export_tia,
)
from .naming import (
    get_pending_terms as _get_pending_terms,
    list_points as _list_points,
    name_points as _name_points,
    set_names as _set_names,
)
from .organize import organize as _organize
from .paths import (
    data_root as _default_data_root,
    get_project_root,
    profiles_dir,
    resolve_project_path,
    rules_dir,
    work_dir as _default_work_dir,
)
from .rules import add_terms as _add_terms, parse_rules as _parse_rules
from .trash import (
    WORKFILE_SUFFIX as _WORKFILE_SUFFIX,
    find_workfile_path as _find_workfile_path,
    get_work_root as _get_work_root,
    load_hidden_names as _load_hidden_names,
    move_to_trash as _move_to_trash,
    normalize_workfile_filename as _normalize_workfile_filename,
    save_hidden_names as _save_hidden_names,
)
from .validate import validate as _validate
from .workfile import load as load_workfile, save as save_workfile


# ==============================================================================
# 1. Implementation of All Kernel Methods
# ==============================================================================


def kernel_info() -> dict[str, Any]:
    """Retrieve kernel version, rules status, and available profile templates."""
    return get_kernel_info()


def inspect_workbook(path: str) -> dict[str, Any]:
    """
    Inspect workbook layout and column roles.

    Args:
        path: Path to Excel or CSV point table file (relative to project root or absolute).
    """
    resolved_path = resolve_project_path(path)
    return _inspect_workbook(str(resolved_path))


def suggest_mapping(
    path: Optional[str] = None,
    inspection: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """
    Suggest column mapping from workbook path or previous inspection.

    Args:
        path: Optional path to point table file (analyzed if inspection is omitted).
        inspection: Optional inspection dictionary returned by inspect_workbook.
    """
    if inspection is not None:
        return _suggest_mapping(inspection)
    if path:
        resolved_path = resolve_project_path(path)
        return _suggest_mapping(str(resolved_path))
    raise KernelError("INVALID_ARGUMENT", "Either path or inspection must be provided")


def save_profile(name: str, mapping: dict[str, Any]) -> dict[str, Any]:
    """
    Save mapping profile template to profiles/<name>.json.

    Args:
        name: Profile template name (e.g. 'mitsubishi', 'siemens_standard').
        mapping: The column mapping configuration to store.
    """
    saved_path = _save_profile(name, mapping)
    return {"success": True, "name": name, "path": str(saved_path)}


def list_profiles(profiles_dir: Optional[Union[str, Path]] = None) -> list[str]:
    """
    List names of available profiles in profiles/ directory.
    """
    target_dir = resolve_project_path(profiles_dir) if profiles_dir else None
    return _list_profiles(target_dir)


def load_points(
    path: str,
    mapping: Optional[dict[str, Any]] = None,
    out_workfile: Optional[str] = None,
    rules_path: str = "rules/naming.md",
    profile: Optional[str] = None,
    overwrite: bool = False,
    first_id: int = 1,
) -> dict[str, Any]:
    """
    Load points from file into a workfile and return a summary.

    Args:
        path: Path to source Excel or CSV file.
        mapping: Optional explicit column mapping configuration.
        out_workfile: Optional output workfile path (*.points.json). Defaults to work/<stem>.points.json.
        rules_path: Path to naming rules markdown file (defaults to rules/naming.md).
        profile: Optional profile template name to load mapping from.
        overwrite: Whether to overwrite existing output workfile.
        first_id: Number of the first point, so that several tables of one project can keep their point IDs apart.
    """
    resolved_path = resolve_project_path(path)
    resolved_rules = resolve_project_path(rules_path) if rules_path else None

    if out_workfile:
        target_out = resolve_project_path(out_workfile)
    else:
        target_out = resolve_project_path(f"work/{resolved_path.stem}.points.json")

    target_out.parent.mkdir(parents=True, exist_ok=True)

    wf = _load_points(
        path=str(resolved_path),
        mapping=mapping,
        out_workfile=str(target_out),
        rules_path=str(resolved_rules) if resolved_rules else "rules/naming.md",
        profile=profile,
        overwrite=overwrite or (out_workfile is None),
        first_id=first_id,
    )

    signal_counts: dict[str, int] = {}
    for p in wf.points:
        sig = (p.signal or "UNKNOWN").upper()
        signal_counts[sig] = signal_counts.get(sig, 0) + 1

    spares_count = sum(1 for p in wf.points if p.spare)
    issues_count = sum(len(p.issues) for p in wf.points)

    return {
        "success": True,
        "workfile": str(target_out),
        "points_count": len(wf.points),
        "signal_counts": signal_counts,
        "spares_count": spares_count,
        "issues_count": issues_count,
    }


def get_rules(path: str = "rules/naming.md") -> dict[str, Any]:
    """
    Get parsed naming rules, dictionary, and ai_notes.

    Args:
        path: Path to naming rules markdown file (defaults to rules/naming.md).
    """
    resolved_path = resolve_project_path(path)
    rules = _parse_rules(str(resolved_path))
    return rules.to_dict()


def add_terms(
    path: str = "rules/naming.md",
    terms: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """
    Append new terms to naming rules dictionary.

    Args:
        path: Path to rules markdown file (defaults to rules/naming.md).
        terms: List of term objects, each containing: zh, en, abbr, optional category, optional comment.
    """
    if terms is None:
        terms = []
    resolved_path = resolve_project_path(path)
    return _add_terms(str(resolved_path), terms)


def organize(
    workfile: str,
    out_workfile: Optional[str] = None,
    rules_path: Optional[str] = None,
) -> dict[str, Any]:
    """
    Organize points in workfile by signal and address.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_workfile: Optional target path for organized workfile. Defaults to input workfile.
        rules_path: Optional path to rules markdown file.
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    rules_p = str(resolve_project_path(rules_path)) if rules_path else None
    wf = _organize(wf, rules=rules_p)

    target_out = resolve_project_path(out_workfile) if out_workfile else wf_path
    save_workfile(wf, target_out, overwrite=True)
    return {
        "success": True,
        "action": "organize",
        "workfile": str(target_out),
        "points_count": len(wf.points),
    }


def name_points(
    workfile: str,
    out_workfile: Optional[str] = None,
    rules_path: Optional[str] = None,
) -> dict[str, Any]:
    """
    Tokenize descriptions and name points.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_workfile: Optional target path for named workfile. Defaults to input workfile.
        rules_path: Optional path to rules markdown file.
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    rules_p = str(resolve_project_path(rules_path)) if rules_path else None
    wf = _name_points(wf, rules=rules_p)

    target_out = resolve_project_path(out_workfile) if out_workfile else wf_path
    save_workfile(wf, target_out, overwrite=True)
    return {
        "success": True,
        "action": "name",
        "workfile": str(target_out),
        "points_count": len(wf.points),
        "auto_named_count": sum(1 for p in wf.points if p.name_status == "auto"),
        "pending_count": sum(1 for p in wf.points if p.name_status == "pending"),
        "pending_terms_count": len(wf.pending_terms),
    }


def get_pending_terms(workfile: str) -> list[dict[str, Any]]:
    """
    Get pending terms from workfile.

    Args:
        workfile: Path to input workfile (*.points.json).
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    return _get_pending_terms(wf)


def set_names(
    workfile: str,
    names: list[dict[str, Any]],
    out_workfile: Optional[str] = None,
) -> dict[str, Any]:
    """
    Directly set names on points by ID.

    Args:
        workfile: Path to input workfile (*.points.json).
        names: List of objects, each with 'id' (e.g. 'P0001'), 'name' (e.g. 'DI_Pmp1_Run'), and optional 'status'.
        out_workfile: Optional target path. Defaults to input workfile.
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    wf = _set_names(wf, names)
    target_out = resolve_project_path(out_workfile) if out_workfile else wf_path
    save_workfile(wf, target_out, overwrite=True)
    return {
        "success": True,
        "action": "set_names",
        "workfile": str(target_out),
        "updated_count": len(names),
    }


def list_points(
    workfile: str,
    signal: Optional[str] = None,
    status: Optional[str] = None,
    has_issues: Optional[bool] = None,
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    """
    Filter and paginate points in workfile.

    Args:
        workfile: Path to input workfile (*.points.json).
        signal: Filter by signal ('DI', 'DO', 'AI', 'AO').
        status: Filter by name status ('auto', 'pending', 'confirmed', 'manual', 'ai').
        has_issues: Filter by whether point has validation issues (True for issues only, False for clean points).
        page: 1-based page index (default 1).
        page_size: Number of points per page (default 50).
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    return _list_points(
        workfile=wf,
        signal=signal,
        status=status,
        has_issues=has_issues,
        page=page,
        page_size=page_size,
    )


def validate(
    workfile: str,
    out_workfile: Optional[str] = None,
    rules_path: Optional[str] = None,
) -> dict[str, Any]:
    """
    Validate all points in workfile.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_workfile: Optional target path. Defaults to input workfile.
        rules_path: Optional path to rules markdown file.
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    rules_p = str(resolve_project_path(rules_path)) if rules_path else None
    res = _validate(wf, rules=rules_p)

    target_out = resolve_project_path(out_workfile) if out_workfile else wf_path
    save_workfile(wf, target_out, overwrite=True)
    return {
        "valid": res["valid"],
        "summary": res["summary"],
        "issues": res["issues"],
        "workfile": str(target_out),
    }


def export_tia(
    workfile: str,
    out_path: str,
    rules_path: Optional[str] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export points to Siemens TIA Portal V20 PLC Tags xlsx.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_path: Output file path (*.xlsx).
        rules_path: Optional rules markdown path.
        force: If True, proceed with export even if validation errors exist.
        overwrite: If True, overwrite destination file if it already exists.
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    target_out = resolve_project_path(out_path)
    target_out.parent.mkdir(parents=True, exist_ok=True)
    rules_p = str(resolve_project_path(rules_path)) if rules_path else None
    res = _export_tia(wf, target_out, rules=rules_p, force=force, overwrite=overwrite)
    save_workfile(wf, wf_path, overwrite=True)
    return res


def export_s7_200_smart(
    workfile: str,
    out_path: str,
    rules_path: Optional[str] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Export points as an S7-200 SMART symbol table xlsx (symbol, address, comment)."""
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    target_out = resolve_project_path(out_path)
    target_out.parent.mkdir(parents=True, exist_ok=True)
    rules_p = str(resolve_project_path(rules_path)) if rules_path else None
    res = _export_s7_200_smart(wf, target_out, rules=rules_p, force=force, overwrite=overwrite)
    save_workfile(wf, wf_path, overwrite=True)
    return res


def export_codesys(
    workfile: str,
    out_dir: str,
    rules_path: Optional[str] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export points to CODESYS 3.5.18 GVL (.st and .xml).

    Args:
        workfile: Path to input workfile (*.points.json).
        out_dir: Target directory or file path for output files.
        rules_path: Optional rules markdown path.
        force: If True, proceed with export even if validation errors exist.
        overwrite: If True, overwrite destination files if they already exist.
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    target_out = resolve_project_path(out_dir)
    rules_p = str(resolve_project_path(rules_path)) if rules_path else None
    res = _export_codesys(wf, target_out, rules=rules_p, force=force, overwrite=overwrite)
    save_workfile(wf, wf_path, overwrite=True)
    return res


def export_organized(
    workfile: str,
    out_path: str,
    rules_path: Optional[str] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export points to human review organized xlsx.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_path: Output Excel file path (*.xlsx).
        rules_path: Optional rules markdown path.
        force: If True, proceed with export even if validation errors exist.
        overwrite: If True, overwrite destination file if it already exists.
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    target_out = resolve_project_path(out_path)
    target_out.parent.mkdir(parents=True, exist_ok=True)
    rules_p = str(resolve_project_path(rules_path)) if rules_path else None
    res = _export_organized(wf, target_out, rules=rules_p, force=force, overwrite=overwrite)
    save_workfile(wf, wf_path, overwrite=True)
    return res


# ==============================================================================
# UI Specific Methods (12.1)
# ==============================================================================


def get_workfile(workfile: str) -> dict[str, Any]:
    """
    Retrieve complete workfile JSON data (all points, unpaginated) for UI table view.

    Args:
        workfile: Path to workfile (*.points.json).
    """
    wf_path = resolve_project_path(workfile)
    wf = load_workfile(wf_path)
    return wf.to_dict()


def list_workfiles(
    work_dir: Optional[str] = None,
    include_hidden: bool = False,
) -> dict[str, Any]:
    """
    Scan work/ directory for all *.points.json workfiles, extracting summary metadata.
    Sorted by last modified time descending. Corrupted files are skipped and listed in 'corrupted'.
    Workfiles hidden via hide_workfile are excluded unless include_hidden is True.

    Args:
        work_dir: Optional custom work directory path. Defaults to project work/.
        include_hidden: If True, also return workfiles listed in work/.recent-hidden.json.
    """
    target_dir = resolve_project_path(work_dir) if work_dir else _default_work_dir()
    if not target_dir.is_dir():
        return {"workfiles": [], "corrupted": [], "hidden_count": 0}

    hidden_names = _load_hidden_names(target_dir)
    hidden_count = 0

    workfile_items: list[dict[str, Any]] = []
    corrupted_items: list[dict[str, Any]] = []

    # Find all *.points.json in target_dir (recursively or directly)
    seen_paths = set()
    found_files = sorted(list(target_dir.glob("*.points.json")) + list(target_dir.glob("*/*.points.json")))

    for p in found_files:
        resolved_p = p.resolve()
        if resolved_p in seen_paths or not resolved_p.is_file():
            continue
        seen_paths.add(resolved_p)

        if not include_hidden and resolved_p.name in hidden_names:
            hidden_count += 1
            continue

        try:
            wf = load_workfile(resolved_p)
            st = resolved_p.stat()
            mtime_iso = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat()

            signal_counts: dict[str, int] = {}
            named_count = 0
            pending_count = 0
            issues_count = 0
            error_count = 0
            warning_count = 0

            for pt in wf.points:
                sig = (pt.signal or "UNKNOWN").upper()
                signal_counts[sig] = signal_counts.get(sig, 0) + 1

                if pt.name_status in ("auto", "confirmed", "manual", "ai") and pt.name:
                    named_count += 1
                else:
                    pending_count += 1

                issues_count += len(pt.issues)
                for iss in pt.issues:
                    if iss.level == "error":
                        error_count += 1
                    elif iss.level == "warning":
                        warning_count += 1

            workfile_items.append({
                "path": str(resolved_p),
                "filename": resolved_p.name,
                "source_file": (wf.source.path if wf.source else "") or "",
                "points_count": len(wf.points),
                "signal_counts": signal_counts,
                "named_count": named_count,
                "pending_count": pending_count,
                "issues_count": issues_count,
                "error_count": error_count,
                "warning_count": warning_count,
                "updated_at": mtime_iso,
                "_mtime": st.st_mtime,
            })
        except Exception as exc:
            corrupted_items.append({
                "path": str(resolved_p),
                "filename": resolved_p.name,
                "error": str(exc),
            })

    # Sort valid workfiles by modification time descending
    workfile_items.sort(key=lambda x: x["_mtime"], reverse=True)
    for item in workfile_items:
        del item["_mtime"]

    return {
        "workfiles": workfile_items,
        "corrupted": corrupted_items,
        "hidden_count": hidden_count,
    }


def hide_workfile(
    name: str,
    hidden: bool = True,
    work_dir: Optional[str] = None,
) -> dict[str, Any]:
    """
    Hide a workfile from the default list_workfiles view (file itself is kept),
    or unhide it again. The hidden list is stored in work/.recent-hidden.json.

    Args:
        name: Workfile name, filename, or path (e.g. 'sample-A', 'sample-A.points.json').
        hidden: True to hide, False to unhide.
        work_dir: Optional custom work directory path. Defaults to project work/.
    """
    filename = _normalize_workfile_filename(name)
    root = _get_work_root(work_dir)
    if _find_workfile_path(filename, root) is None:
        raise KernelError("FILE_NOT_FOUND", f"Workfile not found in work/: {filename!r}")
    names = _load_hidden_names(root)
    if hidden:
        names.add(filename)
    else:
        names.discard(filename)
    ordered = _save_hidden_names(names, root)
    return {
        "success": True,
        "name": filename,
        "hidden": bool(hidden),
        "hidden_count": len(ordered),
    }


def delete_workfile(
    name: str,
    work_dir: Optional[str] = None,
) -> dict[str, Any]:
    """
    Move a workfile (work/<name>.points.json plus the same-named export
    directory work/<name>/ when present) into work/.trash/<timestamp>/.
    The original source point-table file is never touched.

    Args:
        name: Workfile name, filename, or path (e.g. 'sample-A', 'sample-A.points.json').
        work_dir: Optional custom work directory path. Defaults to project work/.
    """
    filename = _normalize_workfile_filename(name)
    root = _get_work_root(work_dir)
    targets: list[str] = []
    wf_path = _find_workfile_path(filename, root)
    if wf_path is not None:
        targets.append(wf_path.resolve().relative_to(root).as_posix())
    stem = filename[: -len(_WORKFILE_SUFFIX)]
    export_dir = root / stem
    if export_dir.is_dir():
        targets.append(stem)
    if not targets:
        raise KernelError("FILE_NOT_FOUND", f"Workfile not found in work/: {filename!r}")
    res = _move_to_trash(targets, root)
    names = _load_hidden_names(root)
    if filename in names:
        names.discard(filename)
        _save_hidden_names(names, root)
    return {
        "success": True,
        "name": filename,
        "trash_dir": res["trash_dir"],
        "moved": res["moved"],
    }


def get_paths() -> dict[str, Any]:
    """
    Retrieve absolute filesystem paths for project root, user-data root,
    naming rules, profiles, work, and HMI project directories.

    The rules/profiles/work locations follow PLC_STUDIO_DATA / PLC_STUDIO_WORK
    when those environment variables are set (installed build); otherwise
    they fall back to the installed defaults (%APPDATA% / Documents) when
    running from installed resources, or to the project root (development).
    AI agents should call this tool and report these paths when the user asks
    where files went, instead of guessing directories.
    """
    root = get_project_root()
    return {
        "project_root": str(root.resolve()),
        "data_dir": str(_default_data_root().resolve()),
        "rules_path": str((rules_dir() / "naming.md").resolve()),
        "profiles_dir": str(profiles_dir().resolve()),
        "work_dir": str(_default_work_dir().resolve()),
    }


def detect_engineering_tools(
    siemens_root: Optional[str] = None,
    program_files: Optional[str] = None,
    program_files_x86: Optional[str] = None,
) -> dict[str, Any]:
    """
    Detect installed TIA Portal / CODESYS versions (read-only, Windows only).

    Args:
        siemens_root: Optional override for the Siemens Automation directory (test injection).
        program_files: Optional override for C:\\Program Files (test injection).
        program_files_x86: Optional override for C:\\Program Files (x86) (test injection).
    """
    return _detect_engineering_tools(
        siemens_root=siemens_root,
        program_files=program_files,
        program_files_x86=program_files_x86,
    )


# ==============================================================================
# 2. Methods Registry (35 Methods)
# ==============================================================================

API_METHODS: dict[str, Callable[..., Any]] = {
    "kernel_info": kernel_info,
    "inspect_workbook": inspect_workbook,
    "suggest_mapping": suggest_mapping,
    "save_profile": save_profile,
    "list_profiles": list_profiles,
    "load_points": load_points,
    "get_rules": get_rules,
    "organize": organize,
    "name_points": name_points,
    "get_pending_terms": get_pending_terms,
    "add_terms": add_terms,
    "set_names": set_names,
    "list_points": list_points,
    "validate": validate,
    "export_tia": export_tia,
    "export_codesys": export_codesys,
    "export_organized": export_organized,
    "get_workfile": get_workfile,
    "list_workfiles": list_workfiles,
    "hide_workfile": hide_workfile,
    "delete_workfile": delete_workfile,
    "get_paths": get_paths,
    "detect_engineering_tools": detect_engineering_tools,
}


# ==============================================================================
# 3. RPC Execution Engine
# ==============================================================================


class StdoutRedirector:
    """Redirect standard output to stderr while executing an RPC method."""

    def __enter__(self):
        self._real_stdout = sys.stdout
        sys.stdout = sys.stderr
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        sys.stdout = self._real_stdout


def execute_rpc(raw_input: Union[str, bytes]) -> dict[str, Any]:
    """
    Parse and execute a JSON-RPC request. Always returns a dict with 'ok': True/False.

    Request format:
        { "method": "<method_name>", "params": { ... } }

    Response format:
        Success: { "ok": True, "result": ... }
        Failure: { "ok": False, "error": { "code": "...", "message": "...", "detail": ... } }
    """
    if isinstance(raw_input, bytes):
        try:
            raw_input = raw_input.decode("utf-8")
        except UnicodeDecodeError as exc:
            return {
                "ok": False,
                "error": {
                    "code": "INVALID_ENCODING",
                    "message": f"Input must be UTF-8 encoded: {exc}",
                    "detail": None,
                },
            }

    stripped = raw_input.strip() if raw_input else ""
    if not stripped:
        return {
            "ok": False,
            "error": {
                "code": "INVALID_REQUEST",
                "message": "Empty request received",
                "detail": None,
            },
        }

    try:
        req = json.loads(stripped)
    except Exception as exc:
        return {
            "ok": False,
            "error": {
                "code": "INVALID_JSON",
                "message": f"Malformed JSON: {exc}",
                "detail": None,
            },
        }

    if not isinstance(req, dict):
        return {
            "ok": False,
            "error": {
                "code": "INVALID_REQUEST",
                "message": "RPC request must be a JSON object",
                "detail": None,
            },
        }

    method = req.get("method")
    if not method or not isinstance(method, str):
        return {
            "ok": False,
            "error": {
                "code": "INVALID_REQUEST",
                "message": "Missing or non-string 'method' in request",
                "detail": None,
            },
        }

    params = req.get("params")
    if params is None:
        params = {}
    elif not isinstance(params, dict):
        return {
            "ok": False,
            "error": {
                "code": "INVALID_PARAMS",
                "message": "'params' must be a JSON object (dictionary)",
                "detail": None,
            },
        }

    func = API_METHODS.get(method)
    if func is None:
        return {
            "ok": False,
            "error": {
                "code": "METHOD_NOT_FOUND",
                "message": f"Unknown method: {method!r}",
                "detail": {
                    "available_methods": sorted(list(API_METHODS.keys()))
                },
            },
        }

    try:
        with StdoutRedirector():
            result = func(**params)
        return {
            "ok": True,
            "result": result,
        }
    except KernelError as exc:
        return {
            "ok": False,
            "error": {
                "code": exc.code,
                "message": exc.message,
                "detail": exc.detail,
            },
        }
    except TypeError as exc:
        return {
            "ok": False,
            "error": {
                "code": "INVALID_PARAMS",
                "message": f"Invalid arguments for method {method!r}: {exc}",
                "detail": None,
            },
        }
    except Exception as exc:
        return {
            "ok": False,
            "error": {
                "code": "INTERNAL_ERROR",
                "message": str(exc),
                "detail": None,
            },
        }

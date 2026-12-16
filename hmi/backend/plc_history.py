"""Versions of a point table and what changed between two of them.

Importing a new version of a point table (create_workfile with `replace`) moves the old one to work/history.
Comparing matches points by address: a different name at the same address is a rename, the same name at another
address a move. The impact lists the devices touched and the variables of linked HMI projects that would break.
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from . import plc, plc_insight

router = APIRouter(prefix="/api/plc", dependencies=[Depends(plc.ready)])
FIELDS = ("name", "description", "signal", "data_type")
LIMIT = 200


def history_dir(pid: str) -> Path:
    return plc.work_dir(pid) / plc.HISTORY


def version_path(pid: str, ref: str) -> Path:
    """A current point table by name, or an archived one as history/<file>."""
    if ref.startswith(plc.HISTORY + "/"):
        name = ref[len(plc.HISTORY) + 1:]
        if not name.endswith(plc.SUFFIX) or "/" in name or "\\" in name or name.startswith("."):
            raise HTTPException(400, "历史版本名称无效")
        path = history_dir(pid) / name
        if not path.is_file():
            raise HTTPException(404, "历史版本不存在")
        return path
    return plc.workfile_path(pid, ref)


def read(path: Path) -> dict[str, Any]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        raise HTTPException(422, f"点表文件已损坏：{path.name}") from error


def saved_at(path: Path) -> str:
    return datetime.fromtimestamp(path.stat().st_mtime).astimezone().isoformat(timespec="seconds")


@router.get("/projects/{pid}/workfiles/{name}/history")
def list_history(pid: str, name: str):
    current = plc.workfile_path(pid, name)
    stem = name[: -len(plc.SUFFIX)]
    versions = []
    folder = history_dir(pid)
    for path in sorted(folder.glob(f"*{plc.SUFFIX}"), reverse=True) if folder.is_dir() else []:
        if path.name.split("@")[0] != stem:
            continue
        data = read(path)
        versions.append({"version": f"{plc.HISTORY}/{path.name}", "saved_at": saved_at(path),
                         "points": len(data.get("points") or []), "source": Path((data.get("source") or {}).get("path") or "").name})
    return {"workfile": name, "updated_at": saved_at(current), "versions": versions}


def brief(point: dict[str, Any]) -> dict[str, Any]:
    address = point.get("address") or {}
    return {"id": point.get("id"), "address": (address.get("raw") or "").strip(), "name": point.get("name") or "",
            "description": point.get("description") or "", "signal": point.get("signal"), "data_type": point.get("data_type") or "",
            "spare": bool(point.get("spare"))}


def compare_points(old: list[dict[str, Any]], new: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    def keyed(points):
        # A duplicated address (a table error) pairs up with its counterpart in order of appearance.
        out, loose, seen = {}, [], {}
        for p in points:
            key = plc.address_of(p)
            if key is None:
                loose.append(p)
                continue
            seen[key] = seen.get(key, 0) + 1
            out[(key, seen[key])] = p
        return out, loose

    before, loose_before = keyed(old)
    after, loose_after = keyed(new)
    result: dict[str, list[dict[str, Any]]] = {k: [] for k in ("added", "removed", "renamed", "changed", "moved", "spare_used", "spare_freed")}
    for key, p in after.items():
        q = before.get(key)
        if q is None:
            continue
        a, b = brief(q), brief(p)
        if a["spare"] != b["spare"]:
            result["spare_used" if a["spare"] else "spare_freed"].append({"before": a, "after": b})
            continue
        if a["name"] != b["name"] and a["name"] and b["name"]:
            result["renamed"].append({"before": a, "after": b})
        fields = [f for f in ("description", "signal", "data_type") if a[f] != b[f]]
        if fields:
            result["changed"].append({"before": a, "after": b, "fields": fields})
    added = [brief(p) for key, p in after.items() if key not in before] + [brief(p) for p in loose_after]
    removed = [brief(p) for key, p in before.items() if key not in after] + [brief(p) for p in loose_before]
    # The same name at another address is a move, not a removal and an addition.
    by_name = {r["name"].lower(): r for r in removed if r["name"]}
    for item in list(added):
        match = by_name.pop(item["name"].lower(), None) if item["name"] else None
        if match:
            result["moved"].append({"before": match, "after": item})
            added.remove(item)
            removed.remove(match)
    result["added"], result["removed"] = added, removed
    return result


def hmi_impact(pid: str, diff: dict[str, list[dict[str, Any]]]) -> list[dict[str, Any]]:
    """Variables of linked HMI projects that name a removed or renamed point, or carry a moved point's old address."""
    gone = {r["name"].lower(): "点已删除" for r in diff["removed"] if r["name"]}
    gone.update({r["before"]["name"].lower(): f"点已改名为 {r['after']['name']}" for r in diff["renamed"]})
    moved = {r["before"]["name"].lower(): f"地址由 {r['before']['address']} 改为 {r['after']['address']}" for r in diff["moved"]}
    changed_type = {r["after"]["name"].lower(): "信号或数据类型已变" for r in diff["changed"]
                    if {"signal", "data_type"} & set(r["fields"]) and r["after"]["name"]}
    out = []
    for linked in plc.linked_hmi_projects(pid):
        data = {}
        for folder in ("projects", "weintek-projects"):
            path = plc.store_root() / folder / f"{linked['id']}.json"
            if path.is_file():
                try:
                    data = json.loads(path.read_text(encoding="utf-8"))
                except ValueError:
                    data = {}
                break
        hits = []
        for v in data.get("variables", []):
            key = str(v.get("name", "")).lower()
            reason = gone.get(key) or moved.get(key) or changed_type.get(key)
            if reason:
                hits.append({"variable": v.get("name"), "address": v.get("address", ""), "change": reason})
        monitor = any(str(p.get("id", "")).startswith("iomon-") for p in data.get("pages", []))
        if hits or monitor:
            out.append({"project": linked["id"], "name": linked["name"], "variables": hits[:LIMIT], "variables_count": len(hits),
                        "io_monitor": monitor})
    return out


@router.get("/projects/{pid}/compare")
def compare(pid: str, base: str, target: str):
    old_path, new_path = version_path(pid, base), version_path(pid, target)
    old, new = read(old_path), read(new_path)
    diff = compare_points(old.get("points") or [], new.get("points") or [])
    categories = plc_insight.term_categories()
    devices: dict[str, set[str]] = {}
    for kind, items in diff.items():
        for item in items:
            for side in ("before", "after") if "after" in item else (None,):
                point = item[side] if side else item
                # brief() dropped tokens; look the device up from the full point.
                source = old if side == "before" or (side is None and kind == "removed") else new
                full = next((p for p in source.get("points") or [] if p.get("id") == point["id"]), None)
                device = plc_insight.device_of(full, categories) if full else ""
                if device:
                    devices.setdefault(device, set()).add(kind)
    counts = {k: len(v) for k, v in diff.items()}
    impact = hmi_impact(pid, diff)
    notes = ["按地址对应前后两版的点：同一地址名称不同为改名，同一名称地址不同为移位。"]
    if any(item["io_monitor"] for item in impact):
        notes.append("关联的画面工程有 IO 监控画面，点表变更后可重新生成（hmi_generate_io_monitor）。")
    return {
        "base": {"ref": base, "points": len(old.get("points") or []), "saved_at": saved_at(old_path)},
        "target": {"ref": target, "points": len(new.get("points") or []), "saved_at": saved_at(new_path)},
        "counts": counts, "unchanged": sum(1 for _ in new.get("points") or []) - counts["added"] - counts["moved"]
        - counts["renamed"] - counts["changed"] - counts["spare_used"] - counts["spare_freed"],
        **{k: v[:LIMIT] for k, v in diff.items()},
        "devices": [{"device": d, "changes": sorted(k)} for d, k in sorted(devices.items())],
        "hmi_projects": impact, "notes": notes,
    }

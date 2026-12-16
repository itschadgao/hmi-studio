"""Explicitly copy selected local experiments into one registered project."""
from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field

from . import (assemblies, cams, debug_packages as packages, motions, pid_loops, plc, pm_link, project_copy,
                sequences, sizings, timings, vsims)
from .storage import atomic_json
from .workspaces import DIRECTORY

MODELS = {
    "assemblies": assemblies.Assembly, "sequences": sequences.Sequence, "timings": timings.TimingChart,
    "motions": motions.Motion, "sizings": sizings.Sizing, "pid-loops": pid_loops.PidLoop, "cams": cams.CamProfile,
}


ParameterKind = Literal["path", "axes", "marks", "tension"]
Text = Annotated[str, Field(max_length=128)]


class Segment(packages.Strict):
    kind: Literal["line", "cw", "ccw"]
    x: Text
    y: Text
    r: Text


class Parameters(packages.Strict):
    fields: dict[Annotated[str, Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,39}$")], Text] = Field(max_length=128)
    rows: list[Segment] = Field(default_factory=list, max_length=2048)


class SaveParameters(Parameters):
    revision: packages.Hash | None


def _parameters(kind):
    path = plc.automation_path("parameters", kind + ".json")
    if not path.exists():
        return None
    if not path.is_file() or path.stat().st_size > 2 * packages.MIB:
        raise ValueError("参数文件异常，请检查项目目录")
    raw = path.read_bytes()
    return dict(**Parameters.model_validate_json(raw).model_dump(), revision=packages._hash(raw))


class Choice(packages.Strict):
    kind: Literal["vsims", "assemblies", "sequences", "timings", "motions", "sizings", "pid-loops", "cams"]
    id: pm_link.Short


class Transfer(packages.Strict):
    selected: list[Choice] = Field(min_length=1, max_length=256)
    review: packages.Hash | None = None


class LocalFiles(packages.Contents):
    """Extra local JSON types are never accepted as ZIP entries."""

    def include_cam(self, cid):
        return cid in self.selected_cams and super().include_cam(cid)

    def source(self, name):
        kind, _, filename = name.partition("/")
        if kind in MODELS and filename.endswith(".json") and packages.ID.fullmatch(filename[:-5]):
            return pm_link._plain(self.root / kind / filename)
        return super().source(name)

    def collect(self, selected):
        if len({(c.kind, c.id) for c in selected}) != len(selected):
            raise ValueError("请勿重复选择对象")
        self.selected_cams = {c.id for c in selected if c.kind == "cams"}
        for c in selected:
            if c.kind == "vsims":
                self.simulation(c.id)
            else:
                self.library(c.kind, c.id, MODELS[c.kind])
        return self


def _target(catalog, wid):
    folder = plc.store_root()
    if (catalog.get_store(wid).root != folder or folder.name != DIRECTORY
            or plc.automation_path() != folder / "plc"):
        raise HTTPException(409, "项目目录已变化，请重新选择项目")
    return folder


def _copy(data, destination):
    with tempfile.TemporaryDirectory(dir=destination, prefix=".transfer-") as tmp:
        stage = Path(tmp)
        for key, member in data.files.items():
            target = stage / key
            target.parent.mkdir(parents=True, exist_ok=True)
            with data.source(key).open("rb") as src, target.open("xb") as out:
                shutil.copyfileobj(src, out)
            if packages._digest(target) != member.sha256:
                raise HTTPException(409, "源文件已改变，请重新核对")
        # Only edit the private staging copy. Reuse the debug package remapping
        # for sequence ids, sensor origins, GLB metadata and saved reports.
        data.root = stage
        mapping = packages._prepare(data)
        packages._publish(data, mapping)


def create_router(catalog):
    router = APIRouter(prefix="/api/plc/project-data")

    @router.get("/parameters/{kind}")
    def parameters(kind: ParameterKind, request: Request):
        assemblies.window(request)
        with plc.lock:
            try:
                return _parameters(kind)
            except (ValueError, OSError) as exc:
                packages._invalid(exc)

    @router.post("/parameters/{kind}")
    def save_parameters(kind: ParameterKind, body: SaveParameters, request: Request):
        assemblies.window(request)
        with plc.lock:
            try:
                previous = _parameters(kind)
                if (previous or {}).get("revision") != body.revision:
                    raise HTTPException(409, "参数已在其他窗口更新，请重新载入后再保存")
                data = body.model_dump(exclude={"revision"})
                if len(packages._json(data)) > packages.MIB:
                    raise ValueError("参数数据过大，请减少路径段")
                atomic_json(plc.automation_path("parameters", kind + ".json"), data)
                return _parameters(kind)
            except (ValueError, OSError) as exc:
                packages._invalid(exc)

    @router.get("/sources")
    def sources(workspaceId: pm_link.Id, request: Request):
        assemblies.window(request)
        _target(catalog, workspaceId)
        with plc.automation_scope(None):
            lists = {
                "vsims": vsims.list_vsims()["vsims"], "sequences": sequences.list_sequences()["sequences"],
                "assemblies": assemblies.list_assemblies()["items"], "timings": timings.list_timings()["timings"],
                "motions": motions.list_motions()["motions"], "sizings": sizings.list_sizings()["sizings"],
                "pid-loops": pid_loops.list_loops()["loops"], "cams": cams.list_cams()["cams"],
            }
        return {"items": [
            dict(kind=kind, id=row["id"], name=row["name"], exists=os.path.lexists(packages._destination(kind, row["id"])))
            for kind, rows in lists.items() for row in rows if packages.ID.fullmatch(str(row.get("id", "")))
        ]}

    @router.post("/transfer")
    def transfer(workspaceId: pm_link.Id, body: Transfer, request: Request):
        assemblies.window(request)
        with catalog.lock, plc.lock:
            dest = _target(catalog, workspaceId)
            try:
                data = LocalFiles(plc.PLC_ROOT).collect(body.selected)
                params = body.model_copy(update={"review": None})
                scope = packages._hash(packages._json([workspaceId, str(dest)]))
                result = packages._preview(data, params, scope)
                if body.review:
                    packages._verify_review(body.review, result)
                    _target(catalog, workspaceId)
                    _copy(data, dest)
                    result["copied"] = True
                return result
            except (ValueError, TypeError, AttributeError, LookupError, OSError, RecursionError, OverflowError) as exc:
                packages._invalid(exc)

    @router.post("/copy")
    def copy_project(workspaceId: pm_link.Id, body: project_copy.CopyRequest, request: Request):
        assemblies.window(request)
        with catalog.lock:
            _target(catalog, workspaceId)
            with catalog.get_store(workspaceId).lock, plc.lock:
                try:
                    return project_copy.clone(catalog, workspaceId, body)
                except (ValueError, OSError, LookupError, TypeError, RecursionError) as exc:
                    packages._invalid(exc)

    return router

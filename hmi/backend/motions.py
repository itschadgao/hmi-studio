"""Point-to-point motion plans: axes with limits, synchronisation mode and timing.

Plans belong to the selected project: one JSON file per plan in <project data>/plc/motions. The editor, the curves and the
exports live in the desktop front end (app/desktop/src/plc/motion/engine.ts); this module validates, stores,
plans for agents (motion_engine.py) and writes exported files to disk.
"""
from __future__ import annotations

import json
import re
import secrets
import shutil
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator, model_validator

from . import motion_engine, plc

_ID = re.compile(r"^[0-9a-f]{12}$")
_PART = r"^[A-Za-z0-9_-]{1,32}$"
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')
BIG = 1e9


def motions_dir() -> Path:
    return plc.automation_path("motions")


def exports_root() -> Path:
    return plc.automation_path("exports", "motions")


class Axis(BaseModel):
    id: str = Field(pattern=_PART)
    name: str = Field(default="X", min_length=1, max_length=24)
    unit: str = Field(default="mm", max_length=8)
    start: float = Field(default=0, ge=-BIG, le=BIG)
    end: float = Field(default=100, ge=-BIG, le=BIG)
    vmax: float = Field(default=100, gt=0, le=BIG)
    amax: float = Field(default=1000, gt=0, le=BIG)
    dmax: float = Field(default=1000, gt=0, le=BIG)
    jerk: float = Field(default=0, ge=0, le=1e12)


class Motion(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=500)
    mode: Literal["independent", "sync", "linear"] = "independent"
    timeMode: Literal["fastest", "fixed"] = "fastest"
    duration: float = Field(default=1, gt=0, le=86_400)
    cycle: float = Field(default=4, gt=0, le=10_000)
    axes: list[Axis] = Field(default_factory=list, max_length=motion_engine.MAX_AXES)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("名称不能为空")
        return value

    @model_validator(mode="after")
    def unique_ids(self):
        ids = [a.id for a in self.axes]
        if len(set(ids)) != len(ids):
            raise ValueError("轴 id 重复")
        return self


class ExportBody(BaseModel):
    filename: str = Field(min_length=1, max_length=120)
    content: str = Field(max_length=8 * 1024 * 1024)


def _path(sid: str) -> Path:
    if not _ID.match(sid):
        raise HTTPException(404, "规划不存在")
    path = motions_dir() / f"{sid}.json"
    if not path.is_file():
        raise HTTPException(404, "规划不存在")
    return path


def _read(path: Path) -> dict:
    return json.loads(plc.automation_file(path).read_text(encoding="utf-8"))


def _write(sid: str, motion: Motion, created_at: str | None = None) -> dict:
    data = {"id": sid, **motion.model_dump(), "created_at": created_at or plc.now(), "updated_at": plc.now()}
    folder = motions_dir()
    folder.mkdir(parents=True, exist_ok=True)
    temp = plc.automation_file(folder / f".{sid}.json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(folder / f"{sid}.json")
    return data


def summary(data: dict) -> dict:
    try:
        total = motion_engine.rnd(motion_engine.plan(motion_engine.normalize(data))["time"], 4)
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        total = 0
    return {"id": data["id"], "name": data["name"], "mode": data.get("mode", ""), "axes": len(data.get("axes", [])), "time": total,
            "description": data.get("description", ""), "updated_at": data.get("updated_at", "")}


router = APIRouter(prefix="/api/plc/motions")


@router.get("")
def list_motions():
    folder = motions_dir()
    items = []
    if folder.is_dir():
        for path in folder.glob("*.json"):
            try:
                items.append(summary(_read(path)))
            except (OSError, ValueError, KeyError):
                continue
    items.sort(key=lambda c: c["updated_at"], reverse=True)
    return {"motions": items, "folder": str(folder)}


@router.post("/check")
def check_motion(motion: Motion):
    """Validate and plan without saving."""
    data = motion.model_dump()
    return {"motion": data, "analysis": motion_engine.summary(motion_engine.normalize(data))}


@router.post("")
def create_motion(motion: Motion):
    with plc.lock:
        return _write(secrets.token_hex(6), motion)


@router.get("/{sid}")
def get_motion(sid: str):
    return _read(_path(sid))


@router.get("/{sid}/analysis")
def analyse_motion(sid: str):
    return motion_engine.summary(motion_engine.normalize(Motion.model_validate(_read(_path(sid))).model_dump()))


@router.post("/{sid}")
def save_motion(sid: str, motion: Motion):
    with plc.lock:
        created = _read(_path(sid)).get("created_at")
        return _write(sid, motion, created)


@router.delete("/{sid}")
def delete_motion(sid: str):
    with plc.lock:
        path = _path(sid)
        trash = plc.automation_file(motions_dir() / ".trash")
        trash.mkdir(exist_ok=True)
        shutil.move(str(path), trash / f"{sid}-{datetime.now():%Y%m%d-%H%M%S}.json")
    return {"deleted": sid}


@router.post("/{sid}/exports")
def export_motion(sid: str, body: ExportBody):
    """Write one generated export (parameter sheet or setpoint CSV) under <project data>/plc/exports/motions/<time>-<name>/."""
    data = _read(_path(sid))
    filename = _UNSAFE.sub("_", body.filename).strip(" .") or "motion.txt"
    folder = exports_root() / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + _UNSAFE.sub("_", data["name"])[:40])
    plc.automation_file(folder).mkdir(parents=True, exist_ok=True)
    target = plc.automation_file(folder / filename)
    target.write_text(body.content, encoding="utf-8-sig" if filename.lower().endswith(".csv") else "utf-8", newline="")
    return {"file": str(target), "folder": str(folder)}


@router.post("/exports/reveal")
def reveal_exports():
    return plc.reveal(exports_root())

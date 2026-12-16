"""Machine timing charts: mechanisms, actions and their start conditions.

Charts belong to the selected project: one JSON file per chart in <project data>/plc/timings. The drawing and the
generated step block live in the desktop front end (app/desktop/src/plc/timing/engine.ts); this module
validates, stores, analyses for agents and writes generated files to disk.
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

from . import plc, timing_engine

MAX_ACTIONS = 200
MAX_MECHANISMS = 40
_ID = re.compile(r"^[0-9a-f]{12}$")
_PART = r"^[A-Za-z0-9_-]{1,32}$"
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def timings_dir() -> Path:
    return plc.automation_path("timings")


def exports_root() -> Path:
    return plc.automation_path("exports", "timings")


class Mechanism(BaseModel):
    id: str = Field(pattern=_PART)
    name: str = Field(min_length=1, max_length=40)
    kind: Literal["cylinder", "axis", "gripper", "vacuum", "conveyor", "signal", "other"] = "other"


class Dep(BaseModel):
    action: str = Field(pattern=_PART)
    edge: Literal["end", "start"] = "end"


class Action(BaseModel):
    id: str = Field(pattern=_PART)
    mechanism: str = Field(pattern=_PART)
    label: str = Field(default="", max_length=40)
    duration: float = Field(ge=0, le=3_600_000)
    delay: float = Field(default=0, ge=0, le=3_600_000)
    deps: list[Dep] = Field(default_factory=list, max_length=20)
    zone: str = Field(default="", max_length=32)
    code: str = Field(default="", max_length=32)


class TimingChart(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=500)
    targetCycle: float = Field(default=0, ge=0, le=3_600_000)
    blockName: str = Field(default="FB_Sequence", max_length=64)
    mechanisms: list[Mechanism] = Field(min_length=1, max_length=MAX_MECHANISMS)
    actions: list[Action] = Field(default_factory=list, max_length=MAX_ACTIONS)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("名称不能为空")
        return value

    @model_validator(mode="after")
    def unique_ids(self):
        for label, items in (("机构", self.mechanisms), ("动作", self.actions)):
            ids = [item.id for item in items]
            if len(set(ids)) != len(ids):
                raise ValueError(f"{label} id 重复")
        return self


class ExportBody(BaseModel):
    filename: str = Field(min_length=1, max_length=120)
    content: str = Field(max_length=8 * 1024 * 1024)


def _path(tid: str) -> Path:
    if not _ID.match(tid):
        raise HTTPException(404, "时序图不存在")
    path = timings_dir() / f"{tid}.json"
    if not path.is_file():
        raise HTTPException(404, "时序图不存在")
    return path


def _read(path: Path) -> dict:
    return json.loads(plc.automation_file(path).read_text(encoding="utf-8"))


def _write(tid: str, chart: TimingChart, created_at: str | None = None) -> dict:
    data = {"id": tid, **chart.model_dump(), "created_at": created_at or plc.now(), "updated_at": plc.now()}
    folder = timings_dir()
    folder.mkdir(parents=True, exist_ok=True)
    temp = plc.automation_file(folder / f".{tid}.json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(folder / f"{tid}.json")
    return data


def summary(data: dict) -> dict:
    try:
        cycle = timing_engine.analyze(data)["cycle"]
    except (KeyError, TypeError, ValueError):
        cycle = 0
    return {"id": data["id"], "name": data["name"], "targetCycle": data.get("targetCycle", 0), "cycle": cycle,
            "mechanisms": len(data.get("mechanisms", [])), "actions": len(data.get("actions", [])),
            "description": data.get("description", ""), "updated_at": data.get("updated_at", "")}


router = APIRouter(prefix="/api/plc/timings")


@router.get("")
def list_timings():
    folder = timings_dir()
    charts = []
    if folder.is_dir():
        for path in folder.glob("*.json"):
            try:
                charts.append(summary(_read(path)))
            except (OSError, ValueError, KeyError):
                continue
    charts.sort(key=lambda c: c["updated_at"], reverse=True)
    return {"timings": charts, "folder": str(folder)}


@router.post("/check")
def check_timing(chart: TimingChart):
    """Validate and schedule a chart without saving it."""
    data = chart.model_dump()
    return {"chart": data, "analysis": timing_engine.analyze(data)}


@router.post("")
def create_timing(chart: TimingChart):
    with plc.lock:
        return _write(secrets.token_hex(6), chart)


@router.get("/{tid}")
def get_timing(tid: str):
    return _read(_path(tid))


@router.get("/{tid}/analysis")
def analyse_timing(tid: str):
    return timing_engine.analyze(_read(_path(tid)))


@router.post("/{tid}")
def save_timing(tid: str, chart: TimingChart):
    with plc.lock:
        created = _read(_path(tid)).get("created_at")
        return _write(tid, chart, created)


@router.delete("/{tid}")
def delete_timing(tid: str):
    with plc.lock:
        path = _path(tid)
        trash = plc.automation_file(timings_dir() / ".trash")
        trash.mkdir(exist_ok=True)
        shutil.move(str(path), trash / f"{tid}-{datetime.now():%Y%m%d-%H%M%S}.json")
    return {"deleted": tid}


@router.post("/{tid}/exports")
def export_timing(tid: str, body: ExportBody):
    """Write one generated export (SCL, ST or CSV) under <project data>/plc/exports/timings/<time>-<name>/."""
    data = _read(_path(tid))
    filename = _UNSAFE.sub("_", body.filename).strip(" .") or "timing.txt"
    folder = exports_root() / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + _UNSAFE.sub("_", data["name"])[:40])
    plc.automation_file(folder).mkdir(parents=True, exist_ok=True)
    target = plc.automation_file(folder / filename)
    target.write_text(body.content, encoding="utf-8-sig" if filename.lower().endswith(".csv") else "utf-8", newline="")
    return {"file": str(target), "folder": str(folder)}


@router.post("/exports/reveal")
def reveal_exports():
    return plc.reveal(exports_root())

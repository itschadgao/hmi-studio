"""PID loop studies: process model, controller, test scenario and tuning reference.

Loops belong to the selected project: one JSON file per loop in <project data>/plc/pid-loops. The editor, the generated
blocks and the parameter sheet live in the desktop front end (app/desktop/src/plc/pid/engine.ts); this module
validates, stores, simulates for agents (pid_engine.py) and writes exported files to disk.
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
from pydantic import BaseModel, Field, field_validator

from . import pid_engine, plc

_ID = re.compile(r"^[0-9a-f]{12}$")
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')
BIG = 1e9
DAY = 86_400.0


def loops_dir() -> Path:
    return plc.automation_path("pid-loops")


def exports_root() -> Path:
    return plc.automation_path("exports", "pid-loops")


class Process(BaseModel):
    kind: Literal["fopdt", "sopdt", "integrating"] = "fopdt"
    gain: float = Field(default=1, ge=-BIG, le=BIG)
    t1: float = Field(default=10, ge=0, le=DAY)
    t2: float = Field(default=0, ge=0, le=DAY)
    deadTime: float = Field(default=1, ge=0, le=DAY)


class Controller(BaseModel):
    kp: float = Field(default=1, ge=-BIG, le=BIG)
    ti: float = Field(default=10, ge=0, le=DAY)
    td: float = Field(default=0, ge=0, le=DAY)
    n: float = Field(default=10, gt=0, le=1000)
    b: float = Field(default=1, ge=0, le=1)
    dOnPv: bool = True
    ts: float = Field(default=0.1, gt=0, le=3600)
    outMin: float = Field(default=0, ge=-BIG, le=BIG)
    outMax: float = Field(default=100, ge=-BIG, le=BIG)


class Scenario(BaseModel):
    pv0: float = Field(default=0, ge=-BIG, le=BIG)
    u0: float = Field(default=0, ge=-BIG, le=BIG)
    setpoint: float = Field(default=10, ge=-BIG, le=BIG)
    stepAt: float = Field(default=1, ge=0, le=30 * DAY)
    disturbance: float = Field(default=0, ge=-BIG, le=BIG)
    disturbanceAt: float = Field(default=0, ge=0, le=30 * DAY)
    noise: float = Field(default=0, ge=0, le=BIG)
    duration: float = Field(default=60, gt=0, le=30 * DAY)


class Gains(BaseModel):
    kp: float = Field(ge=-BIG, le=BIG)
    ti: float = Field(ge=0, le=DAY)
    td: float = Field(ge=0, le=DAY)


class PidLoop(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=500)
    unit: str = Field(default="", max_length=16)
    pvSpan: float = Field(default=100, gt=0, le=BIG)
    blockName: str = Field(default="FB_PID", max_length=64)
    process: Process = Field(default_factory=Process)
    controller: Controller = Field(default_factory=Controller)
    scenario: Scenario = Field(default_factory=Scenario)
    lambda_: float = Field(default=0, ge=0, le=DAY, alias="lambda")
    reference: Gains | None = None

    model_config = {"populate_by_name": True}

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("名称不能为空")
        return value

    def dump(self) -> dict:
        return self.model_dump(by_alias=True)


class ExportBody(BaseModel):
    filename: str = Field(min_length=1, max_length=120)
    content: str = Field(max_length=8 * 1024 * 1024)


def _path(sid: str) -> Path:
    if not _ID.match(sid):
        raise HTTPException(404, "回路不存在")
    path = loops_dir() / f"{sid}.json"
    if not path.is_file():
        raise HTTPException(404, "回路不存在")
    return path


def _read(path: Path) -> dict:
    return json.loads(plc.automation_file(path).read_text(encoding="utf-8"))


def _write(sid: str, loop: PidLoop, created_at: str | None = None) -> dict:
    data = {"id": sid, **loop.dump(), "created_at": created_at or plc.now(), "updated_at": plc.now()}
    folder = loops_dir()
    folder.mkdir(parents=True, exist_ok=True)
    temp = plc.automation_file(folder / f".{sid}.json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(folder / f"{sid}.json")
    return data


def summary(data: dict) -> dict:
    p, c = data.get("process", {}), data.get("controller", {})
    return {"id": data["id"], "name": data["name"], "kind": p.get("kind", ""), "unit": data.get("unit", ""),
            "kp": c.get("kp", 0), "ti": c.get("ti", 0), "td": c.get("td", 0),
            "description": data.get("description", ""), "updated_at": data.get("updated_at", "")}


router = APIRouter(prefix="/api/plc/pid-loops")


@router.get("")
def list_loops():
    folder = loops_dir()
    items = []
    if folder.is_dir():
        for path in folder.glob("*.json"):
            try:
                items.append(summary(_read(path)))
            except (OSError, ValueError, KeyError):
                continue
    items.sort(key=lambda c: c["updated_at"], reverse=True)
    return {"loops": items, "folder": str(folder)}


@router.post("/check")
def check_loop(loop: PidLoop):
    """Validate and simulate a loop without saving it."""
    data = loop.dump()
    return {"loop": data, "analysis": pid_engine.summary(pid_engine.normalize(data))}


@router.post("")
def create_loop(loop: PidLoop):
    with plc.lock:
        return _write(secrets.token_hex(6), loop)


@router.get("/{sid}")
def get_loop(sid: str):
    return _read(_path(sid))


@router.get("/{sid}/analysis")
def analyse_loop(sid: str):
    return pid_engine.summary(pid_engine.normalize(PidLoop.model_validate(_read(_path(sid))).dump()))


@router.post("/{sid}")
def save_loop(sid: str, loop: PidLoop):
    with plc.lock:
        created = _read(_path(sid)).get("created_at")
        return _write(sid, loop, created)


@router.delete("/{sid}")
def delete_loop(sid: str):
    with plc.lock:
        path = _path(sid)
        trash = plc.automation_file(loops_dir() / ".trash")
        trash.mkdir(exist_ok=True)
        shutil.move(str(path), trash / f"{sid}-{datetime.now():%Y%m%d-%H%M%S}.json")
    return {"deleted": sid}


@router.post("/{sid}/exports")
def export_loop(sid: str, body: ExportBody):
    """Write one generated export (block, parameter sheet or CSV) under <project data>/plc/exports/pid-loops/<time>-<name>/."""
    data = _read(_path(sid))
    filename = _UNSAFE.sub("_", body.filename).strip(" .") or "pid.txt"
    folder = exports_root() / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + _UNSAFE.sub("_", data["name"])[:40])
    plc.automation_file(folder).mkdir(parents=True, exist_ok=True)
    target = plc.automation_file(folder / filename)
    target.write_text(body.content, encoding="utf-8-sig" if filename.lower().endswith(".csv") else "utf-8", newline="")
    return {"file": str(target), "folder": str(folder)}


@router.post("/exports/reveal")
def reveal_exports():
    return plc.reveal(exports_root())

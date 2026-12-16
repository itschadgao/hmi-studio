"""Servo sizing studies: mechanism, drive, one motion cycle and candidate motors.

Studies belong to the selected project: one JSON file per study in <project data>/plc/sizings. The editor and the
report live in the desktop front end (app/desktop/src/plc/sizing/engine.ts); this module validates, stores,
calculates for agents (sizing_engine.py) and writes exported files to disk.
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

from . import plc, sizing_engine

MAX_MOVES = 60
MAX_MOTORS = 20
_ID = re.compile(r"^[0-9a-f]{12}$")
_PART = r"^[A-Za-z0-9_-]{1,32}$"
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')
BIG = 1e9


def sizings_dir() -> Path:
    return plc.automation_path("sizings")


def exports_root() -> Path:
    return plc.automation_path("exports", "sizings")


class Mechanism(BaseModel):
    kind: Literal["ballscrew", "belt", "rack", "rotary"] = "ballscrew"
    mass: float = Field(default=10, ge=0, le=100_000)
    angle: float = Field(default=0, ge=-90, le=90)
    friction: float = Field(default=0.05, ge=0, le=2)
    efficiency: float = Field(default=0.9, ge=0, le=1)
    force: float = Field(default=0, ge=-BIG, le=BIG)
    lead: float = Field(default=10, ge=0, le=10_000)
    screwDiameter: float = Field(default=16, ge=0, le=1000)
    screwLength: float = Field(default=500, ge=0, le=20_000)
    pulleyDiameter: float = Field(default=40, ge=0, le=10_000)
    pulleyInertia: float = Field(default=1, ge=0, le=BIG)
    beltMass: float = Field(default=0.3, ge=0, le=10_000)
    loadInertia: float = Field(default=100, ge=0, le=BIG)
    frictionTorque: float = Field(default=0, ge=0, le=BIG)


class Drive(BaseModel):
    ratio: float = Field(default=1, gt=0, le=10_000)
    gearEfficiency: float = Field(default=1, ge=0, le=1)
    gearInertia: float = Field(default=0, ge=0, le=BIG)
    couplingInertia: float = Field(default=0.1, ge=0, le=BIG)


class Move(BaseModel):
    id: str = Field(pattern=_PART)
    kind: Literal["move", "dwell"] = "move"
    distance: float = Field(default=0, ge=-BIG, le=BIG)
    time: float = Field(default=0, ge=0, le=3_600_000)
    accel: float = Field(default=0, ge=0, le=3_600_000)


class Motor(BaseModel):
    id: str = Field(pattern=_PART)
    name: str = Field(default="电机", max_length=40)
    ratedPower: float = Field(default=0, ge=0, le=BIG)
    ratedTorque: float = Field(default=0, ge=0, le=BIG)
    peakTorque: float = Field(default=0, ge=0, le=BIG)
    ratedSpeed: float = Field(default=0, ge=0, le=100_000)
    maxSpeed: float = Field(default=0, ge=0, le=100_000)
    inertia: float = Field(default=0, ge=0, le=BIG)


class Sizing(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=500)
    mechanism: Mechanism = Field(default_factory=Mechanism)
    drive: Drive = Field(default_factory=Drive)
    moves: list[Move] = Field(default_factory=list, max_length=MAX_MOVES)
    motors: list[Motor] = Field(default_factory=list, max_length=MAX_MOTORS)
    selected: str = Field(default="", max_length=32)
    safety: float = Field(default=1.5, gt=0, le=10)
    inertiaLimit: float = Field(default=10, gt=0, le=1000)
    brake: bool = False

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("名称不能为空")
        return value

    @model_validator(mode="after")
    def unique_ids(self):
        for label, items in (("运动段", self.moves), ("电机", self.motors)):
            ids = [item.id for item in items]
            if len(set(ids)) != len(ids):
                raise ValueError(f"{label} id 重复")
        return self


class ExportBody(BaseModel):
    filename: str = Field(min_length=1, max_length=120)
    content: str = Field(max_length=8 * 1024 * 1024)


def _path(sid: str) -> Path:
    if not _ID.match(sid):
        raise HTTPException(404, "选型不存在")
    path = sizings_dir() / f"{sid}.json"
    if not path.is_file():
        raise HTTPException(404, "选型不存在")
    return path


def _read(path: Path) -> dict:
    return json.loads(plc.automation_file(path).read_text(encoding="utf-8"))


def _write(sid: str, sizing: Sizing, created_at: str | None = None) -> dict:
    data = {"id": sid, **sizing.model_dump(), "created_at": created_at or plc.now(), "updated_at": plc.now()}
    folder = sizings_dir()
    folder.mkdir(parents=True, exist_ok=True)
    temp = plc.automation_file(folder / f".{sid}.json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(folder / f"{sid}.json")
    return data


def summary(data: dict) -> dict:
    motor = next((m["name"] for m in data.get("motors", []) if m["id"] == data.get("selected")), "")
    try:
        result = sizing_engine.analyze(Sizing.model_validate(data).model_dump())
        peak, speed = sizing_engine.rnd(result["peak"]), sizing_engine.rnd(result["maxSpeed"], 0)
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        peak = speed = 0
    return {"id": data["id"], "name": data["name"], "kind": data.get("mechanism", {}).get("kind", ""), "motor": motor,
            "peak": peak, "maxSpeed": speed, "description": data.get("description", ""), "updated_at": data.get("updated_at", "")}


router = APIRouter(prefix="/api/plc/sizings")


@router.get("")
def list_sizings():
    folder = sizings_dir()
    items = []
    if folder.is_dir():
        for path in folder.glob("*.json"):
            try:
                items.append(summary(_read(path)))
            except (OSError, ValueError, KeyError):
                continue
    items.sort(key=lambda c: c["updated_at"], reverse=True)
    return {"sizings": items, "folder": str(folder)}


@router.post("/check")
def check_sizing(sizing: Sizing):
    """Validate and calculate a study without saving it."""
    data = sizing.model_dump()
    return {"sizing": data, "analysis": sizing_engine.summary(sizing_engine.analyze(data))}


@router.post("")
def create_sizing(sizing: Sizing):
    with plc.lock:
        return _write(secrets.token_hex(6), sizing)


@router.get("/{sid}")
def get_sizing(sid: str):
    return _read(_path(sid))


@router.get("/{sid}/analysis")
def analyse_sizing(sid: str):
    return sizing_engine.summary(sizing_engine.analyze(Sizing.model_validate(_read(_path(sid))).model_dump()))


@router.post("/{sid}")
def save_sizing(sid: str, sizing: Sizing):
    with plc.lock:
        created = _read(_path(sid)).get("created_at")
        return _write(sid, sizing, created)


@router.delete("/{sid}")
def delete_sizing(sid: str):
    with plc.lock:
        path = _path(sid)
        trash = plc.automation_file(sizings_dir() / ".trash")
        trash.mkdir(exist_ok=True)
        shutil.move(str(path), trash / f"{sid}-{datetime.now():%Y%m%d-%H%M%S}.json")
    return {"deleted": sid}


@router.post("/{sid}/exports")
def export_sizing(sid: str, body: ExportBody):
    """Write one generated export (report or CSV) under <project data>/plc/exports/sizings/<time>-<name>/."""
    data = _read(_path(sid))
    filename = _UNSAFE.sub("_", body.filename).strip(" .") or "sizing.txt"
    folder = exports_root() / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + _UNSAFE.sub("_", data["name"])[:40])
    plc.automation_file(folder).mkdir(parents=True, exist_ok=True)
    target = plc.automation_file(folder / filename)
    target.write_text(body.content, encoding="utf-8-sig" if filename.lower().endswith(".csv") else "utf-8", newline="")
    return {"file": str(target), "folder": str(folder)}


@router.post("/exports/reveal")
def reveal_exports():
    return plc.reveal(exports_root())

"""Electronic cam profiles, ported from PLC Studio's cam curve editor.

Profiles belong to the selected project: one JSON file per cam in <project data>/plc/cams.
The curve maths and the PLC export texts live in the desktop front end (app/desktop/src/plc/cam/engine.ts);
this module only validates, stores and writes the generated files to disk.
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
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import cam_engine, plc

CURVES = ("quintic", "poly7", "cycloidal", "modified_sine", "modified_trapezoid", "harmonic", "cubic", "parabolic", "linear", "dwell")
MAX_POINTS = 40
_ID = re.compile(r"^[0-9a-f]{12}$")
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def cams_dir() -> Path:
    return plc.automation_path("cams")


def exports_root() -> Path:
    return plc.automation_path("exports", "cams")


class CamPoint(BaseModel):
    x: float
    y: float
    curve: Literal[CURVES] | None = None  # type: ignore[valid-type]


class CamCoupling(BaseModel):
    """phase = masterScale * master + phaseOffset, slave = slaveScale * cam(phase) + slaveOffset. A relative axis counts
    from its position at the moment of coupling (masterStart, slaveStart)."""
    model_config = ConfigDict(allow_inf_nan=False)
    masterMode: Literal["absolute", "relative"] = "absolute"
    slaveMode: Literal["absolute", "relative"] = "absolute"
    periodic: bool = True
    masterStart: float = 0
    slaveStart: float = 0
    phaseOffset: float = 0
    slaveOffset: float = 0
    masterScale: float = Field(ge=0.001, le=1000, default=1)
    slaveScale: float = 1

    @field_validator("slaveScale")
    @classmethod
    def nonzero(cls, value: float) -> float:
        if value == 0:
            raise ValueError("从轴缩放不能为 0")
        return value


class CamTappet(BaseModel):
    """A cam switch: on from phase `on` to `off`, or for `duration` ms from `on`. Lead times in ms."""
    model_config = ConfigDict(allow_inf_nan=False)
    track: int = Field(ge=1, le=32)
    name: str = Field(default="", max_length=40)
    mode: Literal["phase", "time"] = "phase"
    on: float = Field(ge=0)
    off: float = Field(ge=0, default=0)
    duration: float = Field(ge=1, le=60_000, default=50)
    leadOn: float = Field(ge=0, le=1000, default=0)
    leadOff: float = Field(ge=0, le=1000, default=0)


class CamProfile(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    cycle: float = Field(gt=0, le=1_000_000)
    unit: Literal["mm", "deg", "pulse"] = "mm"
    rpm: float = Field(ge=1, le=60_000)
    sampleCount: int = Field(ge=16, le=10_000)
    vLimit: float = Field(ge=0, default=0)
    aLimit: float = Field(ge=0, default=0)
    mechType: Literal["screw", "direct"] = "screw"
    pulsePerUnit: float | None = Field(gt=0, allow_inf_nan=False, default=None)
    screwLead: float = Field(ge=0.1, default=10)
    loadMass: float = Field(ge=0.01, default=15)
    description: str = Field(default="", max_length=500)
    points: list[CamPoint] = Field(min_length=2, max_length=MAX_POINTS)
    coupling: CamCoupling | None = None
    tappets: list[CamTappet] = Field(default=[], max_length=32)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("名称不能为空")
        return value

    @model_validator(mode="after")
    def check_points(self):
        points = self.points
        if abs(points[0].x) > 1e-6 or abs(points[-1].x - self.cycle) > 1e-6:
            raise ValueError("第一个节点必须在 0，最后一个节点必须在主轴周期上")
        if any(b.x <= a.x for a, b in zip(points, points[1:])):
            raise ValueError("节点的主轴相位必须严格递增")
        for point in points[:-1]:
            if point.curve is None:
                point.curve = "quintic"
        points[-1].curve = None
        if any(t.on > self.cycle + 1e-6 or t.off > self.cycle + 1e-6 for t in self.tappets):
            raise ValueError("挺杆的接通和断开相位须在 0 到主轴周期之间")
        return self


class ExportBody(BaseModel):
    filename: str = Field(min_length=1, max_length=120)
    content: str = Field(max_length=8 * 1024 * 1024)


def _path(cid: str) -> Path:
    if not _ID.match(cid):
        raise HTTPException(404, "凸轮曲线不存在")
    path = plc.automation_file(cams_dir() / f"{cid}.json")
    if not path.is_file():
        raise HTTPException(404, "凸轮曲线不存在")
    return path


def _read(path: Path) -> dict:
    return json.loads(plc.automation_file(path).read_text(encoding="utf-8"))


def _write(cid: str, profile: CamProfile, created_at: str | None = None) -> dict:
    data = {"id": cid, **profile.model_dump(), "created_at": created_at or plc.now(), "updated_at": plc.now()}
    folder = cams_dir()
    folder.mkdir(parents=True, exist_ok=True)
    temp = plc.automation_file(folder / f".{cid}.json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(plc.automation_file(folder / f"{cid}.json"))
    return data


def summary(data: dict) -> dict:
    points = data.get("points", [])
    return {
        "id": data["id"], "name": data["name"], "cycle": data["cycle"], "unit": data["unit"], "rpm": data["rpm"],
        "segments": max(0, len(points) - 1), "description": data.get("description", ""), "updated_at": data.get("updated_at", ""),
    }


router = APIRouter(prefix="/api/plc/cams")


@router.get("")
def list_cams():
    folder = cams_dir()
    cams = []
    if folder.is_dir():
        for path in folder.glob("*.json"):
            try:
                cams.append(summary(_read(path)))
            except (OSError, ValueError, KeyError):
                continue
    cams.sort(key=lambda c: c["updated_at"], reverse=True)
    return {"cams": cams, "folder": str(folder)}


@router.post("/check")
def check_cam(profile: CamProfile, samples: int = 0):
    """Validate and analyse a profile without saving it: segment figures, peaks, drive load and diagnosis."""
    data = profile.model_dump()
    return {"profile": data, **cam_engine.analyze(data, samples)}


@router.post("")
def create_cam(profile: CamProfile):
    with plc.lock:
        return _write(secrets.token_hex(6), profile)


@router.get("/{cid}")
def get_cam(cid: str):
    return _read(_path(cid))


@router.get("/{cid}/analysis")
def analyse_cam(cid: str, samples: int = 0):
    return cam_engine.analyze(_read(_path(cid)), samples)


@router.post("/{cid}")
def save_cam(cid: str, profile: CamProfile):
    with plc.lock:
        created = _read(_path(cid)).get("created_at")
        return _write(cid, profile, created)


@router.delete("/{cid}")
def delete_cam(cid: str):
    with plc.lock:
        path = _path(cid)
        trash = plc.automation_file(cams_dir() / ".trash")
        trash.mkdir(exist_ok=True)
        shutil.move(str(path), trash / f"{cid}-{datetime.now():%Y%m%d-%H%M%S}.json")
    return {"deleted": cid}


@router.post("/{cid}/exports")
def export_cam(cid: str, body: ExportBody):
    """Write one generated export under <project data>/plc/exports/cams/<time>-<name>/."""
    data = _read(_path(cid))
    filename = _UNSAFE.sub("_", body.filename).strip(" .") or "cam.txt"
    export_name = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + _UNSAFE.sub("_", data["name"])[:40]
    folder = plc.automation_file(exports_root() / export_name)
    folder.mkdir(parents=True, exist_ok=True)
    target = plc.automation_file(folder / filename)
    # CSV opens in Excel only with a BOM; source files stay plain UTF-8 for TIA Portal and CODESYS.
    target.write_text(body.content, encoding="utf-8-sig" if filename.lower().endswith(".csv") else "utf-8", newline="")
    return {"file": str(target), "folder": str(folder)}


@router.post("/exports/reveal")
def reveal_exports():
    return plc.reveal(exports_root())

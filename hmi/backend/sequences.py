"""Step sequences (SFC with alternative branches): steps, transitions and the variables they use.

Sequences belong to the selected project: one JSON file per sequence in <project data>/plc/sequences.
The expression parser, simulator and generated state machine live in the desktop front end
(app/desktop/src/plc/sequence/engine.ts); this module validates, stores, checks structure for agents and
writes generated files to disk.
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

from . import plc, sequence_engine

MAX_STEPS = 200
MAX_TRANSITIONS = 400
MAX_VARIABLES = 300
MAX_RULES = 200
_ID = re.compile(r"^[0-9a-f]{12}$")
_PART = r"^[A-Za-z0-9_-]{1,32}$"
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def sequences_dir() -> Path:
    return plc.automation_path("sequences")


def exports_root() -> Path:
    return plc.automation_path("exports", "sequences")


class Variable(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    type: Literal["Bool", "Int", "DInt", "Real", "Time"] = "Bool"
    dir: Literal["input", "output", "static"] = "static"
    comment: str = Field(default="", max_length=120)
    address: str = Field(default="", max_length=40)


class StepAction(BaseModel):
    qualifier: Literal["N", "S", "R", "P"]
    target: str = Field(default="", max_length=64)
    value: str = Field(default="", max_length=500)


class Step(BaseModel):
    id: str = Field(pattern=_PART)
    no: int = Field(ge=1, le=9999)
    name: str = Field(default="", max_length=40)
    comment: str = Field(default="", max_length=200)
    timeout: float = Field(default=0, ge=0, le=86_400_000)
    actions: list[StepAction] = Field(default_factory=list, max_length=40)


class Transition(BaseModel):
    id: str = Field(pattern=_PART)
    from_: str = Field(alias="from", pattern=_PART)
    to: str = Field(pattern=_PART)
    condition: str = Field(default="", max_length=1000)
    comment: str = Field(default="", max_length=200)

    model_config = {"populate_by_name": True}


class Rule(BaseModel):
    """One line of always-on logic: it runs on every scan, whatever the active step is."""
    id: str = Field(pattern=_PART)
    output: str = Field(default="", max_length=64)
    mode: Literal["direct", "latch", "delay", "count"] = "direct"
    on: str = Field(default="", max_length=1000)
    off: str = Field(default="", max_length=1000)
    time: int = Field(default=0, ge=0, le=86_400_000)
    limit: int = Field(default=0, ge=0, le=1_000_000)
    comment: str = Field(default="", max_length=200)


class Sequence(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=500)
    blockName: str = Field(default="FB_Sequence", max_length=64)
    initial: str = Field(default="", max_length=32)
    variables: list[Variable] = Field(default_factory=list, max_length=MAX_VARIABLES)
    steps: list[Step] = Field(min_length=1, max_length=MAX_STEPS)
    transitions: list[Transition] = Field(default_factory=list, max_length=MAX_TRANSITIONS)
    rules: list[Rule] = Field(default_factory=list, max_length=MAX_RULES)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("名称不能为空")
        return value

    @model_validator(mode="after")
    def unique_ids(self):
        for label, items in (("步", self.steps), ("转移", self.transitions), ("常驻逻辑", self.rules)):
            ids = [item.id for item in items]
            if len(set(ids)) != len(ids):
                raise ValueError(f"{label} id 重复")
        if not self.initial:
            self.initial = self.steps[0].id
        return self

    def dump(self) -> dict:
        return self.model_dump(by_alias=True)


class ExportBody(BaseModel):
    filename: str = Field(min_length=1, max_length=120)
    content: str = Field(max_length=8 * 1024 * 1024)


def _path(sid: str) -> Path:
    if not _ID.match(sid):
        raise HTTPException(404, "逻辑不存在")
    path = sequences_dir() / f"{sid}.json"
    if not path.is_file():
        raise HTTPException(404, "逻辑不存在")
    return path


def _read(path: Path) -> dict:
    return json.loads(plc.automation_file(path).read_text(encoding="utf-8"))


def _write(sid: str, seq: Sequence, created_at: str | None = None) -> dict:
    created_at = created_at or plc.now()
    # Virtual commissioning compares this revision with the one used for a run.
    updated_at = datetime.now().astimezone().isoformat(timespec="microseconds")
    data = {"id": sid, **seq.dump(), "created_at": created_at, "updated_at": updated_at}
    folder = sequences_dir()
    folder.mkdir(parents=True, exist_ok=True)
    temp = plc.automation_file(folder / f".{sid}.json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(folder / f"{sid}.json")
    return data


def summary(data: dict) -> dict:
    try:
        errors = sequence_engine.check(data)["errors"]
    except (KeyError, TypeError, ValueError):
        errors = 0
    return {"id": data["id"], "name": data["name"], "steps": len(data.get("steps", [])),
            "transitions": len(data.get("transitions", [])), "rules": len(data.get("rules", [])), "variables": len(data.get("variables", [])),
            "errors": errors, "description": data.get("description", ""), "updated_at": data.get("updated_at", "")}


router = APIRouter(prefix="/api/plc/sequences")


@router.get("")
def list_sequences():
    folder = sequences_dir()
    items = []
    if folder.is_dir():
        for path in folder.glob("*.json"):
            try:
                items.append(summary(_read(path)))
            except (OSError, ValueError, KeyError):
                continue
    items.sort(key=lambda c: c["updated_at"], reverse=True)
    return {"sequences": items, "folder": str(folder)}


@router.post("/check")
def check_sequence(seq: Sequence):
    """Validate and check a sequence without saving it."""
    data = seq.dump()
    return {"sequence": data, "check": sequence_engine.check(data)}


@router.post("")
def create_sequence(seq: Sequence):
    with plc.lock:
        return _write(secrets.token_hex(6), seq)


@router.get("/{sid}")
def get_sequence(sid: str):
    return _read(_path(sid))


@router.get("/{sid}/check")
def check_saved(sid: str):
    return sequence_engine.check(_read(_path(sid)))


@router.post("/{sid}")
def save_sequence(sid: str, seq: Sequence):
    from . import line
    with plc.lock:
        created = _read(_path(sid)).get("created_at")
        with line.follow(sequence=sid):
            return _write(sid, seq, created)


def discard(sid: str) -> None:
    """Move a sequence to the recovery folder. The caller holds plc.lock."""
    path = _path(sid)
    trash = plc.automation_file(sequences_dir() / ".trash")
    trash.mkdir(exist_ok=True)
    shutil.move(str(path), trash / f"{sid}-{datetime.now():%Y%m%d-%H%M%S}.json")


@router.delete("/{sid}")
def delete_sequence(sid: str):
    with plc.lock:
        discard(sid)
    return {"deleted": sid}


@router.post("/{sid}/exports")
def export_sequence(sid: str, body: ExportBody):
    """Write one generated export (SCL, ST or CSV) under <project data>/plc/exports/sequences/<time>-<name>/."""
    data = _read(_path(sid))
    filename = _UNSAFE.sub("_", body.filename).strip(" .") or "sequence.txt"
    folder = exports_root() / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + _UNSAFE.sub("_", data["name"])[:40])
    plc.automation_file(folder).mkdir(parents=True, exist_ok=True)
    target = plc.automation_file(folder / filename)
    target.write_text(body.content, encoding="utf-8-sig" if filename.lower().endswith(".csv") else "utf-8", newline="")
    return {"file": str(target), "folder": str(folder)}


@router.post("/exports/reveal")
def reveal_exports():
    return plc.reveal(exports_root())

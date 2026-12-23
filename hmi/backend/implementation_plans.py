"""Implementation plans: how a machine will work, agreed before any program is written.

A plan is a storyboard, not a text. The agent describes the machine as beats (what it sees, what it does, when the
beat is done, what happens on a fault) along a line or around one work position, and lists every open question as a
decision with options. The engineer answers, leaves notes and confirms in the desktop window. The plan belongs to
the project because it covers PLC, screens and stations together.

  <project data>/plc/implementation-plans/<id>.json            the plan with the engineer's answers and notes
  <project data>/plc/implementation-plans/history/<id>/*.json  versions an agent replaced
"""
from __future__ import annotations

import json
import re
import secrets
import shutil
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import assemblies, engineering_links, plc, project_variables
from .storage import atomic_json

KEEP_HISTORY = 20
_ID = re.compile(r"^[0-9a-f]{12}$")
Ref = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,32}$")]
OptionalRef = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{0,32}$")]
Name = Annotated[str, Field(min_length=1, max_length=20)]
# Short on purpose: a beat has to be understood at a glance.
Line = Annotated[str, Field(min_length=1, max_length=60)]
Signal = Annotated[str, Field(min_length=1, max_length=64)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Fact(Strict):
    label: Name
    value: Annotated[str, Field(min_length=1, max_length=40)]


class Station(Strict):
    id: Ref
    name: Annotated[str, Field(min_length=1, max_length=12)]
    type: Literal["sensor", "actuator", "station", "exit"] = "station"
    at: float = Field(default=0, ge=0, le=1_000_000, allow_inf_nan=False)


class Layout(Strict):
    kind: Literal["line", "cell", "none"] = "none"
    length: float = Field(default=0, ge=0, le=1_000_000, allow_inf_nan=False)
    speed: float = Field(default=0, ge=0, le=100_000, allow_inf_nan=False)
    part: str = Field(default="工件", min_length=1, max_length=8)
    stations: list[Station] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def consistent(self):
        ids = [s.id for s in self.stations]
        if len(set(ids)) != len(ids):
            raise ValueError("布局位置的 id 重复")
        if self.kind == "line":
            if self.length <= 0:
                raise ValueError("直线布局需要 length（总长 mm）")
            if any(s.at > self.length for s in self.stations):
                raise ValueError("位置 at 不能超过总长 length")
        if self.kind == "none" and self.stations:
            raise ValueError("布局为 none 时不要填写 stations")
        return self


class Aspect(Strict):
    text: Line
    signals: list[Signal] = Field(default_factory=list, max_length=8)


class Beat(Strict):
    id: Ref
    name: Annotated[str, Field(min_length=1, max_length=16)]
    station: OptionalRef = ""
    see: Aspect
    act: Aspect
    done: Aspect
    fault: Aspect
    blocks: list[Signal] = Field(default_factory=list, max_length=8)
    note: str = Field(default="", max_length=200)


class Option(Strict):
    id: Ref
    label: Annotated[str, Field(min_length=1, max_length=24)]
    detail: str = Field(default="", max_length=60)
    recommended: bool = False


class Decision(Strict):
    id: Ref
    question: Line
    why: str = Field(default="", max_length=120)
    beats: list[Ref] = Field(default_factory=list, max_length=40)
    options: list[Option] = Field(min_length=2, max_length=4)

    @model_validator(mode="after")
    def distinct(self):
        if len({o.id for o in self.options}) != len(self.options):
            raise ValueError("同一问题的选项 id 重复")
        if sum(o.recommended for o in self.options) > 1:
            raise ValueError("同一问题最多建议一个选项")
        return self


class Plan(Strict):
    """What an agent writes. Answers, notes and the confirmation are never part of it."""
    name: Annotated[str, Field(min_length=1, max_length=40)]
    summary: str = Field(default="", max_length=200)
    facts: list[Fact] = Field(default_factory=list, max_length=6)
    layout: Layout = Field(default_factory=Layout)
    beats: list[Beat] = Field(min_length=1, max_length=40)
    decisions: list[Decision] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def references(self):
        beats = {b.id for b in self.beats}
        if len(beats) != len(self.beats):
            raise ValueError("节拍 id 重复")
        if len({d.id for d in self.decisions}) != len(self.decisions):
            raise ValueError("待定问题 id 重复")
        places = {s.id for s in self.layout.stations}
        for beat in self.beats:
            if beat.station and beat.station not in places:
                raise ValueError(f"节拍「{beat.name}」引用的位置 {beat.station} 不在 layout.stations 中")
        for decision in self.decisions:
            unknown = [b for b in decision.beats if b not in beats]
            if unknown:
                raise ValueError(f"问题「{decision.question}」引用了不存在的节拍 " + "、".join(unknown))
        return self


class Answer(Strict):
    option: OptionalRef = ""
    text: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def one(self):
        if not self.option and not self.text:
            raise ValueError("请选择一个选项或填写自己的答案")
        return self


class Note(Strict):
    text: Annotated[str, Field(min_length=1, max_length=500)]
    at: str = Field(default="", max_length=64)


class Approval(Strict):
    at: str = Field(max_length=64)
    plan: Plan
    answers: dict[str, Answer]


class Stored(Strict):
    id: str = Field(pattern=_ID.pattern)
    created_at: str = Field(max_length=64)
    updated_at: str = Field(max_length=64)
    plan: Plan
    answers: dict[str, Answer] = Field(default_factory=dict)
    notes: dict[str, Note] = Field(default_factory=dict)
    approved: Approval | None = None


def root() -> Path:
    return plc.automation_path("implementation-plans")


def _path(pid: str) -> Path:
    if not _ID.match(pid):
        raise HTTPException(404, "实施方案不存在")
    path = root() / f"{pid}.json"
    if not path.is_file():
        raise HTTPException(404, "实施方案不存在")
    return path


def _read(path: Path) -> Stored:
    try:
        stored = Stored.model_validate_json(plc.automation_file(path).read_bytes())
    except (OSError, ValueError) as exc:
        raise HTTPException(409, "实施方案文件无法读取，请检查文件格式和目录权限") from exc
    if stored.id != path.stem:
        raise HTTPException(409, "实施方案文件与编号不符")
    return stored


def _write(stored: Stored) -> Stored:
    # Microseconds keep two saves within a second apart.
    stored.updated_at = datetime.now().astimezone().isoformat(timespec="microseconds")
    folder = root()
    folder.mkdir(parents=True, exist_ok=True)
    atomic_json(plc.automation_file(folder / f"{stored.id}.json"), stored.model_dump())
    return stored


def _archive(path: Path) -> None:
    folder = plc.automation_file(root() / "history" / path.stem)
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy2(path, folder / f"{datetime.now():%Y%m%d-%H%M%S-%f}.json")
    for old in sorted(folder.glob("*.json"))[:-KEEP_HISTORY]:
        old.unlink()


def changes(stored: Stored) -> list[dict[str, str]]:
    """What differs from the version the engineer confirmed."""
    if stored.approved is None:
        return []
    before, after = stored.approved.plan, stored.plan
    found = []
    overview = ("name", "summary", "facts", "layout")
    if any(getattr(before, key) != getattr(after, key) for key in overview):
        found.append(dict(kind="overview", id="", name="总览", change="changed"))
    for kind, old, new, title in (("beat", before.beats, after.beats, "name"),
                                  ("decision", before.decisions, after.decisions, "question")):
        was, now = {x.id: x for x in old}, {x.id: x for x in new}
        for ident, row in now.items():
            same = row == was.get(ident) and (kind == "beat" or stored.answers.get(ident) == stored.approved.answers.get(ident))
            if not same:
                found.append(dict(kind=kind, id=ident, name=getattr(row, title), change="changed" if ident in was else "added"))
        found += [dict(kind=kind, id=ident, name=getattr(row, title), change="removed")
                  for ident, row in was.items() if ident not in now]
    if not found and [b.id for b in before.beats] != [b.id for b in after.beats]:
        found.append(dict(kind="overview", id="", name="节拍顺序", change="changed"))
    return found


NEXT = {
    "waiting": "还有问题或意见等工程师处理。不要开始编程，请用户在项目页「实施方案」中回答。",
    "ready": "问题都已回答，等工程师确认方案。先按 answers 更新节拍，再请用户确认。",
    "confirmed": "方案已确认，可以按节拍和 answers 开始编程。",
    "changed": "方案在确认后有改动，请用户重新确认后再继续编程。",
}


def state(stored: Stored) -> dict[str, Any]:
    open_questions = [d.id for d in stored.plan.decisions if d.id not in stored.answers]
    diff = changes(stored)
    if open_questions or stored.notes:
        status = "waiting"
    elif stored.approved is None:
        status = "ready"
    else:
        status = "changed" if diff else "confirmed"
    return dict(status=status, next=NEXT[status], open=open_questions, changes=diff,
                approved_at=stored.approved.at if stored.approved else "")


def signals(plan: Plan, workspace: str) -> dict[str, Any]:
    """Look every signal up in the saved point tables, screens, sequences and project variables."""
    uses: dict[str, list[str]] = {}
    labels: dict[str, str] = {}
    for beat in plan.beats:
        for aspect in (beat.see, beat.act, beat.done, beat.fault):
            for name in aspect.signals:
                key = name.casefold()
                labels.setdefault(key, name)
                if beat.id not in uses.setdefault(key, []):
                    uses[key].append(beat.id)
    if not uses:
        return dict(items=[], points=0)
    rank = {"io": 0, "seq": 1, "hmi": 2}
    known: dict[str, dict] = {}
    points = 0
    for node in engineering_links.Graph(workspace).scan().nodes.values():
        if node["kind"] not in rank:
            continue
        points += node["kind"] == "io"
        key = node["name"].casefold()
        if key in uses and (key not in known or rank[node["kind"]] < rank[known[key]["kind"]]):
            known[key] = node
    try:
        variables = {v.name.casefold(): v for v in project_variables.current_file().variables}
    except HTTPException:
        variables = {}
    items = []
    for key, beats in uses.items():
        node = known.get(key)
        item = dict(name=labels[key], beats=beats, found=bool(node or key in variables), kind="", owner="", scope="",
                    address="", detail="")
        if node:
            item.update(kind=node["kind"], owner=node["owner"], scope=node["scope"], address=node.get("address", ""),
                        detail=node["detail"])
        elif key in variables:
            item.update(kind="variable", scope="项目变量")
        items.append(item)
    return dict(items=items, points=points)


def view(stored: Stored, workspace: str) -> dict[str, Any]:
    data = stored.model_dump(exclude={"approved"})
    return {**data, **state(stored), "signals": signals(stored.plan, workspace)}


def workspace_of(request: Request) -> str:
    return request.query_params.get("workspaceId", "local")


router = APIRouter(prefix="/api/plc/implementation-plans")


@router.get("")
def list_plans():
    items = []
    folder = root()
    if folder.is_dir():
        for path in folder.glob("*.json"):
            if not _ID.match(path.stem):
                continue
            try:
                stored = _read(path)
            except HTTPException:
                items.append(dict(id=path.stem, name="无法读取的方案", status="error", beats=0, open=0, updated_at=""))
                continue
            now = state(stored)
            items.append(dict(id=stored.id, name=stored.plan.name, status=now["status"], beats=len(stored.plan.beats),
                              open=len(now["open"]), updated_at=stored.updated_at))
    items.sort(key=lambda row: row["updated_at"], reverse=True)
    return {"plans": items}


@router.post("/check")
def check_plan(plan: Plan, request: Request):
    """Validate a plan and look its signals up without saving it."""
    return {"plan": plan.model_dump(), "signals": signals(plan, workspace_of(request))}


@router.post("")
def create_plan(plan: Plan, request: Request):
    with plc.lock:
        stored = _write(Stored(id=secrets.token_hex(6), created_at=plc.now(), updated_at="", plan=plan))
    return view(stored, workspace_of(request))


@router.get("/{pid}")
def get_plan(pid: str, request: Request):
    return view(_read(_path(pid)), workspace_of(request))


def _expect(stored: Stored, base: str) -> None:
    if stored.updated_at != base:
        raise HTTPException(409, "实施方案已更新，请重新读取后再修改")


@router.post("/{pid}")
def save_plan(pid: str, plan: Plan, request: Request, base: str = ""):
    """Replace the content. Answers stay with a question as long as its wording and options do."""
    with plc.lock:
        path = _path(pid)
        stored = _read(path)
        _expect(stored, base)
        before = {d.id: d for d in stored.plan.decisions}
        kept, cleared = {}, []
        for decision in plan.decisions:
            answer = stored.answers.get(decision.id)
            if answer is None:
                continue
            old = before[decision.id]
            same = (decision.question, [(o.id, o.label) for o in decision.options]) == (
                old.question, [(o.id, o.label) for o in old.options])
            if same:
                kept[decision.id] = answer
            else:
                cleared.append(decision.question)
        cleared += [before[ident].question for ident in stored.answers if ident not in {d.id for d in plan.decisions}]
        beats = {b.id for b in plan.beats}
        lost = [note.text for ident, note in stored.notes.items() if ident not in beats]
        if lost:
            raise HTTPException(409, "工程师对这些节拍留有意见，请保留节拍并按意见修改，不要删除：" + "；".join(lost)[:300])
        _archive(path)
        stored = _write(stored.model_copy(update=dict(plan=plan, answers=kept)))
    return {**view(stored, workspace_of(request)), "clearedAnswers": cleared}


class AnswerBody(Strict):
    base: str
    decision: Ref
    answer: Answer | None = None


class NoteBody(Strict):
    base: str
    beat: Ref
    text: str = Field(default="", max_length=500)


class ApproveBody(Strict):
    base: str


def _engineer(pid: str, base: str, request: Request) -> Stored:
    assemblies.window(request)
    stored = _read(_path(pid))
    _expect(stored, base)
    return stored


@router.post("/{pid}/answer")
def answer_question(pid: str, body: AnswerBody, request: Request):
    with plc.lock:
        stored = _engineer(pid, body.base, request)
        decision = next((d for d in stored.plan.decisions if d.id == body.decision), None)
        if decision is None:
            raise HTTPException(404, "问题不存在")
        if body.answer is None:
            stored.answers.pop(decision.id, None)
        elif body.answer.option and body.answer.option not in {o.id for o in decision.options}:
            raise HTTPException(422, "选项不存在")
        else:
            stored.answers[decision.id] = body.answer
        _write(stored)
    return view(stored, workspace_of(request))


@router.post("/{pid}/note")
def note_beat(pid: str, body: NoteBody, request: Request):
    with plc.lock:
        stored = _engineer(pid, body.base, request)
        if body.beat not in {b.id for b in stored.plan.beats}:
            raise HTTPException(404, "节拍不存在")
        if body.text:
            stored.notes[body.beat] = Note(text=body.text, at=plc.now())
        else:
            stored.notes.pop(body.beat, None)
        _write(stored)
    return view(stored, workspace_of(request))


@router.post("/{pid}/approve")
def approve_plan(pid: str, body: ApproveBody, request: Request):
    with plc.lock:
        stored = _engineer(pid, body.base, request)
        if state(stored)["status"] == "waiting":
            raise HTTPException(409, "还有未回答的问题或未处理的意见")
        stored.approved = Approval(at=plc.now(), plan=stored.plan, answers=dict(stored.answers))
        _write(stored)
    return view(stored, workspace_of(request))


@router.delete("/{pid}")
def delete_plan(pid: str, request: Request):
    assemblies.window(request)
    with plc.lock:
        path = _path(pid)
        trash = plc.automation_file(root() / ".trash")
        trash.mkdir(exist_ok=True)
        shutil.move(str(path), trash / f"{pid}-{datetime.now():%Y%m%d-%H%M%S}.json")
    return {"deleted": pid}

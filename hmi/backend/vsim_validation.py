"""Wire format and static checks shared with the desktop virtual commissioning kernel."""
from __future__ import annotations

import math
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from . import sequence_engine
from .spatial import SpatialScene, Spec
from .cams import CamProfile

Scalar = Annotated[float, Field(allow_inf_nan=False)]
# Units travel with configSchema, so agents that author a config see them on every field.
Ms = Annotated[float, Field(allow_inf_nan=False, description="毫秒 ms，1 秒填 1000")]
Mm = Annotated[float, Field(allow_inf_nan=False, description="毫米 mm")]
MmPerS = Annotated[float, Field(allow_inf_nan=False, description="毫米每秒 mm/s")]
MmPerS2 = Annotated[float, Field(allow_inf_nan=False, description="毫米每二次方秒 mm/s²")]
MmPerS3 = Annotated[float, Field(allow_inf_nan=False, description="毫米每三次方秒 mm/s³，0 表示不限")]
# Below these a value is almost certainly in seconds or metres.
SHORT_MS, SLOW_MM_S = 10, 1
Reference = Annotated[str, Field(max_length=64)]
Expression = Annotated[str, Field(max_length=1000)]
ROWS = 128
ID = re.compile(r"[a-f0-9]{12}")
IDENT = sequence_engine.IDENT


class DeviceBase(BaseModel):
    id: Reference
    name: Reference


class ConveyorSite(BaseModel):
    conveyor: Reference
    at: Mm
    tolerance: Mm


class PushSite(ConveyorSite):
    use: Literal["sort"] | None = None


class CutSite(BaseModel):
    strip: Reference
    carriage: Reference | None = None
    at: Mm


class CylinderParams(BaseModel):
    solenoid: Literal["single", "double"]
    tExtend: Ms
    tRetract: Ms
    stroke: Mm
    sensorBand: Scalar = 0.02
    reject: PushSite | None = None
    cut: CutSite | None = None


class Cylinder(DeviceBase):
    kind: Literal["cylinder"]
    extend: Reference
    retract: Reference | None = None
    extended: Reference | None = None
    retracted: Reference | None = None
    params: CylinderParams


class Site(BaseModel):
    device: Reference
    at: Mm


class Pickup(Site):
    tolerance: Mm


class GripperParams(BaseModel):
    kind: Literal["jaw", "vacuum"]
    tClose: Ms
    tOpen: Ms
    releaseAt: Scalar | None = None
    pickFrom: Pickup | None = None
    dropTo: Site | None = None


class Gripper(DeviceBase):
    kind: Literal["gripper"]
    close: Reference
    open: Reference | None = None
    closed: Reference | None = None
    opened: Reference | None = None
    part: Reference | None = None
    params: GripperParams


class Photoeye(BaseModel):
    id: Reference
    at: Mm
    input: Reference
    when: Expression | None = None


class Defect(BaseModel):
    attr: Reference
    rate: Annotated[float, Field(allow_inf_nan=False, description="不良率 0–1。属性为假表示不良，为真的比例是 1 - rate")]


class Spawn(BaseModel):
    mode: None = None
    interval: Ms
    jitter: Ms = 0
    maxParts: int
    defects: list[Defect] | None = None


class StripSpawn(BaseModel):
    mode: Literal["strip"]
    outfeed: Reference | None = None


class BeltParams(BaseModel):
    speed: MmPerS
    length: Mm
    partLength: Mm = 50
    sensors: list[Photoeye] = Field(default_factory=list, max_length=ROWS)
    spawn: StripSpawn | Spawn | None = None
    exit: Literal["remove", "stop"]


class Conveyor(DeviceBase):
    kind: Literal["conveyor"]
    run: Reference
    reverse: Reference | None = None
    params: BeltParams


class AxisParams(BaseModel):
    v: MmPerS
    a: MmPerS2
    d: MmPerS2
    j: MmPerS3
    min: Mm
    max: Mm


class Axis(DeviceBase):
    kind: Literal["axis"]
    start: Reference
    target: Reference
    home: Reference | None = None
    done: Reference
    busy: Reference | None = None
    actual: Reference | None = None
    params: AxisParams


class ConveyorMaster(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conveyor: Reference


class VirtualMasterSpeed(BaseModel):
    speed: MmPerS


class VirtualMaster(BaseModel):
    model_config = ConfigDict(extra="forbid")
    virtual: VirtualMasterSpeed


class MillimeterCam(CamProfile):
    model_config = ConfigDict(allow_inf_nan=False)
    unit: Literal["mm"] = "mm"

    @model_validator(mode="after")
    def finite_points(self):
        if any(not math.isfinite(p.x) or not math.isfinite(p.y) for p in self.points):
            raise ValueError("凸轮节点须为有限数值")
        return self


class CamSnapshot(BaseModel):
    id: Reference
    name: Reference
    profile: MillimeterCam


class GearCoupling(BaseModel):
    mode: Literal["gear"]
    ratio: Scalar


class CamCoupling(BaseModel):
    mode: Literal["cam"]
    masterCycle: Mm
    cam: CamSnapshot | None = None


class FollowerParams(BaseModel):
    master: ConveyorMaster | VirtualMaster
    coupling: Annotated[GearCoupling | CamCoupling, Field(discriminator="mode")]
    min: Mm
    max: Mm
    syncTol: Scalar
    v: MmPerS
    a: MmPerS2


class Follower(DeviceBase):
    kind: Literal["follower"]
    engage: Reference
    inSync: Reference | None = None
    actual: Reference | None = None
    home: Reference | None = None
    params: FollowerParams


class Manual(BaseModel):
    mode: Literal["manual"]
    release: Ms | None = None


class Pulse(BaseModel):
    mode: Literal["pulse"]
    at: Ms
    width: Ms
    every: Ms = 0


class Follow(BaseModel):
    mode: Literal["follow"]
    expr: Expression
    delay: Ms = 0


class Signal(DeviceBase):
    kind: Literal["signal"]
    input: Reference
    params: Annotated[Manual | Pulse | Follow, Field(discriminator="mode")]


class SensorParams(BaseModel):
    expr: Expression


class Sensor(DeviceBase):
    kind: Literal["sensor"]
    input: Reference
    params: SensorParams


class DoserParams(ConveyorSite):
    flow: Scalar
    fineFlow: Scalar | None = None
    fullAt: Scalar
    afterflow: Scalar
    jitter: Scalar
    attr: Reference | None = None


class Doser(DeviceBase):
    kind: Literal["doser"]
    valve: Reference
    fine: Reference | None = None
    full: Reference | None = None
    amount: Reference | None = None
    params: DoserParams


class FollowLabelSpeed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    follow: Scalar


class FixedLabelSpeed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fixed: Scalar


class LabelerParams(BaseModel):
    conveyor: Reference
    at: Scalar
    labelLength: Scalar
    speed: FollowLabelSpeed | FixedLabelSpeed
    a: Scalar
    stock: int
    lowAt: int
    speedTol: Scalar


class Labeler(DeviceBase):
    kind: Literal["labeler"]
    dispense: Reference
    gap: Reference | None = None
    low: Reference | None = None
    ready: Reference | None = None
    params: LabelerParams


Device = Annotated[Cylinder | Gripper | Conveyor | Axis | Follower | Signal | Sensor | Doser | Labeler, Field(discriminator="kind")]


class Interlock(BaseModel):
    id: Reference
    name: Reference
    never: Expression


class QualityRule(BaseModel):
    id: Reference
    name: Reference
    expr: Expression


class Fault(BaseModel):
    id: Reference
    name: Reference
    kind: Literal["stuck_off", "stuck_on", "slow", "no_move", "no_part", "never", "defect_rate", "no_label"]
    target: Reference
    factor: Scalar = 2
    attr: Reference | None = None
    rate: Scalar | None = None
    from_: Scalar = Field(default=0, alias="from")
    expect: Literal["alarm", "any"]
    alarmSteps: list[int] = Field(default_factory=list, max_length=200)


SceneRole = Literal["rod", "body", "finger_l", "finger_r", "carriage", "belt", "sensor", "attach", "zone", "path", "spin"]
SceneAxis = Literal["X", "Y", "Z", "-X", "-Y", "-Z"]
SceneMotion = Literal["translate", "rotate"]
SceneVector = tuple[Scalar, Scalar, Scalar]
SceneQuaternion = tuple[Scalar, Scalar, Scalar, Scalar]
SceneNodeName = Annotated[str, Field(min_length=1, max_length=1024)]


class Binding(BaseModel):
    node: SceneNodeName
    device: Reference
    role: SceneRole
    axis: SceneAxis
    stroke: Scalar
    motion: SceneMotion
    scale: Scalar | None = None

    @model_validator(mode="after")
    def check_spin(self):
        if self.role == "spin" and (self.motion != "rotate" or self.stroke == 0):
            raise ValueError("旋转绑定须选择旋转运动并填写非零转角")
        return self


def _driven(binding: Binding, device: Device | None) -> bool:
    """Match drivesSceneNode for usable encoder sources."""
    if not binding.stroke or device is None:
        return False
    if binding.role == "spin":
        return binding.motion == "rotate" and (device.kind == "labeler" or
                                               isinstance(device, Cylinder) and bool(device.params.cut))
    return device.kind in {"rod": ("cylinder",), "finger_l": ("gripper",), "finger_r": ("gripper",),
                           "carriage": ("axis", "follower"), "belt": ("conveyor",)}.get(binding.role, ())


class CameraPose(BaseModel):
    position: SceneVector
    target: SceneVector


class ZoneLink(BaseModel):
    id: Annotated[int, Field(ge=0)]
    name: SceneNodeName | None = None
    position: SceneVector
    rotation: SceneQuaternion
    scale: SceneVector


class SceneZone(BaseModel):
    node: SceneNodeName
    device: Reference = ""
    min: SceneVector
    max: SceneVector
    ignore: list[Reference] = Field(default_factory=list)
    chain: list[ZoneLink] = Field(min_length=1)


class Scene(BaseModel):
    file: Literal["scene.glb"] | None = None
    bindings: list[Binding] = Field(default_factory=list)
    camera: CameraPose | None = None
    zones: list[SceneZone] | None = None
    spatial: SpatialScene | None = None


class VSim(BaseModel):
    name: Reference
    description: str = Field(default="", max_length=500)
    sequenceId: Reference
    scanMs: int = 10
    seed: int = 1
    devices: list[Device] = Field(default_factory=list, max_length=ROWS)
    interlocks: list[Interlock] = Field(default_factory=list, max_length=ROWS)
    faults: list[Fault] = Field(default_factory=list, max_length=ROWS)
    quality: list[QualityRule] | None = Field(default=None, max_length=ROWS)
    scene: Scene = Field(default_factory=Scene)

    def dump(self) -> dict:
        data = self.model_dump(mode="json", by_alias=True, exclude_none=True)
        data["name"] = data["name"].strip()
        data["scene"].setdefault("file", None)
        for device in data["devices"]:
            if device["kind"] == "conveyor":
                device["params"].setdefault("spawn", None)
        return data


# Lexical order and accepted tokens match the TypeScript sequence parser. A syntax-only
# pass is enough here; execution, numeric coercion and scan semantics stay in the desktop.
_WORD = r"[A-Za-z_][A-Za-z0-9_]*"
_TOKEN = re.compile(
    rf"(?P<space>\s+)|(?P<time>(?:T|TIME)#-?[0-9][0-9A-Za-z_.]*)|"
    rf"(?P<number>[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)|(?P<id>{_WORD}(?:\.{_WORD})?)|"
    rf"(?P<symbol><=|>=|<>|[=<>+\-*/&()])", re.I,
)
_TIME = re.compile(r"(?:T|TIME)#-?(?:[0-9]+(?:\.[0-9]+)?(?:MS|D|H|M|S))+", re.I)
_BINARY = {"AND", "OR", "XOR", "&", "=", "<>", "<", ">", "<=", ">=", "+", "-", "*", "/"}

_FIELDS = {
    "cylinder": {"pos", "moving", "dir"}, "gripper": {"pos", "moving", "holding"},
    "conveyor": {"running", "parts", "travel"}, "axis": {"x", "moving", "target", "done"},
    "follower": {"x", "v", "engaged", "synced"},
    "signal": {"value"}, "sensor": {"value"}, "doser": {"flowing", "amount"},
    "labeler": {"dispensing", "left", "v"},
}


def expression_references(source: str, *, devices=True) -> list[str]:
    """Validate the supported ST expression grammar and return any referenced symbols."""
    pos, nesting, operand = 0, 0, True
    refs = []
    while pos < len(source):
        match = _TOKEN.match(source, pos)
        if not match:
            raise ValueError(f"不认识的字符“{source[pos]}”")
        value, tag = match[0], match.lastgroup
        pos = match.end()
        if tag == "space":
            continue
        up = value.upper()
        if operand:
            if up in {"NOT", "-"}:
                continue
            if value == "(":
                nesting += 1
                continue
            if tag == "time" and not _TIME.fullmatch(value.replace("_", "")):
                raise ValueError("时间常量格式不对，例如 T#2S 或 T#500MS")
            if tag == "id" and up not in {"TRUE", "FALSE"}:
                if up in sequence_engine.KEYWORDS or ("." in value and not devices):
                    raise ValueError(f"“{value}”位置不对")
                refs.append(value)
            elif tag not in {"number", "time", "id"}:
                raise ValueError(f"“{value}”位置不对")
            operand = False
        elif up in _BINARY:
            operand = True
        elif value == ")" and nesting:
            nesting -= 1
        else:
            raise ValueError(f"“{value}”多余或缺少运算符")
    if operand:
        raise ValueError("表达式不完整")
    if nesting:
        raise ValueError("缺少右括号")
    return list(dict.fromkeys(refs))


def _key(value: str | None) -> str:
    return (value or "").strip().lower()


KINDS = {
    "cylinder": (("extend",), ("retract",), (), ("extended", "retracted")),
    "gripper": (("close",), ("open",), (), ("closed", "opened", "part")),
    "conveyor": (("run",), ("reverse",), (), ()),
    "axis": (("start", "target"), ("home",), ("done",), ("busy", "actual")),
    "follower": (("engage",), ("home",), (), ("inSync", "actual")),
    "signal": ((), (), ("input",), ()),
    "sensor": ((), (), ("input",), ()),
    "doser": (("valve",), ("fine",), (), ("full", "amount")),
    "labeler": (("dispense",), (), (), ("gap", "low", "ready")),
}


def device_ports(d: Device):
    """The read/write mapping used by static checks and assembly inspection."""
    read, optional_read, write, optional_write = KINDS[d.kind]
    if isinstance(d, Cylinder) and d.params.solenoid == "double":
        read, optional_read = (*read, "retract"), ()
    ports = [(field, getattr(d, field), "read", False) for field in read]
    ports.extend((field, getattr(d, field), "read", True) for field in optional_read)
    ports.extend((field, getattr(d, field), "write", False) for field in write)
    ports.extend((field, getattr(d, field), "write", True) for field in optional_write)
    if isinstance(d, Conveyor):
        ports.extend((f"params.sensors.{i}.input", s.input, "write", False) for i, s in enumerate(d.params.sensors))
    return ports


def port_types(field: str) -> tuple[str, ...]:
    return ("Real", "Int") if field == "target" else ("Real",) if field in {"actual", "amount"} else ("Bool",)


def missing_signals(config: VSim, seq: dict, names: set[str] | None = None) -> list[dict]:
    """Step variables for named device and probe ports that the sequence does not have yet."""
    known = {_key(v["name"]) for v in seq.get("variables", [])}
    rows = []

    def add(name: str | None, direction: str, kind: str, comment: str) -> None:
        key = _key(name)
        if key and key not in known and (names is None or key in names):
            known.add(key)
            rows.append({"name": name.strip(), "type": kind, "dir": direction, "comment": comment, "address": ""})

    for device in config.devices:
        for field, name, direction, _ in device_ports(device):
            add(name, "output" if direction == "read" else "input", port_types(field)[0], device.name)
    for probe in config.scene.spatial.probes if config.scene.spatial else []:
        add(probe.input, "input", "Bool", "")
        add(probe.analog, "input", "Real", "")
    return rows


def probe_input_issues(ident: str, p: Spec, variables: dict | None, writers, spatial_inputs: set):
    """Match checkProbeInputs. Only check the variable type when a sequence is available."""
    for field, expected in (("input", "Bool"), ("analog", "Real")):
        name = getattr(p, field)
        key = _key(name)
        if not key:
            continue
        path = f"scene.spatial.{ident}.{field}"
        var = (variables or {}).get(key, {})
        if variables is not None and (var.get("dir") != "input" or var.get("type") != expected):
            yield (path, f"{name} 须为 {expected} 输入")
        if key in spatial_inputs or (key in writers and not p.replace):
            yield (path, f"输入“{name}”已有写入来源")
        spatial_inputs.add(key)


def result(issues: list[dict]) -> dict:
    errors = sum(i["level"] == "error" for i in issues)
    return {"issues": issues, "errors": errors, "warnings": len(issues) - errors}


def structure(body: dict) -> tuple[VSim | None, dict]:
    try:
        return VSim.model_validate(body), result([])
    except ValidationError as exc:
        return None, result([
            {"kind": "parameter", "level": "error", "path": ".".join(map(str, error["loc"])),
             "text": "配置字段格式不正确（" + ".".join(map(str, error["loc"])) + "）"}
            for error in exc.errors(include_input=False)
        ])


def check(config: VSim, seq: dict | None) -> dict:
    issues: list[dict] = []

    def add(kind: str, path: str, text: str) -> None:
        issues.append({"kind": kind, "level": "warn" if kind == "input_missing" else "error", "path": path, "text": text})

    def valid(ok: bool, path: str, text: str) -> None:
        if not ok:
            add("parameter", path, text)

    valid(bool(config.name.strip()), "name", "工站名称须为 1–64 个字符")
    valid(1 <= config.scanMs <= 1000, "scanMs", "扫描周期须为 1–1000 ms 的整数")
    valid(0 <= config.seed <= 0xffffffff, "seed", "种子须为 0–4294967295 的整数")
    if not ID.fullmatch(config.sequenceId) or seq is None:
        add("reference", "sequenceId", "请选择已保存的逻辑")
        return result(issues)

    variables = {_key(v["name"]): v for v in seq.get("variables", [])}
    for i in sequence_engine.check(seq)["issues"]:
        if i["level"] == "error":
            add("sequence", "sequenceId", i["text"])
    for statement in [t.get("condition", "") for t in seq.get("transitions", [])] + [
        a.get("value", "") for s in seq.get("steps", []) for a in s.get("actions", []) if a["qualifier"] == "P"
    ] + [text for _, _, text in sequence_engine.conditions(seq)]:
        if statement.strip():
            if re.search(r"\bPart\.[A-Za-z_]\w*\b", statement, re.I):
                add("reference", "sequenceId", "Part 属性只能用于工件光电条件和质量规则")
                continue
            try:
                expression_references(statement, devices=False)
            except ValueError as exc:
                add("sequence", "sequenceId", str(exc))

    devices, writers = {}, {}
    part_attributes = set()
    for d in config.devices:
        path, key = "devices." + d.id, _key(d.id)
        valid(bool(IDENT.fullmatch(d.id)), path + ".id", "设备 ID 须为 1–64 位标识符")
        valid(bool(d.name.strip()), path + ".name", "设备名称须为 1–64 个字符")
        if key in devices:
            add("reference", path + ".id", "设备 ID 重复")
        else:
            devices[key] = d

    def site(place: ConveyorSite, path: str) -> None:
        belt = devices.get(_key(place.conveyor))
        if isinstance(belt, Conveyor):
            valid(0 <= place.at <= belt.params.length, path + ".at", "工位位置须在输送带范围内")
        else:
            add("reference", path + ".conveyor", "请选择工位所在的输送带")
        valid(place.tolerance >= 0, path + ".tolerance", "工位公差不得为负数")

    for d in config.devices:
        path = "devices." + d.id
        for field, name, direction, optional in device_ports(d):
            key = _key(name)
            if not key and optional:
                continue
            v = variables.get(key)
            types = port_types(field)
            if not v:
                add("reference", path + "." + field, f"逻辑中没有变量“{name}”" if name else "请选择逻辑变量")
            elif (v["dir"] == "input") != (direction == "write") or v["type"] not in types:
                add("reference", path + "." + field, v["name"] + " 的类型或方向不适用于这个端口")
            elif direction == "write":
                if key in writers:
                    add("reference", path + "." + field, f"输入“{v['name']}”已有写入设备")
                else:
                    writers[key] = d

        def param(ok: bool, field: str, text: str) -> None:
            valid(ok, path + ".params." + field, text)

        def unit(value: float, floor: float, field: str, text: str) -> None:
            if 0 < value < floor:
                issues.append({"kind": "parameter", "level": "warn", "path": path + ".params." + field, "text": text})

        def short(value: float, field: str, label: str) -> None:
            unit(value, SHORT_MS, field, label + "不足 10 ms。时间按毫秒填写，请确认是否误按秒填写")

        p = d.params
        if isinstance(d, Cylinder):
            if p.solenoid == "double" and d.extend and _key(d.extend) == _key(d.retract):
                add("reference", path + ".retract", "双电控的伸出和缩回输出须不同")
            param(p.tExtend > 0, "tExtend", "伸出时间须大于 0")
            param(p.tRetract > 0, "tRetract", "缩回时间须大于 0")
            short(p.tExtend, "tExtend", "伸出时间")
            short(p.tRetract, "tRetract", "缩回时间")
            param(p.stroke > 0, "stroke", "行程须大于 0")
            param(0 <= p.sensorBand <= 0.499999, "sensorBand", "到位开关端区须在 0 至 0.5 之间，不含 0.5")
            if p.reject:
                site(p.reject, path + ".params.reject")
            if p.cut:
                cut = p.cut
                source = devices.get(_key(cut.strip))
                if isinstance(source, Conveyor) and isinstance(source.params.spawn, StripSpawn):
                    param(0 <= cut.at <= source.params.length, "cut.at", "切点须在材料线范围内")
                else:
                    add("reference", path + ".params.cut.strip", "请选择连续料输送带")
                if cut.carriage and not isinstance(devices.get(_key(cut.carriage)), Follower):
                    add("reference", path + ".params.cut.carriage", "请选择承载切刀的跟随轴")
                part_attributes.add("length")
        elif isinstance(d, Gripper):
            if d.open and _key(d.open) == _key(d.close):
                add("reference", path + ".open", "夹紧和张开输出须不同")
            param(p.tClose > 0, "tClose", "闭合时间须大于 0")
            param(p.tOpen > 0, "tOpen", "张开时间须大于 0")
            short(p.tClose, "tClose", "闭合时间")
            short(p.tOpen, "tOpen", "张开时间")
            param(p.releaseAt is None or 0 <= p.releaseAt < 1, "releaseAt", "放料张开比例须在 0 至 1 之间，不含 1")
            for field, place in (("pickFrom", p.pickFrom), ("dropTo", p.dropTo)):
                if place:
                    belt = devices.get(_key(place.device))
                    if isinstance(belt, Conveyor):
                        param(0 <= place.at <= belt.params.length, field + ".at", "拾取或放料位置须在输送带范围内")
                    else:
                        add("reference", path + ".params." + field + ".device", "请选择拾取或放料位置所在的输送带")
            if p.pickFrom:
                param(p.pickFrom.tolerance >= 0, "pickFrom.tolerance", "拾取公差不得为负数")
        elif isinstance(d, Conveyor):
            param(p.speed > 0, "speed", "带速须大于 0")
            unit(p.speed, SLOW_MM_S, "speed", "带速不足 1 mm/s。速度按毫米每秒填写，请确认是否误按米每秒填写")
            param(p.length > 0, "length", "带长须大于 0")
            param(p.partLength > 0, "partLength", "工件长度须大于 0")
            ids = set()
            for index, s in enumerate(p.sensors):
                key = _key(s.id)
                param(bool(IDENT.fullmatch(s.id)) and key not in ids, f"sensors.{index}.id", "光电 ID 须为不重复的标识符")
                ids.add(key)
                param(0 <= s.at <= p.length, f"sensors.{index}.at", "光电位置须在输送带范围内")
            if isinstance(p.spawn, StripSpawn) and p.spawn.outfeed:
                out = devices.get(_key(p.spawn.outfeed))
                if not isinstance(out, Conveyor) or isinstance(out.params.spawn, StripSpawn):
                    add("reference", path + ".params.spawn.outfeed", "请选择成品输送带")
            if isinstance(p.spawn, Spawn):
                param(p.spawn.interval > 0, "spawn.interval", "来料间隔须大于 0")
                short(p.spawn.interval, "spawn.interval", "来料间隔")
                param(0 <= p.spawn.jitter < p.spawn.interval, "spawn.jitter", "抖动须小于来料间隔")
                param(1 <= p.spawn.maxParts <= 1000, "spawn.maxParts", "带上工件数量上限须为 1–1000 的整数")
                attrs = set()
                for index, defect in enumerate(p.spawn.defects or []):
                    field, name = f"spawn.defects.{index}", _key(defect.attr)
                    param(bool(IDENT.fullmatch(defect.attr)) and name not in attrs, field + ".attr", "属性须为不重复的标识符")
                    param(0 <= defect.rate <= 1, field + ".rate", "不良率须在 0 至 1 之间")
                    attrs.add(name)
                    part_attributes.add(name)
        elif isinstance(d, Axis):
            for key in ("v", "a", "d"):
                param(getattr(p, key) > 0, key, "速度和加减速度须大于 0")
            param(p.j >= 0, "j", "跃度不得为负数")
            param(p.min < p.max, "max", "轴上限须大于下限")
        elif isinstance(d, Follower):
            if isinstance(p.master, ConveyorMaster) and not isinstance(devices.get(_key(p.master.conveyor)), Conveyor):
                add("reference", path + ".params.master.conveyor", "请选择作为主轴的输送带")
            param(p.v > 0, "v", "回零速度须大于 0")
            param(p.a > 0, "a", "加速度须大于 0")
            param(p.min < p.max, "max", "跟随轴上限须大于下限")
            param(0 <= p.syncTol <= 100, "syncTol", "同步容差须在 0 至 100% 之间")
            if isinstance(p.coupling, GearCoupling):
                param(p.coupling.ratio != 0, "coupling.ratio", "齿轮比须为有限非零数值")
            else:
                param(p.coupling.masterCycle > 0, "coupling.masterCycle", "主轴周期走长须大于 0")
                cam = p.coupling.cam
                param(bool(cam and cam.id.strip() and cam.name.strip()), "coupling.cam", "请选择有效的毫米凸轮曲线")
        elif isinstance(d, Doser):
            site(p, path + ".params")
            attr = "fill" if p.attr is None else p.attr
            param(p.flow > 0, "flow", "主阀流量须大于 0")
            fine_flow = p.fineFlow or 0
            param(fine_flow > 0 if d.fine else fine_flow >= 0, "fineFlow", "配置慢加阀后，慢加流量须大于 0")
            param(p.fullAt > 0, "fullAt", "到量设定须大于 0")
            param(p.afterflow >= 0, "afterflow", "关阀余量不得为负数")
            param(0 <= p.jitter <= 100, "jitter", "流量波动须在 0 至 100% 之间")
            param(bool(IDENT.fullmatch(attr)), "attr", "工件属性须为标识符")
            part_attributes.add(_key(attr))
            if d.fine and _key(d.fine) == _key(d.valve):
                add("reference", path + ".fine", "主阀与慢加阀须使用不同输出")
        elif isinstance(d, Labeler):
            belt = devices.get(_key(p.conveyor))
            if isinstance(belt, Conveyor):
                param(0 <= p.at <= belt.params.length, "at", "剥标板位置须在输送带范围内")
            else:
                add("reference", path + ".params.conveyor", "请选择剥标板所在的输送带")
            param(p.labelLength > 0, "labelLength", "标签长度须大于 0")
            param(p.a > 0, "a", "出标加速度须大于 0")
            param(0 <= p.stock <= 2**53 - 1, "stock", "标签张数须为非负整数")
            param(0 <= p.lowAt <= 2**53 - 1, "lowAt", "将尽阈值须为非负整数")
            param(0 <= p.speedTol <= 100, "speedTol", "速度匹配容差须在 0 至 100% 之间")
            speed = p.speed.follow if isinstance(p.speed, FollowLabelSpeed) else p.speed.fixed
            param(speed > 0, "speed", "请选择大于 0 的出标速度或跟随比例")
            part_attributes.update(("labeled", "labeloffset", "labelslip"))
        elif isinstance(d, Signal) and isinstance(p, Manual):
            if p.release is not None:
                param(p.release > 0, "release", "松开时间须大于 0")
                short(p.release, "release", "松开时间")
        elif isinstance(d, Signal) and isinstance(p, Pulse):
            param(p.at >= 0, "at", "开始时间不得为负数")
            param(p.width > 0, "width", "脉宽须大于 0")
            short(p.width, "width", "脉宽")
            param(p.every == 0 or p.every >= p.width, "every", "周期应为 0（仅一次）或不小于脉宽")
        elif isinstance(d, Signal) and isinstance(p, Follow):
            param(p.delay >= 0, "delay", "跟随延时不得为负数")

    def expr(source: str, path: str, *, part_scope=False) -> None:
        try:
            names = expression_references(source)
        except ValueError as exc:
            add("expression", path, str(exc))
            return
        for name in names:
            key, _, field = _key(name).partition(".")
            if part_scope:
                if key != "part" or field not in part_attributes:
                    add("reference", path, f"未知工件属性“{name}”")
            elif field:
                d = devices.get(key)
                if not d or field not in _FIELDS[d.kind]:
                    add("reference", path, f"未知设备状态“{name}”")
            elif key != "steptime" and key not in variables:
                add("reference", path, f"未知变量“{name}”")

    for d in config.devices:
        if isinstance(d, Sensor) or isinstance(d, Signal) and isinstance(d.params, Follow):
            expr(d.params.expr, "devices." + d.id + ".params.expr")
        if isinstance(d, Conveyor):
            for index, sensor in enumerate(d.params.sensors):
                if sensor.when and sensor.when.strip():
                    expr(sensor.when, f"devices.{d.id}.params.sensors.{index}.when", part_scope=True)

    def rows(section: str, items):
        seen = set()
        for item in items:
            path, key = section + "." + item.id, _key(item.id)
            valid(bool(IDENT.fullmatch(item.id)) and key not in seen, path + ".id", "ID 须为不重复的标识符")
            valid(bool(item.name.strip()), path + ".name", "名称须为 1–64 个字符")
            seen.add(key)
            yield path, item

    for path, item in rows("interlocks", config.interlocks):
        expr(item.never, path + ".never")
    for path, item in rows("quality", config.quality or []):
        expr(item.expr, path + ".expr", part_scope=True)

    spatial_inputs = set()
    if config.scene.spatial:
        physics = config.scene.spatial.physics
        if physics:
            bound = {b.node: b for b in config.scene.bindings}
            for body in physics.bodies:
                if body.mode == "dynamic" and body.node in bound:
                    add("reference", "scene.spatial.physics", f"{body.name} 不能同时受设备和刚体驱动")
            owners = set()
            for grip in physics.grips:
                key = _key(grip.device)
                drive = devices.get(key)
                binding = bound.get(grip.finger)
                if (key in owners or not isinstance(drive, Gripper) or not binding or binding.role != "finger_l" or
                        not binding.stroke or binding.motion != "translate" or _key(binding.device) != key):
                    add("reference", "scene.spatial.physics", f"{grip.name} 须绑定独立的夹爪设备和夹指")
                elif drive.params.pickFrom or drive.params.dropTo:
                    add("reference", "scene.spatial.physics", f"{grip.name} 已使用空间夹持，请取消设备的输送带拾取和放料点")
                owners.add(key)
        for p in config.scene.spatial.probes:
            target = next((t for t in config.scene.spatial.targets if p.target == t.id), None)
            if p.items:
                belt = target and target.belt
                if not (belt and isinstance(devices.get(_key(belt.device)), Conveyor) and
                        sum(b.node.startswith(f"{p.target}_path_") and b.role == "path" and _key(b.device) == _key(belt.device)
                            for b in config.scene.bindings) >= 2):
                    add("reference", "scene.spatial", f"{p.name} 须选择已绑定且路径完整的输送机")
            if p.kind == "encoder" and not any(b.node == target.node and b.motion == target.motion and
                                               _driven(b, devices.get(_key(b.device))) for b in config.scene.bindings):
                add("reference", "scene.spatial", f"{p.name} 须绑定可运动的目标轴")
            for path, text in probe_input_issues(p.id, p, variables, writers, spatial_inputs):
                add("reference", path, text)
    step_nos = {s["no"] for s in seq.get("steps", [])}
    for path, fault in rows("faults", config.faults):
        target = _key(fault.target)
        variable, device = variables.get(target), devices.get(target)
        digital = bool(variable and variable["dir"] == "input" and variable["type"] == "Bool")
        motion = isinstance(device, (Cylinder, Gripper, Conveyor, Axis))
        possible = {
            "stuck_on": digital, "stuck_off": digital, "slow": motion or isinstance(device, (Doser, Labeler)),
            "no_move": motion, "no_part": isinstance(device, Conveyor) and not isinstance(device.params.spawn, StripSpawn),
            "never": isinstance(device, Signal) or digital and (target not in writers or isinstance(writers[target], Signal)),
            "defect_rate": isinstance(device, Conveyor) and isinstance(device.params.spawn, Spawn) and any(
                _key(row.attr) == _key(fault.attr) for row in device.params.spawn.defects or []),
            "no_label": isinstance(device, Labeler),
        }
        if not possible[fault.kind]:
            add("reference", path + ".target", "目标不适用于这种故障")
        valid(fault.from_ >= 0, path + ".from", "注入时间不得为负数")
        if fault.kind == "slow":
            if isinstance(device, Doser):
                valid(fault.factor > 0, path + ".factor", "流量倍率的分母须大于 0")
            elif isinstance(device, Conveyor):
                valid(fault.factor > 0, path + ".factor", "速度除数须大于 0")
            elif isinstance(device, Labeler):
                valid(fault.factor >= 1, path + ".factor", "出标速度除数须不小于 1")
            else:
                valid(fault.factor >= 1, path + ".factor", "动作时间倍率须不小于 1")
        if fault.kind == "defect_rate":
            valid(fault.rate is not None and 0 <= fault.rate <= 1, path + ".rate", "故障不良率须在 0 至 1 之间")
        if any(n not in step_nos for n in fault.alarmSteps):
            add("reference", path + ".alarmSteps", "报警步号须存在于所选逻辑")

    missing = set()
    for what, condition in [("转移", t.get("condition", "")) for t in seq.get("transitions", [])] + \
            [("常驻逻辑", text) for _, _, text in sequence_engine.conditions(seq)]:
        for name in sequence_engine.identifiers(condition):
            key = _key(name)
            if variables.get(key, {}).get("dir") == "input" and key not in writers and key not in spatial_inputs and key not in missing:
                add("input_missing", "variables." + key, f"{what}使用的输入“{name}”没有设备或信号来源")
                missing.add(key)
    return result(issues)

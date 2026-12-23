"""Serializable spatial sensor settings shared by assembly storage and virtual commissioning."""
import math
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator

Name = Annotated[str, Field(min_length=1, max_length=1024)]
Ref = Annotated[str, Field(max_length=64)]
Scalar = Annotated[float, Field(ge=-1e6, le=1e6, allow_inf_nan=False)]
Positive = Annotated[float, Field(ge=.001, le=1e6, allow_inf_nan=False)]
Vec = tuple[Scalar, Scalar, Scalar]


class Spec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["photo", "proximity", "laser", "limit", "weight", "encoder", "vision"]
    target: Ref
    items: bool
    axis: Literal["X", "Y", "Z", "-X", "-Y", "-Z"]
    offset: Vec
    range: Positive
    width: Positive
    height: Positive
    delay: int = Field(ge=0, le=60000)
    normallyClosed: bool
    input: Ref
    analog: Ref
    replace: bool
    count: int = Field(ge=1, le=1000000)
    measure: Literal["position", "speed", "pulses"]

    @model_validator(mode="after")
    def valid(self):
        if self.items and self.kind == "encoder":
            raise ValueError("编码器须选择运动轴")
        return self


class Probe(Spec):
    id: Ref
    name: Ref
    node: Name


class Link(BaseModel):
    node: Name
    parent: str = Field(max_length=1024)
    position: Vec
    rotation: tuple[Scalar, Scalar, Scalar, Scalar]
    scale: Vec


class Belt(BaseModel):
    device: Ref
    node: Name
    span: float = Field(gt=0, le=1e6)
    surface: Scalar
    side: float = Field(gt=0, le=1e6)
    length: float | None = Field(default=None, gt=0, le=1e6)
    # Share of a conveyor built from several models. Absent for a single model.
    start: float | None = Field(default=None, ge=0, lt=1)
    end: float | None = Field(default=None, gt=0, le=1)

    @model_validator(mode="after")
    def check_share(self):
        if (self.end if self.end is not None else 1) <= (self.start or 0):
            raise ValueError("输送机分段范围无效")
        return self


class Target(BaseModel):
    id: Ref
    name: Ref
    node: Name
    min: Vec
    max: Vec
    mass: float = Field(ge=0, le=1e6)
    motion: Literal["fixed", "translate", "rotate"]
    belt: Belt | None = None


class PhysicsOptions(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    gravity: float = Field(ge=0, le=100)
    floor: bool


class Material(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    shape: Literal["box", "cylinder"]
    friction: float = Field(ge=0, le=2)
    bounce: float = Field(ge=0, le=1)
    velocity: Vec

    @model_validator(mode="after")
    def limit_speed(self):
        if any(abs(v) > 50000 for v in self.velocity):
            raise ValueError("初速度各分量须在 ±50000 mm/s 内")
        return self


class RigidSpec(Material):
    mode: Literal["dynamic", "surface", "grip"]
    offset: Vec
    reach: Vec
    hold: float = Field(ge=0, le=600)

    @model_validator(mode="after")
    def check_reach(self):
        if min(self.reach) < .1:
            raise ValueError("夹持区尺寸须至少为 0.1 mm")
        return self


class Body(Material):
    mode: Literal["dynamic", "surface"]
    id: Ref = Field(min_length=1)
    name: Ref = Field(min_length=1)
    node: Name
    min: Vec
    max: Vec
    mass: float = Field(ge=0, le=1e6)


class Grip(BaseModel):
    id: Ref = Field(min_length=1)
    name: Ref = Field(min_length=1)
    node: Name
    finger: Name
    device: Ref
    offset: Vec
    reach: Vec


class Physics(PhysicsOptions):
    bodies: list[Body] = Field(min_length=1, max_length=256)
    grips: list[Grip] = Field(max_length=32)

    def check_frames(self, links: list[Link]):
        nodes = {m.node: m for m in links}
        moving = {b.node for b in self.bodies if b.mode == "dynamic"}
        ids = [b.id for b in self.bodies if b.mode == "dynamic"]
        if not 1 <= len(ids) <= 32 or len(set(ids)) != len(ids):
            raise ValueError("请配置 1 至 32 个编号唯一的动态工件")
        if len({b.node for b in self.bodies}) != len(self.bodies):
            raise ValueError("刚体节点重复")
        for m in links:
            if any(abs(v-1) > 1e-5 for v in m.scale) or abs(math.hypot(*m.rotation)-1) > 1e-4:
                raise ValueError("刚体坐标链需要单位缩放和有效旋转")
            if m.parent in moving:
                moving.add(m.node)
        for b in self.bodies:
            if b.node not in nodes or not all(.0001 <= hi-lo <= 2000 for lo, hi in zip(b.min, b.max)):
                raise ValueError(f"{b.name} 的刚体节点或尺寸无效")
            if b.mode == "dynamic" and (nodes[b.node].parent or b.mass < .001):
                raise ValueError(f"{b.name} 须为独立工件且质量至少为 0.001 kg")
            if b.mode == "surface" and b.node in moving:
                raise ValueError("碰撞面不可安装在动态工件下")
        if len({g.id for g in self.grips}) != len(self.grips):
            raise ValueError("夹持区编号重复")
        for g in self.grips:
            if (g.node not in nodes or g.finger not in nodes or nodes[g.finger].parent != g.node
                    or g.node in moving or min(g.reach) <= 0):
                raise ValueError("夹持区坐标或尺寸无效")


class SpatialScene(BaseModel):
    origin: str | None = Field(default=None, pattern=r"^(?:photo-stop|rigid-lift|[0-9a-f]{12})$")
    links: list[Link] = Field(max_length=384)
    targets: list[Target] = Field(max_length=256)
    probes: list[Probe] = Field(max_length=32)
    physics: Physics | None = None

    @model_validator(mode="after")
    def verify(self):
        known = set()
        for step in self.links:
            if step.node in known or (step.parent and step.parent not in known):
                raise ValueError("空间传感器坐标链无效")
            known.add(step.node)
        if self.physics:
            self.physics.check_frames(self.links)
        elif not self.probes:
            raise ValueError("缺少传感器或刚体")
        for entry in self.targets:
            if entry.node not in known or (entry.belt and entry.belt.node not in known) or not all(a < b for a, b in zip(entry.min, entry.max)):
                raise ValueError("空间检测目标无效")
        seen = set()
        for p in self.probes:
            if not p.id or p.node not in known or p.id in seen or p.id == p.target:
                raise ValueError("传感器节点、编号或目标无效")
            seen.add(p.id)
            target = next((t for t in self.targets if t.id == p.target), None)
            if not target and (p.target != "*" or not self.targets):
                raise ValueError(f"{p.name} 缺少检测目标")
            if p.items and not (target and target.belt):
                raise ValueError(f"{p.name} 须选择已绑定的输送机")
            if p.kind == "encoder" and (not target or target.motion == "fixed"):
                raise ValueError(f"{p.name} 须选择可运动的目标轴")
        return self

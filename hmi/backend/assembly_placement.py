"""Zero-pose placement in millimetres. See desktop assembly/placement.ts and engine.pose."""
from __future__ import annotations

import math
from dataclasses import dataclass
from itertools import combinations, product
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from .assemblies import Assembly, CATALOG, Component, Vec

Anchor = Literal["origin", "center", "bottom", "top", "xMin", "xMax", "zMin", "zMax",
                 "joint", "movingCenter", "movingTop", "movingBottom", "surface", "shaftEnd", "probe"]
# Pipework meets at ports, written port:<id>. Bounding faces only fit mechanical mounting.
Port = Annotated[str, Field(pattern=r"^port:[a-z0-9]{1,16}$")]
PartId = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,39}$")]
_ZERO = (0., 0., 0.)
_AXES = {"xMin": (0, "min"), "xMax": (0, "max"), "bottom": (1, "min"),
         "top": (1, "max"), "zMin": (2, "min"), "zMax": (2, "max")}
_FACES = ("center", *_AXES)
_MODELS = CATALOG["models"]


class Placement(BaseModel):
    """Resolve one base position. Never change a part's mounting or drive graph."""

    model_config = ConfigDict(extra="forbid")
    partId: PartId = Field(description="待定位的部件 id，每个部件最多一条。")
    anchor: Anchor | Port = Field(description="自身模型局部锚点，按自身安装角度旋转。管道、阀门等的接口写 port:接口id，如 port:a。")
    targetId: PartId | None = Field(default=None, description="参考部件 id。省略时使用世界原点。")
    targetAnchor: Anchor | Port = Field(default="origin", description="参考部件局部锚点或 port:接口id，世界坐标只用 origin。")
    face: bool = Field(default=False, description="仅用于接口对接口。true 时同时转动该部件，使两个接口面对面，绕管道轴线的角度尽量不变。")
    offsetMm: Vec = Field(default=_ZERO, description="沿参考部件局部 XYZ 方向的额外毫米偏移。省略参考部件时沿世界轴。")


def _bounds(part: Component) -> dict | None:
    if part.kind == "custom":
        return None
    if part.kind in _MODELS:
        return _MODELS[part.kind]["boundsMm"]
    x, y, z = part.size
    # Profile channels extend slightly above and below the extrusion (geometry.shape).
    lip = .006 if part.kind == "profile" else 0
    return {"min": [-x/2, -lip*y, -(.5+lip)*z], "max": [x/2, (1+lip)*y, (.5+lip)*z]}


def _face(box: dict, key: str) -> Vec:
    point = [(a+b)/2 for a, b in zip(box["min"], box["max"])]
    if key in _AXES:
        index, side = _AXES[key]
        point[index] = box[side][index]
    return tuple(point)


def local_anchors(part: Component) -> dict:
    """Return model coordinates before scaling. The joint attaches to the moving frame."""
    box = _bounds(part)
    points = {"origin": _ZERO}
    model = _MODELS.get(part.kind, {})
    if box:
        points.update({key: _face(box, key) for key in _FACES})
    if part.joint != "fixed":
        points["joint"] = part.pivot
        moving = box if not part.moving else model.get("movingBoundsMm") if part.moving == "Drive" else None
        if moving:
            for key in ("center", "top", "bottom"):
                points["moving" + key.title()] = _face(moving, key)
    if track := model.get("trackMm"):
        points["surface"] = (0, track["surface"], 0)
    if end := model.get("shaftEndMm"):
        points["shaftEnd"] = end
    if part.probe:
        points["probe"] = part.probe.offset
    return points


def ports(part: Component) -> list[dict]:
    """Where pipework connects: the sealing face, the direction out of the part and the outer diameter."""
    return _MODELS.get(part.kind, {}).get("ports", [])


def _port(part: Component, key: str) -> dict:
    found = next((row for row in ports(part) if "port:" + row["id"] == key), None)
    if found is None:
        names = "、".join("port:" + row["id"] for row in ports(part))
        raise ValueError(f"部件 {part.id} 没有接口 {key}。" + (f"可用接口：{names}。" if names else "这种模型没有管道接口。"))
    return found


def _add(a, b):
    return tuple(x+y for x, y in zip(a, b))


def _sub(a, b):
    return tuple(x-y for x, y in zip(a, b))


def _scale(v, k):
    return tuple(x*k for x in v)


def _rounded(v):
    return tuple(round(x, 6) for x in v)


def _rotate(matrix, vector):
    return tuple(sum(a*b for a, b in zip(row, vector)) for row in matrix)


def _rotation(degrees):
    # Three.Euler(..., 'XYZ') uses Rx @ Ry @ Rz for column vectors.
    x, y, z = map(math.radians, degrees)
    a, b, c, d, e, f = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    return ((c*e, -c*f, d),
            (a*f+b*e*d, a*e-b*f*d, -b*c),
            (b*f-a*e*d, b*e+a*f*d, a*c))


def _product(a, b):
    return tuple(tuple(sum(x*y for x, y in zip(row, col)) for col in zip(*b)) for row in a)


def _angles(m):
    """Three.Euler.setFromRotationMatrix for the XYZ order, in degrees."""
    y = math.asin(max(-1, min(1, m[0][2])))
    x, z = ((math.atan2(-m[1][2], m[2][2]), math.atan2(-m[0][1], m[0][0])) if abs(m[0][2]) < .9999999
            else (math.atan2(m[2][1], m[1][1]), 0))
    return tuple(round(math.degrees(v), 6) + 0. for v in (x, y, z))


def _turn(a, b):
    """The smallest rotation taking one unit direction to another."""
    dot = sum(x*y for x, y in zip(a, b))
    if dot < -.9999999:
        # Opposite directions: half a turn about the vertical, or about X for a vertical port.
        axis = (1., 0., 0.) if abs(a[1]) > .7 else (0., 1., 0.)
        along = sum(x*y for x, y in zip(axis, a))
        axis = tuple(x-along*y for x, y in zip(axis, a))
        size = math.sqrt(sum(x*x for x in axis))
        axis = tuple(x/size for x in axis)
        return tuple(tuple(2*axis[i]*axis[j]-(i == j) for j in range(3)) for i in range(3))
    x, y, z = a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]
    k = ((0, -z, y), (z, 0, -x), (-y, x, 0))
    square = _product(k, k)
    return tuple(tuple((i == j)+k[i][j]+square[i][j]/(1+dot) for j in range(3)) for i in range(3))


@dataclass(frozen=True)
class _Frame:
    origin: Vec = _ZERO
    rotation: tuple = _rotation(_ZERO)

    def point(self, p):
        return _add(self.origin, _rotate(self.rotation, p))

    def inverse(self, p):
        return _rotate(tuple(zip(*self.rotation)), _sub(p, self.origin))

    def child(self, part: Component):
        rotation = tuple(_rotate(self.rotation, col) for col in zip(*_rotation(part.rotation)))
        return _Frame(self.point(part.position), tuple(zip(*rotation)))


def _anchor(part: Component, key: Anchor):
    if key.startswith("port:"):
        return _scale(_port(part, key)["posMm"], part.scale)
    point = local_anchors(part).get(key)
    if point is None:
        raise ValueError(f"部件 {part.id} 无 {key} 锚点，请核对模型、运动关节或改用 origin 和明确偏移。")
    return _scale(point, part.scale)


def _connections(parts: dict, frames: dict) -> list[dict]:
    """Ports of two parts that meet face to face, wherever the positions came from."""
    ends = [(ident, port, frames[ident].point(_scale(port["posMm"], part.scale)),
             _rotate(frames[ident].rotation, port["normal"]), port["diameterMm"]*part.scale)
            for ident, part in parts.items() for port in ports(part)]
    return [{"part": a[0], "port": a[1]["id"], "other": b[0], "otherPort": b[1]["id"], "diametersMm": _rounded((a[4], b[4]))}
            for a, b in combinations(ends, 2)
            if a[0] != b[0] and math.dist(a[2], b[2]) <= 1 and sum(x*y for x, y in zip(a[3], b[3])) < -.999]


def _world_bounds(part: Component, frame: _Frame):
    box = _bounds(part)
    if not box:
        return None
    corners = [frame.point(_scale(p, part.scale)) for p in product(*zip(box["min"], box["max"]))]
    return {"min": _rounded(map(min, zip(*corners))), "max": _rounded(map(max, zip(*corners)))}


def resolve(document: Assembly, placements: list[Placement] | None = None) -> tuple[Assembly, dict]:
    """Resolve references independent of input order, keeping source documents unchanged."""
    parts = {p.id: p for p in document.parts}
    requests = {r.partId: r for r in placements or []}
    if len(requests) != len(placements or []):
        raise ValueError("每个部件只能指定一次定位。")
    for rule in requests.values():
        if rule.partId not in parts or rule.targetId is not None and rule.targetId not in parts:
            raise ValueError(f"定位部件或参考部件不存在，请核对 {rule.partId} 和 {rule.targetId}。")
        if not rule.targetId and rule.targetAnchor != "origin":
            raise ValueError("世界坐标只支持 origin，请用 offsetMm 指定世界坐标。")
        if rule.face and not (rule.anchor.startswith("port:") and rule.targetAnchor.startswith("port:")):
            raise ValueError("face 只用于接口对接口，anchor 和 targetAnchor 都要写 port:接口id。")

    frames, resolved, visiting = {}, {}, set()
    warnings = []
    world = _Frame()

    def base(ident):
        if ident in frames:
            return frames[ident]
        if ident in visiting:
            raise ValueError(f"部件 {ident} 的定位参考与安装链形成循环。")
        visiting.add(ident)
        part = parts[ident]
        parent = world
        if part.parent:
            mount = parts[part.parent]
            parent = base(part.parent)
            if mount.joint != "fixed":
                parent = _Frame(parent.point(_scale(mount.pivot, mount.scale)), parent.rotation)
        if rule := requests.get(ident):
            target = world
            ref = _ZERO
            if rule.targetId:
                target = base(rule.targetId)
                ref = _anchor(parts[rule.targetId], rule.targetAnchor)
                if rule.targetAnchor.startswith("moving") and part.parent != rule.targetId:
                    warnings.append({"kind": "mount", "part": ident, "target": rule.targetId,
                                     "message": "定位只对齐零位。若要跟随活动件，请核对 parent。"})
            if rule.anchor.startswith("port:") and rule.targetAnchor.startswith("port:"):
                own_port, other = _port(part, rule.anchor), _port(parts[rule.targetId], rule.targetAnchor)
                if rule.face:
                    wanted = tuple(-x for x in _rotate(target.rotation, other["normal"]))
                    placed = _product(parent.rotation, _rotation(part.rotation))
                    turned = _product(_turn(_rotate(placed, own_port["normal"]), wanted), placed)
                    part = part.model_copy(update={"rotation": _angles(_product(tuple(zip(*parent.rotation)), turned))})
            desired = target.point(_add(ref, rule.offsetMm))
            own = _rotate(_rotation(part.rotation), _anchor(part, rule.anchor))
            position = _rounded(_sub(parent.inverse(desired), own))
            if any(abs(value) > 1e6 or not math.isfinite(value) for value in position):
                raise ValueError(f"部件 {ident} 的定位结果超出位置范围。")
            part = part.model_copy(update={"position": position})
            parts[ident] = part
            resolved[ident] = _rounded(desired)
        frames[ident] = parent.child(part)
        visiting.remove(ident)
        return frames[ident]

    rows = []
    for ident in parts:
        frame = base(ident)
        part = parts[ident]
        box = _world_bounds(part, frame)
        row = {"id": ident, "worldOriginMm": _rounded(frame.origin), "worldBoundsMm": box}
        if ident in resolved:
            row["alignedAtMm"] = resolved[ident]
        points = local_anchors(part)
        for key in ("joint", "probe", "surface", "shaftEnd", "movingTop"):
            if key in points:
                row[key+"Mm"] = _rounded(frame.point(_scale(points[key], part.scale)))
        if own := ports(part):
            row["portsMm"] = {p["id"]: _rounded(frame.point(_scale(p["posMm"], part.scale))) for p in own}
        rows.append(row)
        if box is None:
            warnings.append({"kind": "unmeasured", "part": ident, "message": "自定义 GLB 未测量外形，请在搭建页复核。"})
        elif box["min"][1] < -.01 and (not document.physics or document.physics.floor):
            warnings.append({"kind": "belowFloor", "part": ident, "depthMm": -box["min"][1],
                             "message": "外形范围低于地面 Y=0，请核对安装高度。"})
        if part.source and part.joint == "translate":
            sources = set()
            node = part
            while node.source:
                sources.add(node.source)
                node = parts[node.source]
            node = part
            while node.parent:
                node = parts[node.parent]
                if node.id in sources and node.joint == "rotate":
                    warnings.append({"kind": "rotatingMount", "part": ident, "target": node.id,
                                     "message": "底座会随旋转传动源转动。仅需直线传动时保留 source，改装到固定机架。"})
                    break

    connections = _connections(parts, frames)
    for row in connections:
        sizes = row["diametersMm"]
        if abs(sizes[0]-sizes[1]) > .1*max(sizes):
            warnings.append({"kind": "portSize", "part": row["part"], "target": row["other"],
                             "message": f"两个接口的外径不同（{sizes[0]:g} 和 {sizes[1]:g} mm），可调整 scale，或确认实际有变径。"})
    # Flanges reach past the sealing face, so the boxes of connected parts always overlap.
    joined = {frozenset((row["part"], row["other"])) for row in connections}
    count = len(warnings)
    for a, b in combinations(rows, 2):
        left, right = a["worldBoundsMm"], b["worldBoundsMm"]
        if not left or not right:
            continue
        overlap = _rounded(min(hi, hi2)-max(lo, lo2) for lo, hi, lo2, hi2 in
                           zip(left["min"], left["max"], right["min"], right["max"]))
        if min(overlap) <= .01 or frozenset((a["id"], b["id"])) in joined:
            continue
        count += 1
        if len(warnings) < 32:
            warnings.append({"kind": "possibleOverlap", "part": a["id"], "other": b["id"], "overlapMm": overlap,
                             "message": "零位包围盒相交，请检查堆叠、安装间隙或预期嵌合。"})
    if requests:
        document = document.model_copy(update={"parts": list(parts.values())})
    return document, {"parts": rows, "connections": connections, "warningCount": count, "warnings": warnings[:32], "omitted": max(0, count-32),
                      "basis": "零位世界坐标，单位 mm。外形为保守包围盒，不代表实体碰撞或全行程无干涉。connections 列出已对准的管道接口，这些部件之间不报重叠。"}

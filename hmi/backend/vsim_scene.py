"""Inspect self-contained glTF 2.0 scenes and read HMI node tags."""
from __future__ import annotations

import json
import math
import os
import re
import struct
from pathlib import Path
from typing import BinaryIO, get_args

from .vsim_validation import SceneAxis, SceneMotion, SceneRole
from .spatial import SpatialScene

FILE_NAME = "scene.glb"
METRIC_SIZE = 50 * 1024 * 1024
MAX_TRIANGLES = 200_000
MAX_TEXTURE_EDGE = 2048
_DEVICE_ID = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
_MOVING = {"rod", "finger_l", "finger_r", "carriage", "spin"}
_COMPRESSED = {"KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_texture_basisu"}


def _json_chunk(stream: BinaryIO, size: int) -> tuple[dict, int, int]:
    head = stream.read(20)
    if len(head) != 20:
        raise ValueError("GLB 文件头不完整")
    magic, version, total, length, kind = struct.unpack("<4sIII4s", head)
    if magic != b"glTF" or version != 2 or total != size or kind != b"JSON":
        raise ValueError("请选择有效的 glTF 2.0 二进制文件（.glb）")
    if not length or length % 4 or length > size - 20:
        raise ValueError("GLB 的 JSON 区块长度无效")
    try:
        root = json.loads(stream.read(length).decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise ValueError("无法读取 GLB 场景信息") from exc
    if not isinstance(root, dict) or not isinstance(root.get("asset"), dict) or root["asset"].get("version") != "2.0":
        raise ValueError("GLB 场景需要使用 glTF 2.0")
    bin_start = bin_size = 0
    while stream.tell() < size:
        chunk = stream.read(8)
        if len(chunk) != 8:
            raise ValueError("GLB 区块头不完整")
        length, kind = struct.unpack("<I4s", chunk)
        if length % 4 or stream.tell() + length > size:
            raise ValueError("GLB 区块长度无效")
        if kind == b"BIN\x00":
            if bin_start:
                raise ValueError("GLB 包含重复的 BIN 区块")
            bin_start, bin_size = stream.tell(), length
        stream.seek(length, 1)
    return root, bin_start, bin_size


def _objects(root: dict, key: str) -> list[dict]:
    value = root.get(key, [])
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise ValueError(f"GLB 的 {key} 列表无效")
    return value


def _index(value, rows: list) -> bool:
    return type(value) is int and 0 <= value < len(rows)


def _scene_extras(root: dict) -> dict:
    scenes = _objects(root, "scenes")
    chosen = root.get("scene", 0)
    return _extras(scenes[chosen]) if _index(chosen, scenes) else {}


def references_assembly(path: Path, ident: str) -> bool:
    with path.open("rb") as stream:
        root, _, _ = _json_chunk(stream, os.fstat(stream.fileno()).st_size)
    extras = _scene_extras(root)
    spatial = extras.get("studioSpatial")
    return extras.get("studioAssembly") == ident or isinstance(spatial, dict) and spatial.get("origin") == ident


def _triangles(root: dict, nodes: list[dict]) -> int:
    accessors = _objects(root, "accessors")
    meshes = _objects(root, "meshes")
    counts = []
    for mesh in meshes:
        count = 0
        for primitive in _objects(mesh, "primitives"):
            attributes = primitive.get("attributes", {})
            if not isinstance(attributes, dict):
                raise ValueError("GLB 网格属性无效")
            index = primitive.get("indices", attributes.get("POSITION"))
            if not _index(index, accessors):
                raise ValueError("GLB 网格缺少有效的顶点或索引")
            points = accessors[index].get("count")
            if type(points) is not int or points < 0:
                raise ValueError("GLB 网格顶点数量无效")
            mode = primitive.get("mode", 4)
            if mode == 4:
                count += points // 3
            elif mode in (5, 6):
                count += max(0, points - 2)
        counts.append(count)
    return sum(counts[node["mesh"]] for node in nodes if _index(node.get("mesh"), counts))


def _image_size(stream: BinaryIO, offset: int, size: int) -> tuple[int, int]:
    stream.seek(offset)
    head = stream.read(min(24, size))
    if len(head) == 24 and head[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", head[16:24])
    if head[:2] != b"\xff\xd8":
        return (0, 0)
    stream.seek(offset + 2)
    end = offset + size
    # Read only JPEG segment headers until a start-of-frame marker.
    while stream.tell() + 4 <= end:
        if stream.read(1) != b"\xff":
            break
        marker = stream.read(1)
        while marker == b"\xff" and stream.tell() < end:
            marker = stream.read(1)
        if stream.tell() + 2 > end or marker in (b"", b"\xda", b"\xd9"):
            break
        length = int.from_bytes(stream.read(2), "big")
        if length < 2 or stream.tell() + length - 2 > end:
            break
        if marker[0] in {0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf} and length >= 7:
            _, height, width = struct.unpack(">BHH", stream.read(5))
            return (width, height)
        stream.seek(length - 2, 1)
    return (0, 0)


def inspect_scene(path: Path) -> dict:
    with path.open("rb") as stream:
        revision = str(os.fstat(stream.fileno()).st_mtime_ns)
        stream.seek(0, 2)
        size = stream.tell()
        stream.seek(0)
        root, bin_start, bin_size = _json_chunk(stream, size)
        required = root.get("extensionsRequired", [])
        if not isinstance(required, list) or any(not isinstance(item, str) for item in required):
            raise ValueError("GLB 扩展信息无效")
        used = root.get("extensionsUsed", [])
        if not isinstance(used, list) or any(not isinstance(item, str) for item in used):
            raise ValueError("GLB 扩展信息无效")
        if _COMPRESSED.intersection(required + used):
            raise ValueError("请关闭 Draco、Meshopt 和 KTX2 压缩后重新导出普通 GLB")
        buffers, images = _objects(root, "buffers"), _objects(root, "images")
        if any("uri" in resource for resource in buffers + images):
            raise ValueError("请导出将网格和贴图嵌入二进制区块的 GLB")
        if (len(buffers) > 1 or buffers and
            (type(buffers[0].get("byteLength")) is not int or not bin_start or not 0 <= buffers[0]["byteLength"] <= bin_size)):
            raise ValueError("GLB 的二进制缓冲区无效")

        views = _objects(root, "bufferViews")
        for view in views:
            offset, length = view.get("byteOffset", 0), view.get("byteLength")
            if (not _index(view.get("buffer"), buffers) or type(offset) is not int or type(length) is not int or
                    offset < 0 or length < 0 or offset + length > buffers[0]["byteLength"]):
                raise ValueError("GLB 的缓冲区范围无效")
        warnings = []
        if size > METRIC_SIZE:
            warnings.append(f"场景 {size / 1024 ** 2:.1f} MiB，建议不超过 50 MiB")
        for index, image in enumerate(images, 1):
            if not _index(image.get("bufferView"), views):
                raise ValueError("GLB 贴图缺少内嵌图像缓冲区")
            view = views[image["bufferView"]]
            width, height = _image_size(stream, bin_start + view.get("byteOffset", 0), view["byteLength"])
            if max(width, height) > MAX_TEXTURE_EDGE:
                warnings.append(f"贴图 {index} 为 {width} × {height}，建议边长不超过 2048")

    nodes = _objects(root, "nodes")
    triangles = _triangles(root, nodes)
    if triangles > MAX_TRIANGLES:
        warnings.append(f"场景包含 {triangles:,} 个三角面，建议不超过 200,000")
    named = {}
    for node in nodes:
        name = node.get("name")
        if not isinstance(name, str) or not name:
            continue
        if name in named:
            raise ValueError(f"节点名重复：{name}")
        if len(name) > 1024:
            raise ValueError("GLB 节点名过长")
        named[name] = _node_info(name, node.get("extras"), type(node.get("mesh")) is int)
    zones = _zones(root, nodes, warnings)
    result = {"nodes": list(named.values()), "size": size, "triangles": triangles, "warnings": warnings, "revision": revision, "zones": zones}
    extras = _scene_extras(root)
    spatial = extras.get("studioSpatial")
    design = extras.get("studioAssembly")
    if isinstance(design, str) and re.fullmatch(r"[a-f0-9]{12}", design):
        result["assemblyId"] = design
    if spatial is not None:
        graph = SpatialScene.model_validate(spatial)
        by_name = {n["name"]: i for i, n in enumerate(nodes) if isinstance(n.get("name"), str)}
        ancestors, roots = _hierarchy(root, nodes)
        # Use transforms from the actual exported nodes, including glTF rounding.
        data = graph.model_dump(mode="json", exclude_none=True)
        for link in data["links"]:
            idx = by_name.get(link["node"])
            if idx is None or (not link["parent"] and (idx not in roots or idx in ancestors)) or (
                    link["parent"] and ancestors.get(idx) != by_name[link["parent"]]):
                raise ValueError("空间传感器节点不存在或父子关系已改变")
            link.update(_node_pose(nodes[idx]))
        result["spatial"] = SpatialScene.model_validate(data).model_dump(mode="json", exclude_none=True)
    return result


def _vector(value, size):
    if not isinstance(value, list) or len(value) != size or any(type(n) not in (int, float) or abs(n) > 1e100 for n in value):
        raise ValueError("节点或网格的数值无效")
    out = [float(n) for n in value]
    if not all(map(math.isfinite, out)):
        raise ValueError("节点或网格的数值无效")
    return out


def _node_pose(node: dict) -> dict:
    if "matrix" not in node:
        position = _vector(node.get("translation", [0, 0, 0]), 3)
        rotation = _vector(node.get("rotation", [0, 0, 0, 1]), 4)
        scale = _vector(node.get("scale", [1, 1, 1]), 3)
        if not math.isclose(math.hypot(*rotation), 1, abs_tol=1e-4) or 0 in scale:
            raise ValueError("节点旋转或缩放无效")
        return {"position": position, "rotation": rotation, "scale": scale}

    matrix = _vector(node["matrix"], 16)
    if any(abs(matrix[i]) > 1e-9 for i in (3, 7, 11)) or not math.isclose(matrix[15], 1, abs_tol=1e-9):
        raise ValueError("节点矩阵须为仿射变换")
    x, y, z = matrix[0:3], matrix[4:7], matrix[8:11]
    scale = [math.hypot(*axis) for axis in (x, y, z)]
    if 0 in scale:
        raise ValueError("节点缩放不可为零")
    determinant = (x[0] * (y[1] * z[2] - y[2] * z[1]) + x[1] * (y[2] * z[0] - y[0] * z[2])
                   + x[2] * (y[0] * z[1] - y[1] * z[0]))
    if determinant < 0:
        scale[0] = -scale[0]
    columns = [[n / s for n in column] for column, s in zip((x, y, z), scale)]
    if any(abs(sum(a * b for a, b in zip(columns[i], columns[j]))) > 1e-4 for i, j in ((0, 1), (0, 2), (1, 2))):
        raise ValueError("节点矩阵须能分解为平移、旋转和缩放")
    (m00, m10, m20), (m01, m11, m21), (m02, m12, m22) = columns
    trace = m00 + m11 + m22
    if trace > 0:
        s = 2 * math.sqrt(1 + trace)
        rotation = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s * .25]
    elif m00 > max(m11, m22):
        s = 2 * math.sqrt(1 + m00 - m11 - m22)
        rotation = [s * .25, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
    elif m11 > m22:
        s = 2 * math.sqrt(1 + m11 - m00 - m22)
        rotation = [(m01 + m10) / s, s * .25, (m12 + m21) / s, (m02 - m20) / s]
    else:
        s = 2 * math.sqrt(1 + m22 - m00 - m11)
        rotation = [(m02 + m20) / s, (m12 + m21) / s, s * .25, (m10 - m01) / s]
    return {"position": matrix[12:15], "rotation": rotation, "scale": scale}


def _mesh_bounds(node: dict, meshes: list[dict], accessors: list[dict]) -> tuple[list[float], list[float]]:
    if not _index(node.get("mesh"), meshes):
        raise ValueError("干涉区域须使用网格对象")
    mins, maxs = [], []
    for primitive in _objects(meshes[node["mesh"]], "primitives"):
        index = primitive.get("attributes", {}).get("POSITION")
        if not _index(index, accessors):
            raise ValueError("网格缺少 POSITION 范围")
        data = accessors[index]
        mins.append(_vector(data.get("min"), 3))
        maxs.append(_vector(data.get("max"), 3))
    if not mins:
        raise ValueError("干涉网格须包含顶点")
    low, high = list(map(min, zip(*mins))), list(map(max, zip(*maxs)))
    if any(a >= b for a, b in zip(low, high)):
        raise ValueError("区域三轴均须有厚度")
    return low, high


def _extras(node: dict) -> dict:
    value = node.get("extras")
    return value if isinstance(value, dict) else {}


def _hierarchy(root: dict, nodes: list[dict]) -> tuple[dict[int, int], set[int]]:
    parents = {}
    for i, node in enumerate(nodes):
        children = node.get("children", [])
        if not isinstance(children, list):
            raise ValueError("GLB 节点层级无效")
        for child in children:
            if not _index(child, nodes) or child in parents:
                raise ValueError("GLB 节点父链无效")
            parents[child] = i
    scenes = _objects(root, "scenes")
    selected = root.get("scene", 0)
    roots = scenes[selected].get("nodes", []) if _index(selected, scenes) else list(set(range(len(nodes))) - parents.keys())
    if not isinstance(roots, list) or not all(_index(i, nodes) for i in roots):
        raise ValueError("GLB 场景根节点无效")
    return parents, set(roots)


def _zones(root: dict, nodes: list[dict], warnings: list[str]) -> list[dict]:
    candidates = [i for i, node in enumerate(nodes) if _extras(node).get("hmi_role") == "zone"]
    if not candidates:
        return []
    parents, roots = _hierarchy(root, nodes)
    meshes, accessors = _objects(root, "meshes"), _objects(root, "accessors")
    zones = []
    for index in candidates:
        node = nodes[index]
        name = node.get("name")
        if not isinstance(name, str) or not name:
            warnings.append("有一个干涉区域缺少节点名")
            continue
        chain = [index]
        while chain[-1] not in roots and chain[-1] in parents:
            parent = parents[chain[-1]]
            if parent in chain:
                raise ValueError("GLB 节点父链包含循环")
            chain.append(parent)
        if chain[-1] not in roots:
            continue
        try:
            low, high = _mesh_bounds(node, meshes, accessors)
            steps = []
            device = ""
            for token in reversed(chain):
                ancestor = nodes[token]
                row = {"id": token, **_node_pose(ancestor)}
                if isinstance(ancestor.get("name"), str) and ancestor["name"]:
                    row["name"] = ancestor["name"]
                steps.append(row)
                owner = _extras(ancestor).get("hmi_device")
                if isinstance(owner, str) and _DEVICE_ID.fullmatch(owner):
                    device = owner
            ignore = _extras(node).get("hmi_ignore", "")
            excluded = [s.strip() for s in ignore.split(",") if _DEVICE_ID.fullmatch(s.strip())] if isinstance(ignore, str) else []
            zones.append({"node": name, "device": device, "min": low, "max": high, "chain": steps, "ignore": excluded})
        except ValueError as exc:
            warnings.append(f"{name} 的干涉区域无效，{exc}")
    return zones


def _node_info(name: str, extras, has_mesh=False) -> dict:
    info = {"name": name}
    if not isinstance(extras, dict):
        return info
    role, device = extras.get("hmi_role"), extras.get("hmi_device")
    if isinstance(role, str):
        info["role"] = role
    if isinstance(device, str):
        info["device"] = device
    if extras.get("hmi_hidden") in (True, 1):
        info["hidden"] = True
    if role == "part_template" or not any(k.startswith("hmi_") for k in extras):
        return info
    if role == "fill_level":
        axis, stroke, attr = extras.get("hmi_axis"), extras.get("hmi_stroke"), extras.get("hmi_attr", "fill")
        if (axis not in ("X", "Y", "Z") or type(stroke) not in (int, float) or not 0 < stroke <= 1e12
                or not isinstance(attr, str) or not _DEVICE_ID.fullmatch(attr)):
            info["problems"] = ["液面须设置正的满量、有效的工件属性和局部轴"]
        return info
    if role == "label":
        if not has_mesh or extras.get("hmi_axis", "X") not in get_args(SceneAxis):
            info["problems"] = ["工件标签须使用网格并设置有效的长度方向"]
        return info
    problems = []
    if role == "zone" and not device:
        return info
    if not isinstance(device, str) or not _DEVICE_ID.fullmatch(device):
        problems.append("缺少有效的设备 ID")
    if role not in get_args(SceneRole):
        problems.append("角色无效")
    axis = extras.get("hmi_axis", "X")
    if axis not in get_args(SceneAxis):
        problems.append("轴向无效")
    motion = extras.get("hmi_motion", "translate")
    if motion not in get_args(SceneMotion):
        problems.append("运动方式无效")
    elif role == "spin" and motion != "rotate":
        problems.append("旋转绑定须使用旋转运动")
    stroke = extras.get("hmi_stroke", 0)
    if (type(stroke) not in (float, int) or abs(stroke) > 1e12 or not math.isfinite(stroke) or
            (isinstance(role, str) and role in _MOVING and stroke == 0)):
        problems.append("运动量无效")
    if problems:
        info["problems"] = problems
    else:
        info["suggested"] = {"node": name, "device": device, "role": role, "axis": axis, "stroke": stroke, "motion": motion}
    return info


def bindings_for(scene: dict, devices: list[dict]) -> list[dict]:
    ids = {device["id"].strip().lower(): device["id"] for device in devices}
    return [{**item["suggested"], "device": ids[item["device"].lower()]}
            for item in scene["nodes"] if "suggested" in item and item["device"].lower() in ids]

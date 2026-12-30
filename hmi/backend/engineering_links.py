"""Project-scoped cross references for saved engineering files. No runtime bindings are edited."""
from __future__ import annotations

from collections import defaultdict
import hashlib
import json
import re
from threading import Lock
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from . import (assemblies, io_checks, io_monitor, motions, plc, plc_plan, pm_link, sequences,
               sequence_engine, sizings, vsim_scene, vsim_validation)
from .models import Project
from .storage import atomic_json
from .workspaces import LOCAL

router = APIRouter(prefix="/api/plc/connections")
_lock = Lock()
SHORT = re.compile("[a-f0-9]{12}")
KEY = Annotated[str, Field(pattern="^[a-f0-9]{24}$")]
KINDS = {"io": "IO 点", "hmi": "画面变量", "seq": "逻辑变量", "equipment": "PLC 设备",
         "sim": "工站设备", "probe": "空间探头", "part": "场景部件", "servo": "伺服选型", "axis": "规划轴"}
MODELS = {"servo": "伺服电机", "inverter": "变频器", "cylinder": "气缸", "motor": "异步电机", "slide": "直线模组",
          "gripper": "夹爪", "turntable": "分度盘", "conveyor": "输送带", "sensor": "传感器", "laser": "激光测距",
          "encoder": "编码器", "plc": "PLC", "box": "长方体", "round": "圆柱体", "profile": "型材", "custom": "自制模型",
          "axis": "定位轴", "follower": "跟随轴", "signal": "信号", "doser": "计量", "labeler": "贴标头",
          "roller": "动力滚筒输送机", "lift": "顶升移载台", "stopper": "阻挡气缸", "rodless": "无杆气缸",
          "rotary": "摆动气缸", "vacuum": "真空吸具", "gantry": "龙门横移轴", "hopper": "料斗闸门",
          "nozzle": "灌装升降头", "reel": "放卷架", "proximity": "电感式接近开关", "limit": "滚轮行程开关",
          "vision": "工业视觉相机", "scale": "称重平台", "valvebank": "气动阀岛", "stacklight": "三色信号灯",
          "cabinet": "电控柜", "panel": "触摸屏", "fence": "安全围栏", "pallet": "标准托盘",
          "labelhead": "贴标头", "pusher": "侧推剔除机", "wrapper": "缠膜转台", "carton": "包装纸箱",
          "photo": "光电", "weight": "称重"}
MODELS = {kind: row["title"] for kind, row in assemblies.CATALOG["models"].items()} | MODELS
# Moving parts a planned axis or a sized servo can drive.
AXIS_PARTS = {"servo", "motor", "slide", "turntable", "conveyor", "roller", "lift", "gantry", "reel", "wrapper", "labelhead",
              "robotbase", "robotarm", "robotforearm", "robotwrist", "robothand", "robotflange", "spindle", "toolmag",
              "press", "screwdriver", "dispenser", "positioner", "laserhead", "gearmotor", "ecylinder", "linearmotor",
              "camdisc", "agv", "forklift", "stacker", "elevator", "chainconv", "diverter", "crane", "injection", "extruder",
              "calender", "screwconv", "capper", "bagger", "starwheel", "waferstage", "pcbrail", "cellwinder"}
SIGNALS = {"DI": ("switch", "input"), "DO": ("switch", "output"),
           "AI": ("number", "input"), "AO": ("number", "output")}


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Endpoint(Strict):
    id: KEY
    stamp: KEY
    label: str = Field(max_length=320)


class Link(Strict):
    a: Endpoint
    b: Endpoint


class Saved(Strict):
    version: Literal[1] = 1
    links: list[Link] = Field(default_factory=list, max_length=10000)


class Change(Strict):
    revision: KEY
    source: KEY
    target: KEY
    action: Literal["confirm", "remove"]


def digest(*parts):
    return hashlib.sha256(json.dumps(parts, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()[:24]


def read_saved_links(path):
    try:
        with pm_link._plain(path).open("rb") as stream:
            return Saved.model_validate_json(stream.read())
    except FileNotFoundError:
        return Saved()
    except (ValueError, OSError) as exc:
        raise HTTPException(409, "关联文件无法读取，已停止写入。请核对工程目录。") from exc


def canonical(text):
    value = text.strip().upper().removeprefix("%")
    return re.sub(r"^([IQM])X(?=\d+\.\d+$)", r"\1", value)


def compatible(left, right):
    """Only offer traceable pairs. The existing owners of real signal bindings stay authoritative."""
    pair = {left["kind"]: left, right["kind"]: right}
    if len(pair) != 2 or left.get("disabled") or right.get("disabled"):
        return False
    if "io" in pair:
        point = pair["io"]
        var = pair.get("seq") or pair.get("hmi")
        if not var or var["family"] != point["family"]:
            return False
        if var.get("address") and canonical(var["address"]) != canonical(point["address"]):
            return False
        if var["kind"] == "seq":
            return point["direction"] == var["direction"]
        return not var["controllers"] or point["owner"] in var["controllers"]
    if "hmi" in pair and "seq" in pair:
        a, b = pair["hmi"], pair["seq"]
        return a["family"] == b["family"] and (not a["address"] or not b["address"]
                                               or canonical(a["address"]) == canonical(b["address"]))
    if "equipment" in pair:
        return any(kind in pair for kind in ("sim", "probe", "part"))
    if "axis" in pair or "servo" in pair:
        return (("axis" in pair and "servo" in pair)
                or pair.get("sim", {}).get("model") in ("axis", "follower")
                or pair.get("part", {}).get("model") in AXIS_PARTS)
    return False


def identity(node):
    return Endpoint(id=node["id"], stamp=node["stamp"], label=(node["scope"]+" · "+node["name"])[:320])


class Graph:
    def __init__(self, wid):
        self.wid = wid
        self.nodes = {}
        self.issues = []
        self.broken = []
        self.seqs = {}
        self.designs = {}
        self.plcs = {}
        self.inputs = []
        self.occupied = {}
        self.path = plc.automation_path("engineering-links.json")
        self.saved = self.read_links()

    def read_links(self):
        return read_saved_links(self.path)

    def add(self, kind, owner, ref, name, scope, detail, *, signature=None, **fields):
        key = digest(kind, owner, ref)
        if key in self.nodes:
            self.nodes[key].update(disabled=True)
            self.nodes[key]["issues"].append("标识重复，请核对来源工程")
            return self.nodes[key]
        node = dict(id=key, kind=kind, owner=owner, name=name, scope=scope, detail=detail,
                    stamp=digest(name, signature, fields), uses=[], issues=[], links=[], **fields)
        self.nodes[key] = node
        return node

    @staticmethod
    def connect(a, b, reason, mode="source"):
        for start, end in ((a, b), (b, a)):
            start["links"].append(dict(id=end["id"], reason=reason, mode=mode))

    def warn(self, text, kind="", owner=""):
        self.issues.append(dict(text=text[:360], kind=kind, owner=owner))

    def read(self, path):
        pm_link._plain(path)
        if path.stat().st_size > 64 * 1024 * 1024:
            raise ValueError("工程数据文件过大")
        raw = path.read_bytes()
        self.inputs.append((str(path), hashlib.sha256(raw).hexdigest()))
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("无效数据")
        return data

    def collect(self, path, kind, owner, load):
        try:
            load(self.read(path))
        except (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError, OverflowError, RecursionError):
            self.warn(f"{KINDS[kind]} · {path.name} 无法解析，请核对来源文件", kind, owner)

    def table_rows(self, pid, name, wf, records):
        return io_checks.table_rows(wf, records, {})

    def controller(self, folder, data):
        pid = folder.name
        if data["id"] != pid:
            raise ValueError
        title = data["name"]
        self.plcs[pid] = title
        points = defaultdict(list)
        checks = {}
        check = pm_link._plain(folder / "checks.json")
        if check.is_file():
            self.collect(check, "io", pid, lambda d: checks.update(d["workfiles"]))

        def table(wf):
            rows = self.table_rows(pid, path.name, wf, checks.get(path.name, {}))
            addresses = {p["id"]: io_monitor.format_address(p.get("address")) for p in wf["points"]}
            scope = title + " / " + path.name.removesuffix(plc.SUFFIX)
            for p in rows:
                if p["spare"]:
                    continue
                family, direction = SIGNALS.get(p["signal"], ("", ""))
                address = p["address"] or addresses.get(p["id"], "")
                item = self.add("io", pid, (path.name, p["key"]), p["name"] or p["description"] or p["id"],
                                scope, " · ".join(filter(None, [p["signal"], address, p["description"]])),
                                family=family, direction=direction, address=address, signal=p["signal"],
                                signature=[p["id"], p["description"]], disabled=bool(p["duplicate"] or not family))
                points[p["id"]].append(item)
                points[f"{path.name}#{p['id']}"].append(item)
                if p["duplicate"]:
                    item["issues"].append("同一点表地址重复，需先核对原始点表")
                if p["status"] == "fail":
                    item["issues"].append("IO 打点未通过，请复测")
                if not family or not address:
                    item["issues"].append("信号类型或地址缺失")
                item["uses"].append("IO 打点 · " + io_checks.STATUS_TEXT.get(p["status"], "未测"))

        for path in sorted(pm_link._plain(folder / "work").glob("*" + plc.SUFFIX)):
            self.collect(path, "io", pid, table)

        def devices(doc):
            for raw in doc["devices"]:
                device = plc_plan.DeviceItem.model_validate(raw)
                item = self.add("equipment", pid, device.name, device.name, title,
                                " · ".join(filter(None, [MODELS.get(device.type, device.type), device.cabinet, device.description])),
                                signature=[device.type, device.points])
                for pid_ref in device.points:
                    matches = points.get(pid_ref, [])
                    if len(matches) == 1:
                        self.connect(item, matches[0], "PLC 设备清单")
                    else:
                        item["issues"].append(f"点号 {pid_ref} 在 {len(matches)} 张点表中都有，请写成“点表文件名#点号”" if matches
                                              else f"点号 {pid_ref} 在点表中不存在")

        path = pm_link._plain(folder / "plan" / plc_plan.DEVICES)
        if path.is_file():
            self.collect(path, "equipment", pid, devices)

    def screen(self, data):
        doc = Project.model_validate(data)
        refs = defaultdict(list)
        for page in doc.pages:
            for c in page.controls:
                for name, role in ((c.binding, "绑定"), (c.action.variable if c.action.kind == "set" else "", "写入")):
                    if name:
                        refs[name].append(f"{page.name} / {c.name} · {role}")
        absent = [pid for pid in doc.plcProjects if pid not in self.plcs]
        if absent:
            self.warn(doc.name+" 引用的 PLC 工程已移除或不可用 · "+", ".join(absent), "hmi", doc.id)
        for v in doc.variables:
            item = self.add("hmi", doc.id, v.id, v.name, doc.name,
                            " · ".join(filter(None, [v.plcType or {"number":"数值", "switch":"开关", "string":"文本"}[v.type], v.address, v.note])),
                            family=v.type, controllers=doc.plcProjects, address=v.address, signature=v.plcType)
            item["uses"] = refs[v.name]
            if doc.plcProjects:
                item["uses"].append("关联 PLC · "+ "、".join(self.plcs.get(k, k+"（缺失）") for k in doc.plcProjects))

    def sequence(self, data):
        doc = sequences.Sequence.model_validate(data)
        sid = data["id"]
        self.seqs[sid] = data
        refs = defaultdict(list)
        steps = {s.id: str(s.no)+" "+s.name for s in doc.steps}
        for step in doc.steps:
            for action in step.actions:
                refs[action.target.lower()].append("动作 · "+steps[step.id])
                for name in sequence_engine.identifiers(action.value):
                    refs[name.lower()].append("动作表达式 · "+steps[step.id])
        for t in doc.transitions:
            for name in sequence_engine.identifiers(t.condition):
                refs[name.lower()].append("转移 · "+steps.get(t.from_, t.from_)+" → "+steps.get(t.to, t.to))
        for i, rule in enumerate(doc.rules, 1):
            refs[rule.output.lower()].append(f"常驻逻辑 · 第 {i} 条输出")
        order = {rule.id: i for i, rule in enumerate(doc.rules, 1)}
        for rid, field, text in sequence_engine.conditions(data):
            for name in sequence_engine.identifiers(text):
                refs[name.lower()].append(f"常驻逻辑 · 第 {order[rid]} 条{'接通' if field == 'on' else '断开'}条件")
        for v in doc.variables:
            direction = {"input":"输入", "output":"输出", "static":"内部"}[v.dir]
            item = self.add("seq", sid, v.name.lower(), v.name, doc.name,
                            " · ".join(filter(None, [direction+" "+v.type, v.address, v.comment])),
                            family="switch" if v.type == "Bool" else "number", direction=v.dir,
                            address=v.address, signature=v.type)
            item["uses"] = list(dict.fromkeys(refs[v.name.lower()]))

    def design(self, data):
        doc = assemblies.Assembly.model_validate(data)
        parts = {}
        self.designs[doc.id] = parts
        for p in doc.parts:
            item = self.add("part", doc.id, p.id, p.name, doc.name, MODELS.get(p.kind, p.kind)+" · "+{"fixed":"固定", "rotate":"旋转", "translate":"直线"}[p.joint],
                            model=p.kind, device=p.device, signature=[p.device, p.source, p.probe.model_dump() if p.probe else None])
            parts[p.id] = item
            if p.device:
                item["uses"].append("场景中指定设备 · "+p.device)
            if p.probe:
                item["uses"].append("场景检测 · "+" / ".join(filter(None, [p.probe.kind, p.probe.input, p.probe.analog])))
        for p in doc.parts:
            if p.source in parts:
                self.connect(parts[p.id], parts[p.source], "场景传动")
            if p.parent in parts:
                self.connect(parts[p.id], parts[p.parent], "场景安装")

    def servo(self, data):
        study = sizings.Sizing.model_validate(data)
        selected = next((m for m in study.motors if m.id == study.selected), None)
        item = self.add("servo", data["id"], "selection", study.name, "伺服选型",
                        f"{selected.name} · {selected.ratedTorque:g} N·m · {selected.ratedSpeed:g} rpm" if selected else "未选择电机",
                        signature=study.model_dump(), disabled=not selected)
        if not selected:
            item["issues"].append("请在伺服选型中选择电机")

    def motion(self, data):
        for axis in motions.Motion.model_validate(data).axes:
            self.add("axis", data["id"], axis.id, axis.name, data["name"],
                     f"{axis.start:g} → {axis.end:g} {axis.unit} · {axis.vmax:g} {axis.unit}/s", signature=axis.model_dump())

    def simulation(self, data):
        vid = data["id"]
        doc = vsim_validation.VSim.model_validate(data)
        sid = doc.sequenceId
        scene = doc.scene
        devices, probes = {}, {}
        if scene.file:
            path = pm_link._plain(plc.automation_path("vsims", vid, scene.file))
            try:
                info = vsim_scene.inspect_scene(path)
                data["sceneInfo"] = info
                self.inputs.append((str(path), info["revision"]))
            except (OSError, ValueError, KeyError, TypeError, IndexError, OverflowError):
                self.warn(doc.name+" 的已应用 GLB 丢失或不可读", "sim", vid)
        origin = pm_link.assembly_id(data)
        parts = self.designs.get(origin, {})
        if origin and origin not in self.designs:
            self.warn(doc.name+" 引用的 3D 场景不可用 · "+origin, "sim", vid)

        def port(item, name, field, direction):
            key = digest("seq", sid, name.strip().lower())
            if key in self.nodes:
                self.connect(item, self.nodes[key], direction+" · "+field)
            else:
                item["issues"].append(f"{field} 找不到逻辑变量 {name}")

        replaced = {name.lower() for probe in (scene.spatial.probes if scene.spatial else []) if probe.replace
                    for name in (probe.input, probe.analog) if name}
        for d in doc.devices:
            node = self.add("sim", vid, d.id, d.name, doc.name, MODELS.get(d.kind, d.kind)+" · "+d.id, model=d.kind,
                            signature=[sid, list(vsim_validation.device_ports(d))])
            devices[d.id] = node
            for field, name, direction, _ in vsim_validation.device_ports(d):
                if name:
                    note = "设备反馈" if direction == "write" else "设备指令"
                    if direction == "write" and name.lower() in replaced:
                        note += "（已由探头替代）"
                    port(node, name, field, note)
        for b in scene.bindings:
            if b.device in devices:
                devices[b.device]["uses"].append(f"已应用 3D · {b.node} / {b.role}")
        for p in scene.spatial.probes if scene.spatial else []:
            node = self.add("probe", vid, p.id, p.name, doc.name, MODELS.get(p.kind, p.kind)+" · "+(p.target or "全部目标"),
                            model=p.kind, signature=[sid, p.model_dump()])
            probes[p.id] = node
            node["uses"].append("已应用 3D · "+p.node)
            for field, name in (("开关量", p.input), ("模拟量", p.analog)):
                if name:
                    port(node, name, field, "探头反馈" + ("（替代）" if p.replace else ""))
            if p.id in parts:
                self.connect(node, parts[p.id], "3D 场景 · 保存版")
            if p.target in parts:
                self.connect(node, parts[p.target], "检测目标 · 3D 场景")
        for part in parts.values():
            device = part.get("device")
            if device in devices:
                self.connect(part, devices[device], "3D 场景指定设备 · 保存版")
            elif device:
                part["issues"].append(doc.name+" 中没有指定设备 "+device)
        self.check_simulation(doc, vid, sid, devices, probes)

    def check_simulation(self, doc, vid, sid, devices, probes):
        for problem in vsim_validation.check(doc, self.seqs.get(sid))["issues"]:
            if problem["level"] != "error":
                continue
            path = problem["path"].split(".")
            target = devices.get(path[1]) if path[0] == "devices" and len(path) > 1 else (
                probes.get(path[2]) if path[:2] == ["scene", "spatial"] and len(path) > 2 else None)
            if target:
                target["issues"].append(problem["text"])
            else:
                self.warn(doc.name+" · "+problem["text"], "sim", vid)

    def scan(self):
        base = plc.store_root()
        for folder in sorted(pm_link._plain(plc.projects_dir()).glob("*")):
            if SHORT.fullmatch(folder.name) and pm_link._plain(folder).is_dir():
                self.collect(folder / "project.json", "io", folder.name, lambda d: self.controller(folder, d))
        for kind, directory, load in (
            ("hmi", base / "projects", self.screen), ("hmi", base / "weintek-projects", self.screen),
            ("seq", sequences.sequences_dir(), self.sequence), ("part", assemblies.root(), self.design),
            ("servo", sizings.sizings_dir(), self.servo), ("axis", motions.motions_dir(), self.motion),
            ("sim", plc.automation_path("vsims"), self.simulation),
        ):
            for path in sorted(pm_link._plain(directory).glob("*" if kind == "sim" else "*.json")):
                owner = path.name if kind == "sim" else path.stem
                if not re.fullmatch("[0-9a-f]{32}" if kind == "hmi" else "[0-9a-f]{12}", owner):
                    continue

                def registered(data):
                    if data.get("id") != owner:
                        raise ValueError
                    load(data)
                self.collect(path / "vsim.json" if kind == "sim" else path, kind, owner, registered)
        self.revision = digest(self.wid, self.inputs, self.saved.model_dump())
        self.resolve()
        return self

    def free(self, a, b):
        for point, var in ((a, b), (b, a)):
            if point["kind"] == "io" and self.occupied.get(var["id"], point["id"]) != point["id"]:
                return False
        return True

    def resolve(self):
        confirmed = set()
        for link in self.saved.links:
            a, b = self.nodes.get(link.a.id), self.nodes.get(link.b.id)
            reason = ""
            if not a or not b:
                reason = "来源对象已移除或改名"
            elif not compatible(a, b) or not self.free(a, b):
                reason = "类型、方向、地址或归属冲突"
            elif link.a.stamp != a["stamp"] or link.b.stamp != b["stamp"]:
                reason = "来源已变化，请核对后重新确认"
            if reason:
                self.broken.append(dict(a=link.a.model_dump(), b=link.b.model_dump(), reason=reason,
                                        canConfirm=bool(a and b and compatible(a, b) and self.free(a, b))))
                for node in (a, b):
                    if node:
                        node["issues"].append(reason)
                continue
            self.connect(a, b, "人工确认", "manual")
            confirmed.add(frozenset((a["id"], b["id"])))
            for point, var in ((a, b), (b, a)):
                if point["kind"] == "io":
                    self.occupied[var["id"]] = point["id"]

        # Addresses are evidence for suggestions only. Never infer physical IO from HMI names.
        by_address, by_name = defaultdict(list), defaultdict(list)
        for item in self.nodes.values():
            if item["kind"] == "io" and item["address"]:
                by_address[canonical(item["address"])].append(item)
            if item["kind"] == "seq":
                by_name[item["name"].casefold()].append(item)
        for item in self.nodes.values():
            if item["kind"] not in ("hmi", "seq"):
                continue
            if item["id"] not in self.occupied:
                rows = by_address.get(canonical(item["address"]), [])
                choices = [p for p in rows if compatible(p, item)]
                if len(choices) > 1:
                    item["issues"].append("多个点表条目地址相同，请核对控制器和表名")
                elif not choices and rows:
                    item["issues"].append("同地址点位与变量的类型、方向或 PLC 归属不符")
                elif not choices and re.fullmatch(r"[IQ](?:\d+\.\d+|[BWD]\d+)", canonical(item["address"])):
                    item["issues"].append("在当前项目中找不到该 IO 地址")
                if len(choices) > 40:
                    item["issues"].append("匹配超过 40 项，请在添加关联中筛选")
                for point in choices[:40]:
                    self.connect(point, item, "地址相同", "suggestion")
            if item["kind"] == "hmi":
                for seq in by_name.get(item["name"].casefold(), [])[:40]:
                    if compatible(item, seq) and frozenset((item["id"], seq["id"])) not in confirmed:
                        self.connect(item, seq, "同名变量", "suggestion")

    def result(self):
        return dict(nodes=list(self.nodes.values()), broken=self.broken, issues=self.issues,
                    revision=self.revision, kinds=KINDS, workspaceId=self.wid)

    def mutate(self, body):
        if body.revision != self.revision:
            raise HTTPException(409, "来源或关联已变化，请刷新后重选")
        pair = {body.source, body.target}
        links = [item for item in self.saved.links if {item.a.id, item.b.id} != pair]
        if body.action == "confirm":
            a, b = self.nodes.get(body.source), self.nodes.get(body.target)
            if not a or not b or not compatible(a, b) or not self.free(a, b):
                raise HTTPException(422, "对象缺失、存在冲突或不能关联，请核对类型、方向、地址和已有关系")
            if len(links) >= 10000:
                raise HTTPException(422, "单个项目最多保存一万条人工关联")
            links.append(Link(a=identity(a), b=identity(b)))
        elif len(links) == len(self.saved.links):
            raise HTTPException(404, "找不到这条人工关联")
        self.saved = Saved(links=links)
        atomic_json(self.path, self.saved.model_dump())


@router.get("")
def connections(request: Request, workspaceId: str = LOCAL, source: KEY | None = None):
    assemblies.window(request)
    with _lock:
        graph = Graph(workspaceId).scan()
        if not source:
            return graph.result()
        node = graph.nodes.get(source)
        if not node:
            raise HTTPException(409, "对象已变化，请刷新")
        existing = {e["id"] for e in node["links"] if e["mode"] == "manual"}
        return dict(revision=graph.revision, ids=[n["id"] for n in graph.nodes.values()
                    if n["id"] not in existing and compatible(node, n) and graph.free(node, n)])


@router.post("")
def update(request: Request, body: Change, workspaceId: str = LOCAL):
    assemblies.window(request)
    with _lock, plc.lock:
        graph = Graph(workspaceId).scan()
        try:
            graph.mutate(body)
        except OSError as exc:
            raise HTTPException(409, "无法写入关联，请检查目录权限和可用空间") from exc
        return {"saved": True}


@router.get("/trace")
def trace(workspaceId: str = LOCAL, query: str = Query("", max_length=100), focus: KEY | None = None,
          offset: int = Query(0, ge=0), limit: int = Query(24, ge=1, le=64)):
    with _lock:
        graph = Graph(workspaceId).scan()

    def summary(n):
        return {k: n[k] for k in ("id", "kind", "owner", "scope", "name", "detail")}

    answer = dict(workspaceId=workspaceId, revision=graph.revision, kinds=KINDS,
                  warnings=graph.issues[:12], warningCount=len(graph.issues), brokenCount=len(graph.broken),
                  broken=graph.broken[:8], basis="已保存文件。suggestion 仅为候选，manual 为人工记录，source 为源文件引用。")
    if focus:
        n = graph.nodes.get(focus)
        if not n:
            raise HTTPException(404, "找不到当前项目的对象，请重新查询")
        answer.update(object=summary(n), uses=n["uses"][:32], issues=n["issues"][:16])
        rows = [{**summary(graph.nodes[e["id"]]), **e} for e in n["links"]]
    else:
        text = query.strip().casefold()
        rows = [dict(**summary(n), issueCount=len(n["issues"]), references=len(n["links"]))
                for n in graph.nodes.values() if not text or text in " ".join(
                    (n["name"], n["scope"], n["detail"], n["owner"], *n["uses"])).casefold()]
    end = offset+limit
    return dict(**answer, total=len(rows), items=rows[offset:end], nextOffset=end if end < len(rows) else None)

"""Explicit, session-only bindings between a local draft page and one Unified engineering screen."""

from __future__ import annotations

import json
import os
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import Literal
from .models import NAME, Control, Page, Project, Variable

BRIDGE = Path(__file__).resolve().parents[1] / "bridges" / "siemens" / "openness.ps1"
BASE_DLL = "Siemens.Engineering.Base.dll"
UNIFIED_DLL = "Siemens.Engineering.WinCCUnified.dll"


def _assembly():
    candidates = []
    if os.environ.get("HMI_TIA_V21_ASSEMBLY"):
        candidates.append(Path(os.environ["HMI_TIA_V21_ASSEMBLY"]))
    if os.name == "nt":
        import winreg

        try:
            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"SOFTWARE\Siemens\Automation\Openness\21.0\PublicAPI\21.0.0.0\net48",
            ) as key:
                location = winreg.QueryValueEx(key, "Siemens.Engineering.Base")[0]
                candidates.append(Path(location))
        except OSError:
            pass
    candidates.append(
        Path(os.environ.get("ProgramFiles", "C:/Program Files"))
        / "Siemens/Automation/Portal V21/PublicAPI/V21/net48"
        / BASE_DLL
    )
    for candidate in candidates:
        dll = candidate / BASE_DLL if candidate.is_dir() else candidate
        if dll.name.lower() == BASE_DLL.lower() and dll.is_file() and dll.with_name(UNIFIED_DLL).is_file():
            return dll
    return None


def _call(operation, pid=0, payload=None):
    dll = _assembly()
    if not dll:
        raise ValueError("未检测到博途 V21.0 Openness 和 WinCC Unified。草稿可以继续编辑。")
    shell = (
        Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    )
    with TemporaryDirectory(prefix="hmi-tia-request-") as temporary:
        request = Path(temporary) / "request.json"
        request.write_text(json.dumps(payload or {}, ensure_ascii=False), encoding="utf-8")
        try:
            completed = subprocess.run(
                [
                    str(shell),
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "RemoteSigned",
                    "-File",
                    str(BRIDGE),
                    "-AssemblyPath",
                    str(dll),
                    "-Operation",
                    operation,
                    "-ProcessId",
                    str(pid),
                    "-RequestPath",
                    str(request),
                ],
                capture_output=True,
                timeout=90,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            result = json.loads(completed.stdout.decode("utf-8-sig"))
        except (OSError, subprocess.TimeoutExpired, UnicodeError, ValueError) as exc:
            raise ValueError("博途桥未返回可确认的结果，请核对工程后重新连接") from exc
        if completed.returncode or result.get("error"):
            raise ValueError(result.get("error") or "连接博途失败，请检查 Openness 权限和组件版本")
        return result


class Bind(BaseModel):
    processId: int = Field(gt=0)
    instanceKey: str = Field(pattern=r"^\d+-\d+$", max_length=80)
    tiaProject: str = Field(min_length=1, max_length=256)
    projectPath: str = Field(min_length=1, max_length=2048)
    device: str = Field(min_length=1, max_length=512)
    screen: str = Field(min_length=1, max_length=128)
    screenWindowPath: str | None = Field(default=None, max_length=256)
    mode: Literal["existing", "create"]
    pageId: str
    expectedRevision: int = Field(ge=1)


TYPES = {"rectangle": "HmiRectangle", "line": "HmiLine", "label": "HmiTextBox", "button": "HmiButton"}
REVERSE = {value: key for key, value in TYPES.items()}
GEOMETRY = {"x": "Left", "y": "Top", "w": "Width", "h": "Height"}


def project_screen(native, page_name, page_id, variables=None):
    controls, identities = [], {}
    variables = variables if variables is not None else []
    for item in native["items"]:
        kind = REVERSE.get(item["type"])
        attrs = item["attributes"]
        tag_name = ""
        if item["type"] == "HmiIOField":
            binding = item.get("binding") or {}
            tag_name = binding.get("tag", "")
            if not NAME.fullmatch(tag_name) or item.get("ioFieldType") not in ("Output", "InputOutput"):
                continue
            variable = next((v for v in variables if v.name == tag_name), None)
            if variable is None:
                if str(binding.get("dataType", "")).lower() not in {
                    "byte",
                    "word",
                    "dword",
                    "int",
                    "dint",
                    "real",
                    "lreal",
                    "uint",
                    "udint",
                    "int16",
                    "int32",
                    "float",
                    "double",
                }:
                    continue
                variables.append(Variable(id=uuid.uuid4().hex, name=tag_name, type="number"))
            elif variable.type != "number":
                continue
            kind = (
                "numeric-display"
                if binding.get("readOnly") or item["ioFieldType"] == "Output"
                else "numeric-input"
            )
        if not kind or not all(field in attrs for field in GEOMETRY.values()):
            continue
        ident = uuid.uuid5(uuid.NAMESPACE_URL, item["name"]).hex
        values = {key: attrs[attr] for key, attr in GEOMETRY.items()}
        if (
            min(values.values()) < 0
            or values["w"] < 2
            or values["h"] < 2
            or values["x"] + values["w"] > native["width"]
            or values["y"] + values["h"] > native["height"]
        ):
            continue
        strings = attrs.get("Text") or []
        language = next((t for t in strings if t.get("Language") == "zh-CN"), strings[0] if strings else {})
        if len(language.get("Text", "")) > 500:
            continue
        control = Control(
            id=ident,
            name=item["name"][:48],
            kind=kind,
            **values,
            text=language.get("Text", ""),
            binding=tag_name,
            fill=attrs.get("BackColor", "#ffffff"),
            border=attrs.get("BorderColor", attrs.get("LineColor", "#d5deea")),
            textColor=attrs.get("ForeColor", attrs.get("ForegroundColor", "#172b4d")),
        )
        controls.append(control)
        identities[ident] = item["name"]
    return Page(
        id=page_id, name=page_name, background=native.get("background", "#edf2f7"), controls=controls
    ), identities


def build_native_change_numeric(c, before, name, attr):
    mapped = dict(GEOMETRY)
    diff = {k for k in c.model_dump() if before and getattr(c, k) != getattr(before, k)}
    if before and (c.kind != before.kind or diff - set(mapped)):
        raise ValueError("数值控件当前仅支持原生几何编辑；绑定修改请在博途中完成")
    if not before and (
        not c.binding
        or c.unit
        or c.decimals != 1
        or c.minimum != 0
        or c.maximum != 100
        or c.action.kind != "none"
    ):
        raise ValueError("数值控件需要已配置的 HMI 标签；单位、小数位与范围尚未映射")
    attributes = {native: getattr(c, key) for key, native in mapped.items() if not before or key in diff}
    if before and any(k not in attr for k in attributes):
        raise ValueError("数值控件几何属性无法回读")
    result = {"name": name, "type": "HmiIOField", "create": not bool(before), "attributes": attributes}
    if not before:
        attributes["ForegroundColor"] = c.textColor
        result.update(
            binding={"tag": c.binding, "readOnly": c.kind == "numeric-display"},
            ioFieldType="Output" if c.kind == "numeric-display" else "InputOutput",
        )
    return result


def changes_for(previous, page, identities, baseline, project=None, target=None):
    old = {control.id: control for control in previous.controls} if previous else {}
    if old.keys() - {control.id for control in page.controls}:
        raise ValueError("本次编辑包含删除原生对象，请在博途中核对；本地草稿已保留")
    old_order = list(old)
    if [c.id for c in page.controls if c.id in old] != old_order:
        raise ValueError("当前连接不支持调整原生图层顺序")
    items = {item["name"]: item for item in baseline.get("items", [])}
    result = []
    for c in page.controls:
        before = old.get(c.id)
        if before == c:
            continue
        if c.kind == "status":
            if not c.binding or before and (c.binding != before.binding or before.kind != "status"):
                raise ValueError(f"「{c.name}」需要与原生工程一致的 BOOL 标签")
            if before and any(
                getattr(c, k) != getattr(before, k) for k in c.model_dump() if k not in {*GEOMETRY, "border"}
            ):
                raise ValueError("状态灯当前支持在线修改位置、大小和边框")
            prefix = identities.get(c.id, "HMI_" + c.id.replace("-", "_"))
            for suffix, color in [("Off", "#75839a"), ("On", "#16855b")]:
                name = prefix + "_" + suffix
                attrs = {
                    a: getattr(c, k)
                    for k, a in GEOMETRY.items()
                    if not before or getattr(before, k) != getattr(c, k)
                }
                if not before:
                    attrs.update(BackColor=color, BorderColor=c.border)
                elif before.border != c.border:
                    attrs["BorderColor"] = c.border
                if not before and name in items:
                    raise ValueError("状态灯原生对象名称冲突")
                if attrs:
                    change = {
                        "name": name,
                        "type": "HmiRectangle",
                        "create": not bool(before),
                        "attributes": attrs,
                    }
                    if suffix == "On" and not before:
                        change["binding"] = {"property": "Visible", "tag": c.binding, "readOnly": True}
                    result.append(change)
            continue
        if c.kind in ("numeric-display", "numeric-input"):
            name = identities.get(c.id, "HMI_" + c.id.replace("-", "_"))
            if not before and name in items:
                raise ValueError("原生对象名称冲突")
            result.append(
                build_native_change_numeric(c, before, name, items.get(name, {}).get("attributes", {}))
            )
            continue
        typename = TYPES.get(c.kind)
        if not typename or (before and c.kind != before.kind):
            raise ValueError(f"「{c.name}」的控件类型尚不支持在线写入")
        name = identities.get(c.id, "HMI_" + c.id.replace("-", "_"))
        if not before and name in items:
            raise ValueError(f"原生对象名称冲突：{name}")
        attr = items.get(name, {}).get("attributes", {})
        diff = {k for k in c.model_dump() if before and getattr(c, k) != getattr(before, k)}
        mapped = {**GEOMETRY}
        if c.kind != "line":
            mapped.update(fill="BackColor", border="BorderColor")
        else:
            mapped.update(border="LineColor")
        if c.kind in ("label", "button"):
            mapped.update(textColor="ForeColor", text="Text")
        if before and diff - set(mapped):
            raise ValueError(
                f"「{c.name}」的这些属性需要在博途中设置：{', '.join(sorted(diff - set(mapped)))}"
            )
        if not before and (
            c.binding or c.kind in ("label", "button") and (c.fontSize != 22 or c.align != "center")
        ):
            raise ValueError(f"「{c.name}」带有尚未验证的交互、字号或对齐方式，请先保留为草稿")
        attributes = {}
        for field, native_field in mapped.items():
            if before and field not in diff:
                continue
            if before and native_field not in attr:
                raise ValueError(f"「{c.name}」的 {native_field} 无法从博途读回")
            value = getattr(c, field)
            if field == "text":
                if not before and not value:
                    continue
                languages = attr.get("Text") or []
                lang = next(
                    (t["Language"] for t in languages if t["Language"] == "zh-CN"),
                    languages[0]["Language"] if languages else "zh-CN",
                )
                value = [{"Language": lang, "Text": value}]
            attributes[native_field] = value
        change = {"name": name, "type": typename, "create": not bool(before), "attributes": attributes}
        if not before and c.action.kind == "set":
            var = (
                next((v for v in project.variables if v.name == c.action.variable), None) if project else None
            )
            if not var or var.type == "string" or (var.type == "switch" and c.action.value not in (0, 1)):
                raise ValueError(f"「{c.name}」的赋值变量或类型不匹配")
            change["buttonAction"] = {
                "kind": "set",
                "tag": var.name,
                "value": bool(c.action.value) if var.type == "switch" else c.action.value,
            }
        elif not before and c.action.kind == "navigate":
            dest = next((p for p in project.pages if p.id == c.action.pageId), None) if project else None
            if not dest or not target or not target.get("screenWindowPath"):
                raise ValueError(f"「{c.name}」需要指定目标画面及其在博途中的画面窗口路径")
            change["buttonAction"] = {
                "kind": "navigate",
                "screen": target["screen"] if dest.id == page.id else dest.name,
                "window": target["screenWindowPath"],
            }
        result.append(change)
    return result


class Link:
    def __init__(self):
        self.lock = threading.RLock()
        self.state = "disconnected"
        self.reason = ""
        self.target = None
        self.native = {}
        self.identities = {}
        self.page = None
        self.confirmed = None
        self.pending = None
        self.busy = False
        self.last_probe = 0.0

    def status(self):
        return {
            "state": self.state,
            "connected": self.state in ("connected", "syncing"),
            "reason": self.reason,
            "target": self.target,
            "confirmedRevision": self.confirmed,
            "canWrite": self.state == "connected",
        }


class Connections:
    def __init__(self, call=_call):
        self.call = call
        self.lock = threading.RLock()
        self.links = {}
        self.pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="hmi-unified")

    def link(self, store, ident):
        with self.lock:
            return self.links.setdefault((str(store.root), ident), Link())

    def apply(self, link, page, project, create):
        size = project.screen
        if not create and (size.width, size.height) != (link.native["width"], link.native["height"]):
            raise ValueError("本地工程分辨率与已绑定的博途画面不一致")
        changes = changes_for(
            None if create else link.page, page, link.identities, link.native, project, link.target
        )
        changes_background = create or page.background != link.page.background
        if not create and page.name != link.page.name:
            raise ValueError("绑定期间改名请在博途中完成，再重新读取")
        if not create and not changes and not changes_background:
            return
        target = link.target
        payload = {
            **target,
            "width": size.width,
            "height": size.height,
            "create": create,
            "expected": link.native,
            "changes": changes,
        }
        if changes_background:
            payload["background"] = page.background
        result = self.call("apply", target["processId"], payload)
        observed = result["screen"]
        if not result.get("applied") or (observed["width"], observed["height"]) != (size.width, size.height):
            raise ValueError("博途未确认画面写入结果")
        targets = {item["name"]: item for item in observed["items"]}
        for change in changes:
            item = targets.get(change["name"])
            if not item or item["type"] != change["type"]:
                raise ValueError("原生对象回读不一致")
            binding = change.get("binding")
            if binding and any(
                (item.get("binding") or {}).get(key) != value for key, value in binding.items()
            ):
                raise ValueError("原生对象变量绑定回读不一致")
            if change.get("ioFieldType") and change["ioFieldType"] != item.get("ioFieldType"):
                raise ValueError("数值控件的输入输出模式回读不一致")
            if change.get("binding") and (
                item.get("binding") != change["binding"] or item.get("ioFieldType") != change["ioFieldType"]
            ):
                raise ValueError("数值控件绑定或输入输出模式回读不一致")
            for k, v in change["attributes"].items():
                read = item["attributes"].get(k)
                if k == "Text":
                    valid = all(t in (read or []) for t in v)
                elif k.endswith("Color"):
                    valid = str(read).upper() == v.upper()
                else:
                    valid = read == v
                if not valid:
                    raise ValueError(f"{change['name']} / {k} 回读不一致")
        if changes_background and observed.get("background", "").upper() != page.background.upper():
            raise ValueError("博途画面背景回读不一致")
        link.native = observed
        link.identities.update(
            {c.id: link.identities.get(c.id, "HMI_" + c.id.replace("-", "_")) for c in page.controls}
        )

    def connect(self, store, ident, req):
        link = self.link(store, ident)
        # Serialize binding and local revision changes; subsequent saves queue by this exact page.
        with store.lock, link.lock:
            project = store.load(ident)
            if project.platform_id != "siemens" or project.revision != req.expectedRevision:
                raise ValueError("请重新读取西门子草稿和当前修订")
            if link.busy or link.state == "connected":
                raise ValueError("请先断开当前目标")
            local = next((p for p in project.pages if p.id == req.pageId), None)
            if not local:
                raise ValueError("本地画面不存在")
            link.target = req.model_dump(exclude={"mode", "expectedRevision"})
            link.confirmed, link.native, link.identities = None, {}, {}
            try:
                if req.mode == "create":
                    self.apply(link, local, project, True)
                else:
                    native = self.call("read", req.processId, link.target)["screen"]
                    if (native["width"], native["height"]) != (project.screen.width, project.screen.height):
                        raise ValueError("请使用与原生画面相同分辨率的草稿")
                    # Read into a separate local page, preserving all authored draft pages.
                    native_name = req.screen[:28]
                    base = native_name if NAME.fullmatch(native_name) else "博途画面"
                    title = base
                    for i in range(1, 32):
                        if title not in {p.name for p in project.pages}:
                            break
                        title = f"{base}{i}"
                    local, mapping = project_screen(native, title, uuid.uuid4().hex, project.variables)
                    data = project.model_dump()
                    data["pages"].append(local.model_dump())
                    project = store.save(Project.model_validate(data))
                    link.target["pageId"] = local.id
                    link.native, link.identities = native, mapping
                link.page = local.model_copy(deep=True)
                link.confirmed = project.revision
                link.state, link.reason = "connected", ""
                return {"project": project.model_dump(), "status": link.status()}
            except Exception as exc:
                link.state, link.reason = "paused", str(exc)
                raise

    def on_saved(self, store, project):
        if project.platform_id != "siemens":
            return
        link = self.link(store, project.id)
        with link.lock:
            if link.state not in ("connected", "syncing"):
                return
            link.pending = project.model_copy(deep=True)
            if link.busy:
                return
            link.busy, link.state = True, "syncing"
            self.pool.submit(self.drain, link)

    def drain(self, link):
        while True:
            with link.lock:
                project, link.pending = link.pending, None
                if project is None:
                    link.busy, link.state = False, "connected"
                    return
            try:
                page = next((p for p in project.pages if p.id == link.target["pageId"]), None)
                if not page:
                    raise ValueError("绑定的本地画面已删除；请重新核对博途工程")
                self.apply(link, page, project, False)
                with link.lock:
                    link.page, link.confirmed = page, project.revision
            except Exception as error:
                with link.lock:
                    link.pending, link.busy, link.state, link.reason = None, False, "paused", str(error)
                return

    def disconnect(self, store, ident):
        link = self.link(store, ident)
        with link.lock:
            if link.busy:
                raise ValueError("正在等待博途写入回执，请稍后断开")
            link.state, link.reason = "disconnected", ""
            return link.status()

    def inspect_status(self, store, ident):
        link = self.link(store, ident)
        with link.lock:
            if link.state != "connected" or time.monotonic() - link.last_probe < 10:
                return link.status()
            link.last_probe = time.monotonic()
            target = link.target
        try:
            items = self.call("instances")["instances"]
            if not any(
                i["id"] == target["processId"] and i.get("instanceKey") == target["instanceKey"]
                for i in items
            ):
                raise ValueError("博途实例已关闭，请检查目标并重新连接。")
        except (ValueError, OSError, KeyError) as error:
            with link.lock:
                if link.target is target and link.state == "connected":
                    link.state, link.reason = "paused", str(error)
        with link.lock:
            return link.status()

    def compare(self, store, ident):
        link = self.link(store, ident)
        with store.lock, link.lock:
            if not link.target or not link.page or link.busy:
                raise ValueError("没有可核对的已绑定画面，或仍在等待写入回执")
            project = store.load(ident)
            page = next((p for p in project.pages if p.id == link.target["pageId"]), None)
            remote = self.call("read", link.target["processId"], link.target)["screen"]
            original = {r["name"]: r for r in link.native["items"]}
            observed = {r["name"]: r for r in remote["items"]}
            remote_changed = [
                name
                for name in sorted(original.keys() | observed.keys())
                if original.get(name) != observed.get(name)
            ]
            if remote.get("background") != link.native.get("background") or (
                remote["width"],
                remote["height"],
            ) != (link.native["width"], link.native["height"]):
                remote_changed.insert(0, "画面属性")
            old = {c.id: c for c in link.page.controls}
            now = {c.id: c for c in page.controls} if page else {}
            local_changed = [
                (now.get(i) or old[i]).name
                for i in sorted(old.keys() | now.keys())
                if old.get(i) != now.get(i)
            ]
            if not page or page.background != link.page.background or page.name != link.page.name:
                local_changed.insert(0, "画面属性")
            return {
                "local": local_changed,
                "remote": remote_changed,
                "baseRevision": link.confirmed,
                "localRevision": project.revision,
                "canResume": remote == link.native and page is not None,
            }

    def resume(self, store, ident, expected_revision):
        link = self.link(store, ident)
        with store.lock, link.lock:
            if link.busy or link.state not in ("paused", "disconnected") or not link.page:
                raise ValueError("此连接不能恢复，请重新选择画面")
            project = store.load(ident)
            if project.revision != expected_revision:
                raise ValueError("本地草稿已更新，请重新核对变化")
            actual = self.call("read", link.target["processId"], link.target)["screen"]
            if actual != link.native:
                raise ValueError("博途画面已更改。可读入新的本地页，或将本地草稿另建为博途画面。")
            link.state, link.reason = "connected", ""
            self.on_saved(store, project)
            return link.status()


connections = Connections()


def router(active_store, load_project):
    routes = APIRouter()

    @routes.get("/api/siemens/instances")
    def instances():
        if _assembly() is None:
            return {
                "instances": [],
                "available": False,
                "reason": "未检测到本机博途 V21.0 Openness / WinCC Unified；当前为离线创作。",
            }
        try:
            return _call("instances")
        except ValueError as e:
            raise HTTPException(409, str(e)) from e

    @routes.get("/api/siemens/targets/{pid}")
    def targets(pid: int):
        try:
            return _call("targets", pid)
        except ValueError as e:
            raise HTTPException(409, str(e)) from e

    @routes.get("/api/projects/{ident}/siemens")
    def status(ident: str):
        load_project(ident)
        return connections.inspect_status(active_store(), ident)

    @routes.get("/api/projects/{ident}/siemens/compare")
    def compare(ident: str):
        load_project(ident)
        try:
            return connections.compare(active_store(), ident)
        except (ValueError, OSError, KeyError) as e:
            raise HTTPException(409, str(e)) from e

    @routes.post("/api/projects/{ident}/siemens/resume")
    def resume(ident: str, expectedRevision: int):
        load_project(ident)
        try:
            return connections.resume(active_store(), ident, expectedRevision)
        except (ValueError, OSError, KeyError) as e:
            raise HTTPException(409, str(e)) from e

    @routes.post("/api/projects/{ident}/siemens/connect")
    def connect(ident: str, body: Bind):
        load_project(ident)
        try:
            return connections.connect(active_store(), ident, body)
        except (OSError, ValueError, KeyError, TypeError) as e:
            raise HTTPException(409, str(e)) from e

    @routes.post("/api/projects/{ident}/siemens/disconnect")
    def disconnect(ident: str):
        load_project(ident)
        try:
            return connections.disconnect(active_store(), ident)
        except ValueError as e:
            raise HTTPException(409, str(e)) from e

    return routes

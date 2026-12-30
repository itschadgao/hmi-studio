"""IO monitor screens for an HMI project, laid out from the point tables of a PLC project.

Each IO point becomes a variable named like the point (address, PLC type and description included, the same rules as
the workbench's "导入 PLC 点表"), and pages list the points: digital points as status lamps, analog points as raw
values with their range and unit. Pages are grouped by module (or cabinet, or signal type) and split to fit the
screen; an index page links to all of them. Nothing is saved here: the caller submits the result as a draft that
the engineer reviews in the workbench. Generating again replaces the pages made before (their ids start with
"iomon-") and keeps everything else.
"""
from __future__ import annotations

import math
import re
import uuid
from collections import defaultdict
from typing import Any, Callable, Literal

from fastapi import APIRouter, HTTPException
from pydantic import ValidationError

from plc_kernel.address import to_s7_200_smart

from . import plc, plc_insight
from .models import NAME, Project

PREFIX = "iomon-"
INDEX_ID = PREFIX + "index"
INDEX_NAME = "IO总览"
MAX_PAGES = 30
MAX_VARIABLES = 1000
SIGNALS = ("DI", "DO", "AI", "AO")
NUMERIC = {"byte", "word", "dword", "lword", "sint", "usint", "int", "uint", "dint", "udint", "lint", "ulint", "real", "lreal"}
RAW_FULL_SCALE = {"int": 27648, "word": 27648, "uint": 27648}
GroupBy = Literal["auto", "module", "cabinet", "signal"]

PALETTES = {
    "light": {"base": "#eef2f6", "header": "#1f2a37", "headerInk": "#ffffff", "headerMuted": "#b8c4d2", "ink": "#172b4d",
              "muted": "#5b6b7f", "paper": "#ffffff", "edge": "#d5deea", "button": "#33465c", "buttonInk": "#ffffff", "value": "#0b5cad"},
    "dark": {"base": "#111821", "header": "#0b1118", "headerInk": "#e6edf5", "headerMuted": "#8796a8", "ink": "#e6edf5",
             "muted": "#93a4b8", "paper": "#1a2430", "edge": "#2a3746", "button": "#26364a", "buttonInk": "#e6edf5", "value": "#7cc4ff"},
    "contrast": {"base": "#000000", "header": "#000000", "headerInk": "#ffffff", "headerMuted": "#ffffff", "ink": "#ffffff",
                 "muted": "#e0e0e0", "paper": "#000000", "edge": "#ffffff", "button": "#000000", "buttonInk": "#ffffff", "value": "#ffff00"},
}


# ---------------------------------------------------------------- points to variables (same rules as plcPoints.ts)


def format_address(address: dict[str, Any] | None) -> str:
    """TIA Portal style (%I0.0, %IW64, %MD10); IEC text already in the file is kept."""
    if not address:
        return ""
    raw = str(address.get("raw") or "").strip()
    if raw.startswith("%"):
        return raw[:32]
    area, width, byte, bit = address.get("area"), address.get("width"), address.get("byte"), address.get("bit")
    if not isinstance(area, str) or area not in ("I", "Q", "M", "V", "AI", "AQ") or not isinstance(byte, int) or byte < 0:
        return ""
    if area in ("V", "AI", "AQ"):  # S7-200 SMART writes these without a percent sign.
        return to_s7_200_smart(address) if width in ("B", "W", "D") or isinstance(bit, int) and 0 <= bit <= 7 else ""
    if width == "X":
        return f"%{area}{byte}.{bit}" if isinstance(bit, int) and 0 <= bit <= 7 else ""
    return f"%{area}{width}{byte}" if width in ("B", "W", "D") else ""


def value_type(data_type: str, signal: str | None) -> str | None:
    key = data_type.lower()
    if key == "bool":
        return "switch"
    if key in NUMERIC:
        return "number"
    if key:
        return None
    return {"DI": "switch", "DO": "switch", "AI": "number", "AO": "number"}.get(signal or "")


def as_variable(point: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    name = (point.get("name") or "").strip()
    if point.get("spare"):
        return None, "备用点"
    if not name:
        return None, "还没有命名"
    if not NAME.fullmatch(name):
        return None, "名称不符合变量名规则"
    plc_type = (point.get("data_type") or "").strip()
    kind = value_type(plc_type, point.get("signal"))
    if not kind:
        return None, f"类型 {plc_type or '未知'} 暂不支持"
    return {"name": name, "type": kind, "plcType": plc_type[:16], "address": format_address(point.get("address")),
            "note": (point.get("description") or "").strip()[:240]}, ""


def merge_variables(project: dict[str, Any], wanted: list[dict[str, Any]]) -> tuple[int, int]:
    by_name = {v["name"].lower(): v for v in project["variables"]}
    added = updated = 0
    for item in wanted:
        target = by_name.get(item["name"].lower())
        if target is None:
            variable = {"id": "v" + uuid.uuid4().hex[:12], "initial": 0, **item}
            project["variables"].append(variable)
            by_name[item["name"].lower()] = variable
            added += 1
            continue
        if target.get("type") != item["type"]:
            target["type"], target["initial"] = item["type"], 0
        target["address"], target["plcType"] = item["address"], item["plcType"]
        if item["note"]:
            target["note"] = item["note"]
        updated += 1
    return added, updated


# ---------------------------------------------------------------- ranges from the original columns


RANGE = re.compile(r"(-?\d+(?:\.\d+)?)\s*(?:-|~|～|至|到|\.\.)\s*(-?\d+(?:\.\d+)?)")


def range_and_unit(raw: dict[str, Any] | None) -> tuple[str, str]:
    """The engineering range and unit from columns titled like 量程 / Range and 单位 / Unit."""
    span = unit = ""
    for header, value in (raw or {}).items():
        text, key = str(value or "").strip(), str(header).lower()
        if not text:
            continue
        if not unit and ("单位" in key or "unit" in key):
            unit = text[:12]
        elif not span and ("量程" in key or "range" in key or "范围" in key):
            match = RANGE.search(text)
            span = f"{match.group(1)}–{match.group(2)}" if match else text[:16]
            if not unit and match:
                unit = text[match.end():].strip()[:12]
    return span, unit


# ---------------------------------------------------------------- layout


class Layout:
    def __init__(self, width: int, height: int):
        self.width, self.height = width, height
        s = max(0.75, min(2.5, min(width / 800, height / 480)))
        self.s = s
        self.header = round(44 * s)
        self.margin = round(10 * s)
        self.gap = round(12 * s)
        self.row = round(30 * s)
        self.font = max(10, round(13 * s))
        usable_w = width - 2 * self.margin
        self.columns = max(1, (usable_w + self.gap) // (round(370 * s) + self.gap))
        self.cell = (usable_w - (self.columns - 1) * self.gap) // self.columns
        self.rows = max(1, (height - self.header - 2 * self.margin) // self.row)
        self.capacity = self.columns * self.rows

    def slot(self, index: int) -> tuple[int, int]:
        """Fill down the first column, then the next: IO lists read top to bottom."""
        column, row = divmod(index, self.rows)
        return self.margin + column * (self.cell + self.gap), self.header + self.margin + row * self.row


class PageBuilder:
    def __init__(self, layout: Layout, colors: dict[str, str], page_id: str, name: str):
        self.layout, self.colors = layout, colors
        self.page = {"id": page_id, "name": name, "background": colors["base"], "controls": []}

    def add(self, kind: str, name: str, box: tuple[int, int, int, int], **fields: Any) -> None:
        x, y, w, h = box
        L = self.layout
        x, y = max(0, min(L.width - 2, x)), max(0, min(L.height - 2, y))
        w, h = max(2, min(L.width - x, w)), max(2, min(L.height - y, h))
        index = len(self.page["controls"])
        control = {"id": f"{self.page['id']}-{index}", "kind": kind, "name": name[:48] or "元件", "x": x, "y": y, "w": w, "h": h,
                   "text": "", "fill": self.colors["base"], "border": self.colors["base"], "textColor": self.colors["ink"],
                   "fontSize": self.layout.font, "align": "left"}
        control.update(fields)
        self.page["controls"].append(control)

    def label(self, text: str, box: tuple[int, int, int, int], color: str | None = None, size: int | None = None,
              fill: str | None = None, align: str = "left") -> None:
        fill = fill or self.colors["base"]
        self.add("label", text, box, text=text[:500], fill=fill, border=fill, textColor=color or self.colors["ink"],
                 fontSize=size or self.layout.font, align=align)

    def header(self, title: str, subtitle: str, buttons: list[tuple[str, str]]) -> None:
        L, c = self.layout, self.colors
        self.add("rectangle", "标题栏", (0, 0, L.width, L.header), fill=c["header"], border=c["header"])
        button_w, button_h = round(68 * L.s), L.header - round(12 * L.s)
        right = L.width - L.margin - len(buttons) * (button_w + round(6 * L.s))
        self.label(title, (L.margin, round(4 * L.s), max(40, right - L.margin), round(22 * L.s)), c["headerInk"],
                   max(10, round(16 * L.s)), c["header"])
        self.label(subtitle, (L.margin, round(25 * L.s), max(40, right - L.margin), round(16 * L.s)), c["headerMuted"],
                   max(10, round(11 * L.s)), c["header"])
        for i, (text, target) in enumerate(buttons):
            x = right + round(6 * L.s) + i * (button_w + round(6 * L.s))
            self.add("button", text, (x, round(6 * L.s), button_w, button_h), text=text, fill=c["button"], border=c["edge"],
                     textColor=c["buttonInk"], fontSize=max(10, round(13 * L.s)), align="center",
                     action={"kind": "navigate", "variable": "", "value": 1, "pageId": target})

    def point(self, index: int, item: dict[str, Any]) -> None:
        L, c = self.layout, self.colors
        x, y = L.slot(index)
        h = L.row - round(4 * L.s)
        address_w = round(66 * L.s)
        small = max(10, L.font - 1)
        self.label(item["address_text"], (x, y, address_w, h), c["muted"], small)
        rest = L.cell - address_w - round(4 * L.s)
        left = x + address_w + round(4 * L.s)
        if item["variable"]["type"] == "switch":
            lamp_w = min(rest * 3 // 5, round(230 * L.s))
            self.add("status", item["variable"]["name"], (left, y, lamp_w, h), binding=item["variable"]["name"],
                     fill=c["paper"], border=c["edge"], textColor=c["ink"], fontSize=small)
            self.label(item["description"], (left + lamp_w + round(6 * L.s), y, rest - lamp_w - round(6 * L.s), h), c["ink"], small)
        else:
            value_w = min(rest // 3, round(86 * L.s))
            text = item["description"] + (f"  {item['range']}{(' ' + item['unit']) if item['unit'] else ''}" if item["range"] else
                                          f"  {item['unit']}" if item["unit"] else "")
            self.label(text, (left, y, rest - value_w - round(6 * L.s), h), c["ink"], small)
            self.add("numeric-display", item["variable"]["name"], (x + L.cell - value_w, y, value_w, h),
                     binding=item["variable"]["name"], fill=c["paper"], border=c["edge"], textColor=c["value"],
                     fontSize=small, align="right", decimals=0 if item["variable"]["plcType"].lower() != "real" else 2,
                     minimum=item["minimum"], maximum=item["maximum"], unit="")


def page_name(key: str, part: int, parts: int, taken: set[str]) -> str:
    base = re.sub(r"[^A-Za-z0-9_一-鿿]+", "_", key).strip("_") or "IO"
    name = ("IO_" + base)[: 28]
    if parts > 1:
        name += f"_{part}"
    candidate, n = name, 2
    while candidate.casefold() in taken or not NAME.fullmatch(candidate):
        candidate = f"IO_{n}" if not NAME.fullmatch(name) else f"{name[:28]}_{n}"
        n += 1
    taken.add(candidate.casefold())
    return candidate


# ---------------------------------------------------------------- building


def collect(pid: str, workfiles: list[str], signals: set[str]) -> tuple[list[dict[str, Any]], list[dict[str, str]], bool, bool]:
    items, skipped = [], []
    has_module = has_cabinet = False
    seen: dict[str, str] = {}
    for name in workfiles:
        wf = plc_insight.load(pid, name)
        roles = plc_insight.role_keys(wf)
        has_module = has_module or bool(roles.get("module"))
        has_cabinet = has_cabinet or bool(roles.get("cabinet"))
        for p in wf.get("points") or []:
            if p.get("signal") not in signals:
                continue
            variable, reason = as_variable(p)
            label = (p.get("name") or p.get("id") or "未命名点") + (f"（{p.get('description')}）" if p.get("description") else "")
            if variable and variable["name"].lower() in seen:
                first = seen[variable["name"].lower()]
                variable, reason = None, "名称重复" if first == name else f"名称与点表 {first[:-len(plc.SUFFIX)]} 中的点重复"
            if not variable:
                if reason != "备用点":
                    skipped.append({"point": label, "workfile": name, "reason": reason})
                continue
            seen[variable["name"].lower()] = name
            raw = p.get("raw") or {}
            span, unit = range_and_unit(raw)
            full = RAW_FULL_SCALE.get(variable["plcType"].lower(), 0)
            low, high = 0.0, float(full or 100)
            if variable["plcType"].lower() == "real" and span:
                match = RANGE.search(span.replace("–", "-"))
                if match:
                    low, high = sorted((float(match.group(1)), float(match.group(2))))
            address = p.get("address") or {}
            items.append({
                "variable": variable, "signal": p.get("signal"), "description": p.get("description") or variable["name"],
                "address_text": (address.get("raw") or variable["address"] or "").strip(), "range": span, "unit": unit,
                "minimum": low, "maximum": high, "sort": plc_insight.address_key(p.get("address")),
                "module": str(raw.get(roles["module"]) or "").strip() if roles.get("module") else "",
                "cabinet": str(raw.get(roles["cabinet"]) or "").strip() if roles.get("cabinet") else "",
            })
    return items, skipped, has_module, has_cabinet


def group_key(item: dict[str, Any], by: str) -> str:
    if by == "module" and item["module"]:
        return f"{item['cabinet']} {item['module']}".strip()
    if by == "cabinet" and item["cabinet"]:
        return item["cabinet"]
    return item["signal"] or "IO"


def build(project: Project, pid: str, workfiles: list[str] | None = None, group_by: GroupBy = "auto", per_page: int = 0,
          signals: list[str] | None = None) -> dict[str, Any]:
    names = workfiles or plc_insight.workfile_names(pid)
    for name in names:
        if name not in plc_insight.workfile_names(pid):
            raise HTTPException(404, f"点表 {name} 不存在")
    wanted_signals = {s.upper() for s in (signals or SIGNALS)} & set(SIGNALS)
    if not wanted_signals:
        raise HTTPException(400, "signals 只能是 DI、DO、AI、AO")
    items, skipped, has_module, has_cabinet = collect(pid, names, wanted_signals)
    by = group_by if group_by != "auto" else "module" if has_module else "signal"
    notes = []
    if by == "module" and not has_module:
        notes.append("点表没有模块列，改为按信号类型分页。")
        by = "signal"
    if by == "cabinet" and not has_cabinet:
        notes.append("点表没有柜号列，改为按信号类型分页。")
        by = "signal"

    layout = Layout(project.screen.width, project.screen.height)
    size = layout.capacity if per_page <= 0 else min(per_page, layout.capacity)
    if per_page > layout.capacity:
        notes.append(f"画面 {project.screen.width}×{project.screen.height} 每页最多排 {layout.capacity} 个点，已按 {layout.capacity} 分页。")

    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in sorted(items, key=lambda i: (SIGNALS.index(i["signal"]) if by == "signal" else 0, i["sort"])):
        groups[group_key(item, by)].append(item)
    order = sorted(groups, key=lambda k: (SIGNALS.index(k) if k in SIGNALS else 9, k)) if by == "signal" else sorted(groups)

    data = project.model_dump()
    kept = [p for p in data["pages"] if not p["id"].startswith(PREFIX)]
    removed = len(data["pages"]) - len(kept)
    style = (project.design.style if project.design else "light")
    colors = PALETTES.get(style, PALETTES["light"])
    taken = {p["name"].casefold() for p in kept} | {INDEX_NAME.casefold()}

    plan: list[tuple[str, list[dict[str, Any]], int, int]] = []
    for key in order:
        chunk = groups[key]
        parts = math.ceil(len(chunk) / size)
        for part in range(parts):
            plan.append((key, chunk[part * size:(part + 1) * size], part + 1, parts))
    total_pages = len(kept) + 1 + len(plan)
    summary: dict[str, Any] = {
        "hmi_project": {"id": project.id, "name": project.name, "platform": project.platform_id,
                        "screen": f"{project.screen.width}×{project.screen.height}"},
        "group_by": by, "per_page": size, "capacity": layout.capacity, "points": len(items),
        "skipped": skipped[:50], "skipped_count": len(skipped), "pages_replaced": removed, "notes": notes,
    }
    if not items:
        raise HTTPException(422, "所选点表中没有可以显示的点（备用点、未命名或名称不合规的点不会生成）")
    if total_pages > MAX_PAGES:
        raise HTTPException(422, f"需要 {len(plan)} 页监控画面加 1 页总览，工程已有 {len(kept)} 页，超过 {MAX_PAGES} 页上限。"
                                 "请只选部分点表或信号，或改用更大的画面分辨率。")

    pages = []
    ids = [f"{PREFIX}{i + 1}" for i in range(len(plan))]
    for i, (key, chunk, part, parts) in enumerate(plan):
        name = page_name(key, part, parts, taken)
        builder = PageBuilder(layout, colors, ids[i], name)
        counts = defaultdict(int)
        for item in chunk:
            counts[item["signal"]] += 1
        title = f"IO 监控 · {key}" + (f"（{part}/{parts}）" if parts > 1 else "")
        subtitle = " · ".join(f"{s} {counts[s]}" for s in SIGNALS if counts[s]) + "　只读显示，输出点不在此画面操作"
        buttons = [("上一页", ids[i - 1])] if i > 0 else []
        buttons += [("下一页", ids[i + 1])] if i + 1 < len(plan) else []
        buttons.append(("总览", INDEX_ID))
        builder.header(title, subtitle, buttons)
        for n, item in enumerate(chunk):
            builder.point(n, item)
        pages.append(builder.page)

    index = PageBuilder(layout, colors, INDEX_ID, INDEX_NAME)
    first_name = next((p["name"] for p in kept), "")
    index.header("IO 监控总览", f"{len(items)} 个点 · {len(plan)} 页 · 来自 PLC 工程点表",
                 [("返回", kept[0]["id"])] if kept else [])
    columns = max(2, min(5, layout.width // round(190 * layout.s)))
    button_w = (layout.width - 2 * layout.margin - (columns - 1) * layout.gap) // columns
    button_h = round(44 * layout.s)
    for i, page in enumerate(pages):
        column, row = i % columns, i // columns
        key, chunk, part, parts = plan[i]
        text = f"{key}{f' {part}/{parts}' if parts > 1 else ''} · {len(chunk)} 点"
        index.add("button", page["name"], (layout.margin + column * (button_w + layout.gap),
                                            layout.header + layout.margin + row * (button_h + round(8 * layout.s)), button_w, button_h),
                  text=text, fill=colors["paper"], border=colors["edge"], textColor=colors["ink"], align="center",
                  action={"kind": "navigate", "variable": "", "value": 1, "pageId": page["id"]})

    # Buttons elsewhere that pointed at a monitor page that no longer exists go to the index instead.
    alive = {INDEX_ID, *ids}
    for page in kept:
        for control in page["controls"]:
            action = control.get("action") or {}
            if action.get("kind") == "navigate" and str(action.get("pageId", "")).startswith(PREFIX) and action["pageId"] not in alive:
                action["pageId"] = INDEX_ID

    data["pages"] = kept + [index.page] + pages
    added, updated = merge_variables(data, [item["variable"] for item in items])
    if len(data["variables"]) > MAX_VARIABLES:
        raise HTTPException(422, f"生成后变量共 {len(data['variables'])} 个，超过 {MAX_VARIABLES} 个上限")
    if pid not in data.get("plcProjects", []):
        data["plcProjects"] = [*data.get("plcProjects", []), pid][:20]
    try:
        result = Project.model_validate(data)
    except ValidationError as error:
        raise HTTPException(422, "生成的画面未通过校验：" + "; ".join(e["msg"] for e in error.errors()[:3])) from error
    summary.update(variables_added=added, variables_updated=updated,
                   pages=[{"id": INDEX_ID, "name": INDEX_NAME, "points": 0, "group": "总览"}] +
                         [{"id": p["id"], "name": p["name"], "group": plan[i][0], "points": len(plan[i][1]),
                           "signals": {s: sum(1 for it in plan[i][1] if it["signal"] == s) for s in SIGNALS if any(it["signal"] == s for it in plan[i][1])}}
                          for i, p in enumerate(pages)])
    if first_name:
        summary["notes"].append(f"总览页的“返回”按钮回到“{first_name}”。")
    summary["notes"].append("模拟量显示原始值（Int 按 0–27648），量程和单位写在描述后。")
    return {"summary": summary, "project": result.model_dump()}


def create_router(load_project: Callable[[str], Project]) -> APIRouter:
    router = APIRouter()

    @router.get("/api/projects/{ident}/io-monitor")
    def io_monitor(ident: str, plc_project: str, workfiles: str | None = None, group_by: GroupBy = "auto",
                   per_page: int = 0, signals: str | None = None):
        """Preview IO monitor pages for an HMI project. Read-only: submit `project` as a draft to apply it."""
        if not re.fullmatch(r"[a-f0-9]{12}", plc_project):
            raise HTTPException(400, "plc_project 应为 PLC 工程 ID")
        if not 0 <= per_page <= 200:
            raise HTTPException(400, "per_page 应在 0–200 之间，0 为按画面自动")
        plc.project_dir(plc_project)
        project = load_project(ident)
        return build(project, plc_project, [w for w in (workfiles or "").split(",") if w] or None, group_by, per_page,
                     [s for s in (signals or "").split(",") if s] or None)

    return router

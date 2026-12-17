"""Native FStudio V3 page XML, using verified local official XML prototypes."""

from __future__ import annotations
import copy
import uuid
import zipfile
import xml.etree.ElementTree as ET

NS = "http://schemas.flexem.com/fs/model/1"
XSI = "http://www.w3.org/2001/XMLSchema-instance"
ET.register_namespace("", NS)
ET.register_namespace("i", XSI)


# LOCAL device register ids, as FStudio 3 writes them: LB (bit) and LW (word).
# Their neighbours 256/257 are the SRW/SRB system registers: the demo's own clock
# binding reads "LOCAL:SRW0" with id 65792, so those must never be used for project data.
LB_REGISTER, LW_REGISTER = 254, 65791


def q(name):
    return "{" + NS + "}" + name


def load_prototypes(path):
    result = {}
    with zipfile.ZipFile(path) as archive:
        connection = ET.fromstring(archive.read("HMI/System/ConnectInfo.cfg"))
        result["LocalDeviceId"] = connection.findtext(q("DeviceId"))
        for name in archive.namelist():
            if not name.endswith(".wcfg"):
                continue
            root = ET.fromstring(archive.read(name))
            result.setdefault("Window", root)
            for node in root.findall(q("Graphicses") + "/" + q("GraphicsBase")):
                kind = node.get("{" + XSI + "}type")
                if kind not in result or len(ET.tostring(node)) < len(ET.tostring(result[kind])):
                    result[kind] = node
                if (
                    kind == "NumericCharInfo"
                    and node.findtext(q("NormalData") + "/" + q("OperationAttrib")) == "NumericInput"
                ):
                    result.setdefault("NumericInput", node)
                if (
                    kind == "SwitchInfo"
                    and node.find(
                        q("Indicator") + "/" + q("Usage") + "/" + q("RegisterControl") + "/" + q("Bit")
                    )
                    is not None
                ):
                    result.setdefault("BitStatus", node)
                if (
                    kind == "NumericCharInfo"
                    and node.find(q("NormalData") + "/" + q("OperationAttrib")) is None
                ):
                    result.setdefault("NumericDisplay", node)
                for action in node.iter(q("SwitchActionBase")):
                    at = action.get("{" + XSI + "}type")
                    if at == "WindowOperSwitchAction" and action.find(q("FuncType")) is None:
                        result.setdefault("Navigate", action)
                    if (
                        at == "WordSwitchAction"
                        and action.findtext(q("Usage") + "/" + q("FuncType")) == "Constant"
                    ):
                        result.setdefault("SetWord", action)
                    if at == "BitSwitchAction" and action.findtext(q("FuncType")) in (None, "Off"):
                        result.setdefault(
                            "SetBit" + ("Off" if action.find(q("FuncType")) is not None else "On"), action
                        )
    return result


def _set(root, path, value):
    node = root.find("/".join(q(p) for p in path.split("/")))
    if node is None:
        if "/" in path:
            raise ValueError("Official prototype lacks " + path)
        node = ET.Element(q(path))
        # Optional zero-valued fields can be absent in the donor. Restore their
        # original serialization order when adding them to a DataContract.
        following = {"ZIndex": "Comment", "X": "Y", "MainAddress": "RegisterId"}.get(path)
        sibling = root.find(q(following)) if following else None
        root.insert(list(root).index(sibling) if sibling is not None else len(root), node)
    node.text = str(value)


def read_page_xml(data):
    root = ET.fromstring(data)
    if root.tag != q("HMIWindowInfo"):
        raise ValueError("Expected FStudio HMIWindowInfo")
    uuid.UUID(root.findtext(q("UniqueId")))
    ids = set()
    for node in root.findall(q("Graphicses") + "/" + q("GraphicsBase")):
        ident = node.findtext(q("UniqueId"))
        uuid.UUID(ident)
        if ident in ids:
            raise ValueError("Duplicate graphics GUID " + ident)
        ids.add(ident)
        if not node.get("{" + XSI + "}type"):
            raise ValueError("Missing native graphics type")
    return root


def build_page_xml(page, page_guid, page_guids, prototypes, *, screen=None, variables=None):
    """Return a native .wcfg. Reject unverified dynamic semantics explicitly."""
    root = copy.deepcopy(prototypes["Window"])
    _set(root, "UniqueId", page_guid)
    _set(root, "Name", page.name)
    _set(root, "WindowBackground/BackgroundColor", "#FF" + page.background[1:])
    if screen:
        _set(root, "Width", screen.width)
        _set(root, "Height", screen.height)
    graphics = root.find(q("Graphicses"))
    graphics.clear()
    # Drop the donor's entries but keep the empty lists FStudio always writes inside.
    for field, container in (("Actions", None), ("TimerList", "Timers"), ("DataTransmissionListInfo", "DataTransmission")):
        node = root.find(q(field))
        if node is not None:
            node.clear()
            if container:
                ET.SubElement(node, q(container))
    for index, c in enumerate(page.controls):

        def fail(reason):
            raise ValueError(f"控件「{c.name}」({c.id}): {reason}")

        mapping = {
            "label": "StaticTextInfo",
            "line": "LineInfo",
            "rectangle": "RectangleInfo",
            "button": "SwitchInfo",
            "numeric-input": "NumericInput",
            "numeric-display": "NumericDisplay",
            "status": "BitStatus",
        }
        if c.kind not in mapping:
            fail("尚未验证 " + c.kind + " 的原生 XML 映射")
        if c.kind in ("label", "rectangle", "line") and (c.binding or c.action.kind != "none"):
            fail("不支持此控件的变量绑定或动作")
        g = copy.deepcopy(prototypes[mapping[c.kind]])
        _set(g, "UniqueId", uuid.uuid4())
        _set(g, "GraphicsName", c.name)
        _set(g, "ZIndex", index + 1)
        _set(g, "ComponentId", index + 1)
        for parent in list(g):
            if parent.tag in {q("LampInfo"), q("DynamicGraphInfo")}:
                g.remove(parent)
        positions = [p for p in g.findall(".//" + q("Position")) if p.find(q("Width")) is not None]
        if len(positions) != 1:
            fail("原生位置结构未验证")
        for key, value in [("X", c.x), ("Y", c.y), ("Width", c.w), ("Height", c.h), ("MinWidth", 2), ("MinHeight", 2)]:
            _set(positions[0], key, value)
        for n in g.iter():
            local = n.tag.split("}")[-1]
            if local in ("Text", "LabelContent"):
                n.text = c.text
            elif local == "FontColor":
                n.text = "#FF" + c.textColor[1:]
            elif local == "FontSize":
                n.text = str(c.fontSize)
            elif local in ("HorizontalAlignment", "Alignment", "LeftRightPosition"):
                n.text = c.align.title()
            elif local in ("LineColor", "BorderColor"):
                n.text = "#FF" + c.border[1:]
            elif local == "BackgroundFillColor":
                n.text = "#FF" + c.fill[1:]
            elif local == "PointCollect":
                n.text = f"{c.x},{c.y} {c.x + c.w},{c.y + c.h} "
            elif local == "LineType" and c.kind == "line":
                n.text = "Horizontal" if c.w >= c.h else "Vertical"
        if c.kind in ("button", "numeric-input", "numeric-display", "status"):
            _configure_dynamic(g, c, variables or [], page_guids, prototypes, fail)
        graphics.append(g)
    root.set("xmlns:a", "http://www.w3.org/2001/XMLSchema")
    data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    read_page_xml(data)
    return data


def _configure_dynamic(g, c, variables, page_guids, prototypes, fail):
    for condition in g.iter(q("ConditionControl")):
        condition.clear()
    # All addresses are allocated in project order, identical on every page.
    allocation = {v.name: (v, i) for i, v in enumerate(variables)}

    def address(node, ident):
        if ident not in allocation:
            fail("变量不存在: " + ident)
        v, index = allocation[ident]
        if v.type not in ("number", "switch"):
            fail("仅支持本地字/位变量")
        if float(v.initial) != int(float(v.initial)) or not 0 <= float(v.initial) <= 65535:
            fail("本地 UInt16 初值超出范围")
        if v.type == "switch":
            source = prototypes["SetBitOn"].find(q("Address"))
        elif "SetWord" in prototypes:
            source = prototypes["SetWord"].find(q("Address"))
        else:
            source = prototypes["NumericInput"].find(q("NormalData") + "/" + q("ReadAddress"))
        children = [copy.deepcopy(child) for child in source]
        node.clear()
        for child in children:
            # The donor may be bound to a demo recipe that the exported project does not contain.
            if child.tag in (q("RecipeDataId"), q("RecipeId")):
                continue
            if child.tag in (q("RecipeAddress"), q("RecipePath")):
                child.text = None
            node.append(child)
        _set(node, "Raw/DeviceId", prototypes["LocalDeviceId"])
        _set(node, "Raw/MainAddress", index)
        _set(node, "Raw/RegisterId", LB_REGISTER if v.type == "switch" else LW_REGISTER)

    if c.kind in ("numeric-input", "numeric-display"):
        if c.decimals or c.unit:
            fail("数值输入目前仅支持无单位整数 (decimals=0)")
        if (
            c.minimum != int(c.minimum)
            or c.maximum != int(c.maximum)
            or not 0 <= c.minimum <= c.maximum <= 65535
        ):
            fail("数值范围必须是 UInt16")
        if c.action.kind != "none":
            fail("数值输入不支持附加动作")
        if allocation.get(c.binding, (None, None))[0] is None or allocation[c.binding][0].type != "number":
            fail("数值控件需要本地字变量")
        address(g.find(q("NormalData") + "/" + q("ReadAddress")), c.binding)
        for n in g.findall(".//" + q("NumericLimit")):
            _set(n, "MinLimit/Constant", int(c.minimum))
            _set(n, "MaxLimit/Constant", int(c.maximum))
        # The donor shows four digits, which would cut off values from 10000 up.
        for n in g.iter(q("IntegerValue")):
            n.text = str(max(4, len(str(int(c.maximum)))))
        return
    # Remove sample visibility/interlocks, indicators and artwork before installing a single action.
    for parent in list(g):
        if parent.tag in {q("ControlSettingsProperty"), q("Indicator"), q("SwitchSettings")}:
            g.remove(parent)
    settings = g.find(q("DisplaySettings") + "/" + q("Settings"))
    if settings is not None:
        settings.clear()
        ET.SubElement(settings, q("ConditionControl"))
    if c.kind == "status":
        if c.action.kind != "none":
            fail("状态指示不支持动作")
        if allocation.get(c.binding, (None, None))[0] is None or allocation[c.binding][0].type != "switch":
            fail("状态指示需要本地位变量")
        indicator = copy.deepcopy(prototypes["BitStatus"].find(q("Indicator")))
        bit = indicator.find(q("Usage") + "/" + q("RegisterControl") + "/" + q("Bit"))
        address(bit.find(q("Address")), c.binding)
        same = bit.find(q("IsSameAsSwitchAddress"))
        if same is not None:
            same.text = "false"
        tag = g.find(q("Tag"))
        g.insert(list(g).index(tag) if tag is not None else len(g), indicator)
        statuses = g.findall(q("Tag") + "/" + q("Statuses") + "/" + q("TagStatus"))
        if len(statuses) != 2:
            fail("原生状态标签不是双态")
        for index, state in enumerate(statuses):
            for text in state.iter(q("Text")):
                text.text = "● 运行中" if index else "● 已停止"
            for color in state.iter(q("FontColor")):
                color.text = "#FF16855B" if index else "#FF75839A"
        return
    if c.binding:
        fail("按钮绑定尚未验证；请使用赋值动作")
    switch = ET.SubElement(g, q("SwitchSettings"))
    actions = ET.SubElement(switch, q("ActionList"))
    if c.action.kind == "navigate":
        if c.action.pageId not in page_guids:
            fail("跳转目标页面不存在")
        action = copy.deepcopy(prototypes["Navigate"])
        _set(action, "Window", page_guids[c.action.pageId])
        actions.append(action)
    elif c.action.kind == "set":
        if c.action.value != int(c.action.value) or not 0 <= c.action.value <= 65535:
            fail("赋值必须是 UInt16 整数")
        v = allocation.get(c.action.variable, (None, None))[0]
        if v is None:
            fail("变量不存在: " + c.action.variable)
        if v.type == "switch":
            if c.action.value not in (0, 1):
                fail("位变量赋值只能为 0 或 1")
            action = copy.deepcopy(prototypes["SetBitOn" if c.action.value else "SetBitOff"])
        else:
            action = copy.deepcopy(prototypes["SetWord"])
            _set(action, "Usage/ConstSet/ConstSet/Constant", int(c.action.value))
        address(action.find(q("Address")), c.action.variable)
        actions.append(action)
    ET.SubElement(switch, q("UseSwitch")).text = "true" if len(actions) else "false"

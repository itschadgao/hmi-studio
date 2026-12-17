"""Offline native FStudio project assembly from a locally installed verified template."""

from pathlib import Path
import hashlib, os, sqlite3, tempfile, uuid, zipfile
from contextlib import closing
from .models import Project
import xml.etree.ElementTree as ET
from .flexem_graphics import load_prototypes, build_page_xml, read_page_xml, q

TEMPLATE_SHA256 = "f287c339c94cd40a6723c2613d0ae3afe43a62324748eefdd3bb3eac43550ed2"
NS = "http://schemas.flexem.com/fs/model/1"
ET.register_namespace("", NS)
ET.register_namespace("i", "http://www.w3.org/2001/XMLSchema-instance")


# fs2.s3db tables that hold FStudio's own settings and built-in rows rather than demo content.
# Emptying them leaves a database FStudio never writes itself, so they are carried over as-is.
SYSTEM_TABLES = {
    "sqlite_sequence", "SystemSetting", "FSTablesInfo", "BrandTypeInfo", "OemNameInfo",
    "BuildModeTypeInfo", "PaymentManage", "IotMqttLibraryInternalVariable",
}


def _template(component_root):
    return Path(component_root) / "flexem" / "template.zip"


def status(component_root):
    p = _template(component_root)
    valid = p.is_file() and hashlib.sha256(p.read_bytes()).hexdigest() == TEMPLATE_SHA256
    return {"installed": valid, "ready": valid, "template_sha256": TEMPLATE_SHA256, "vendor_validated": False}


def install_template(source, component_root):
    source = Path(source)
    if not source.is_file() or source.stat().st_size > 48 * 1024**2:
        raise ValueError("请选择繁易官方 DEMO_1024600_V3.0.zip")
    data = source.read_bytes()
    if hashlib.sha256(data).hexdigest() != TEMPLATE_SHA256:
        raise ValueError("FStudio template SHA256 mismatch")
    p = _template(component_root)
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=p.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(name, p)
    finally:
        Path(name).unlink(missing_ok=True)
    return status(component_root)


def copy_graph_dependencies(source, base, graphs):
    """Include only native vector resources actually used by the generated windows."""
    index_path = "HMI/Lib/Graphics/Thumbnails/ThumbnailConfigs.xml"
    index = ET.fromstring(source.read(index_path))
    lookup = {name.casefold(): name for name in source.namelist()}
    output = ET.Element(index.tag, index.attrib)
    for row in index:
        if row.findtext("{*}Key") not in graphs:
            continue
        stem = row.findtext("{*}Value")
        if not stem or Path(stem).name != stem:
            raise ValueError("官方矢量图形名称无效")
        vector = f"HMI/Lib/Graphics/{stem}.fsvg"
        actual = lookup.get(vector.casefold())
        if not actual:
            raise ValueError(f"缺少原生图形 {stem}")
        target = base / actual
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.read(actual))
        preview = lookup.get(f"HMI/Lib/Graphics/Thumbnails/{stem}.png".casefold())
        if preview:
            (base / preview).parent.mkdir(parents=True, exist_ok=True)
            (base / preview).write_bytes(source.read(preview))
        output.append(row)
    if graphs - {row.findtext("{*}Key") for row in output}:
        raise ValueError("所用的矢量图形没有完整的原厂依赖")
    (base / index_path).parent.mkdir(parents=True, exist_ok=True)
    (base / index_path).write_bytes(ET.tostring(output, encoding="utf-8", xml_declaration=True))


def graphic_ids(root):
    return {
        el.findtext(q("Id"))
        for parent in ("GraphProperty", "GraphicsesProperty")
        for el in root.iter(q(parent))
        if el.findtext(q("UseGraph")) == "true"
        and el.findtext(q("Id")) not in (None, "", "00000000-0000-0000-0000-000000000000")
    }


def export_project(project, directory, component_root):
    if not status(component_root)["ready"]:
        raise ValueError("Install the verified local FStudio template first")
    project = Project.model_validate(project)
    if project.platform_id != "flexem" or (project.screen.width, project.screen.height) != (1024, 600):
        raise ValueError("本模板仅支持繁易 1024 × 600 工程")
    for variable in project.variables:
        if variable.type == "string" or float(variable.initial) != 0:
            raise ValueError(f"变量「{variable.name}」：当前支持初值为零的本地位和整数")
    pages = project.pages
    if not pages:
        raise ValueError("At least one page is required")
    ids = {p.id: str(uuid.uuid4()) for p in pages}
    if len(ids) != len(pages):
        raise ValueError("Duplicate page identifiers")
    target = Path(directory)
    target.mkdir(parents=True, exist_ok=True)
    prototypes = load_prototypes(_template(component_root))
    with (
        zipfile.ZipFile(_template(component_root), metadata_encoding="gbk") as z,
        tempfile.TemporaryDirectory() as tmp,
    ):
        base = Path(tmp)
        # Retain only configuration sources; never ship demo frames, macros, libraries or compiled code.
        for n in z.namelist():
            if n.startswith("HMI/System/") and n.endswith(".cfg"):
                root = ET.fromstring(z.read(n))
                # Neutralize event/network/recipe configurations rather than carrying demo actions.
                if Path(n).name not in (
                    "GlobalConfigInfo.cfg",
                    "LanguageConfigInfo.cfg",
                    "FontTemplateConfigInfo.cfg",
                    "ConnectInfo.cfg",
                ):
                    root.clear()
                for parent in root.iter():
                    for child in list(parent):
                        if child.tag.split("}")[-1] in ("FlexLINKInfo", "Ports"):
                            parent.remove(child)
                for e in list(root.iter()):
                    key = e.tag.split("}")[-1]
                    if key in ("InitWindow", "HomeWindowId"):
                        e.text = ids[pages[0].id]
                    elif key in ("IP", "IP2", "GateWay", "GateWay2"):
                        e.text = "0.0.0.0"
                    elif key in ("InitMacro", "ScreensaverWindow"):
                        e.text = "00000000-0000-0000-0000-000000000000"
                    elif key in ("IsUseRightDownWindow", "ShowNetworkIcon"):
                        e.text = "false"
                p = base / n
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(ET.tostring(root, encoding="utf-8"))
        db = base / "HMI/System/fs2.s3db"
        db.write_bytes(z.read("HMI/System/fs2.s3db"))
        graphics, keyboards = set(), set()
        with closing(sqlite3.connect(db)) as c, c:
            keyrows = {
                row[0]: row
                for row in c.execute(
                    "SELECT WindowId,Name,FullName,WindowType,OrderId FROM WindowsInfo WHERE lower(WindowType)='keyboard'"
                )
            }
            for (table,) in c.execute("select name from sqlite_master where type='table'").fetchall():
                if table not in SYSTEM_TABLES:
                    c.execute('DELETE FROM "' + table.replace('"', '""') + '"')
            # FStudio numbers application windows from 1.
            for index, page in enumerate(pages, 1):
                guid = ids[page.id]
                name = "B_" + str(index)
                c.execute(
                    "INSERT INTO WindowsInfo(WindowId,Name,FullName,WindowType,OrderId) VALUES(?,?,?,?,?)",
                    (guid, name, f"{name}:{page.name}({index})", "Basic", index),
                )
                p = base / f"HMI/Frame/Basic/{guid}.wcfg"
                p.parent.mkdir(parents=True, exist_ok=True)
                xml = read_page_xml(
                    build_page_xml(
                        page, guid, ids, prototypes, screen=project.screen, variables=project.variables
                    )
                )
                xml.find(q("Id")).text = str(index)
                graphics.update(graphic_ids(xml))
                keyboards.update(
                    el.text
                    for key in ("CharKeyBoardId", "NumberKeyBoardId")
                    for el in xml.iter(q(key))
                    if el.text
                )
                xml.set("xmlns:a", "http://www.w3.org/2001/XMLSchema")
                p.write_bytes(ET.tostring(xml, encoding="utf-8", xml_declaration=True))
            for keyboard in keyboards:
                if keyboard not in keyrows:
                    raise ValueError("缺少原生输入键盘")
                name = f"HMI/Frame/Keyboard/{keyboard}.wcfg"
                xml = ET.fromstring(z.read(name))
                for actions in xml.iter(q("ActionList")):
                    for action in list(actions):
                        if (
                            action.findtext(q("Function")) == "Window"
                            and action.findtext(q("FuncType")) == "Close"
                        ):
                            action.find(q("Window")).text = keyboard
                        elif action.findtext(q("Function")) != "Keyboard":
                            actions.remove(action)
                graphics.update(graphic_ids(xml))
                (base / name).parent.mkdir(parents=True, exist_ok=True)
                xml.set("xmlns:a", "http://www.w3.org/2001/XMLSchema")
                (base / name).write_bytes(ET.tostring(xml, encoding="utf-8", xml_declaration=True))
                c.execute(
                    "INSERT INTO WindowsInfo(WindowId,Name,FullName,WindowType,OrderId) VALUES(?,?,?,?,?)",
                    keyrows[keyboard],
                )
        copy_graph_dependencies(z, base, graphics)
        descriptor = next(n for n in z.namelist() if n.endswith(".fsprj"))
        (base / "project.fsprj").write_bytes(z.read(descriptor))
        result = target / "project.zip"
        with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as out:
            for p in base.rglob("*"):
                if p.is_file():
                    out.write(p, p.relative_to(base).as_posix())
    with zipfile.ZipFile(result) as out:
        if out.testzip() or "project.fsprj" not in out.namelist():
            raise ValueError("FStudio 工程容器回读失败")
        with closing(sqlite3.connect(":memory:")) as database:
            database.deserialize(out.read("HMI/System/fs2.s3db"))
            windows = database.execute(
                "SELECT WindowId,OrderId FROM WindowsInfo WHERE WindowType='Basic' ORDER BY OrderId"
            ).fetchall()
        if windows != [(ids[page.id], i) for i, page in enumerate(pages, 1)]:
            raise ValueError("FStudio 原生画面索引不匹配")
        for (guid, index), page in zip(windows, pages):
            xml = read_page_xml(out.read(f"HMI/Frame/Basic/{guid}.wcfg"))
            objects = xml.find(q("Graphicses"))
            if (
                xml.findtext(q("Name")) != page.name
                or xml.findtext(q("UniqueId")) != guid
                or int(xml.findtext(q("Id"))) != index
                or objects is None
                or len(objects) != len(page.controls)
            ):
                raise ValueError(f"画面「{page.name}」原生回读失败")
    return result

from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory, gettempdir
from unittest import TestCase, skipUnless
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from backend.flexem_export import export_project, install_template
from backend.flexem_graphics import LB_REGISTER, LW_REGISTER
from backend.models import Project

import os
# The official FStudio 3.0 demo: a copy in %TEMP%, or the template the app already installed.
DEMO = next((p for p in (Path(gettempdir()) / "hmi-flexem-official-demo-1024600-v3.zip",
                         Path(os.environ.get("LOCALAPPDATA", "")) / "HMIStudio" / "flexem" / "template.zip")
             if p.is_file()), Path(gettempdir()) / "hmi-flexem-official-demo-1024600-v3.zip")


def sample():
    def item(kind, ident, x, y, **values):
        return dict(id=ident, kind=kind, name=ident, x=x, y=y, w=180, h=40, **values)

    return Project.model_validate(
        dict(
            name="画面工坊验证",
            targetPlatform="flexem",
            screen=dict(width=1024, height=600),
            variables=[
                dict(id="b", name="LampPower", type="switch"),
                dict(id="w", name="Level", type="number"),
            ],
            pages=[
                dict(
                    id="one",
                    name="工艺总览",
                    controls=[
                        item("label", "Title", 32, 32, text="工艺总览"),
                        item("rectangle", "Tank", 32, 100),
                        item("line", "Pipe", 260, 100),
                        item(
                            "button",
                            "Details",
                            32,
                            178,
                            text="详情",
                            action=dict(kind="navigate", pageId="two"),
                        ),
                        item("numeric-display", "LevelValue", 32, 242, binding="Level", decimals=0),
                        item("status", "Lamp", 252, 242, binding="LampPower"),
                    ],
                ),
                dict(
                    id="two",
                    name="设备设置",
                    controls=[
                        item("numeric-input", "SetLevel", 32, 32, binding="Level", decimals=0),
                        item(
                            "button",
                            "Start",
                            32,
                            96,
                            text="置位",
                            action=dict(kind="set", variable="LampPower", value=1),
                        ),
                    ],
                ),
            ],
        )
    )


class FlexemPackageTests(TestCase):
    @skipUnless(DEMO.exists(), "繁易官方 3.0 示例未装入验证环境")
    def test_editor_source_package_references(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            install_template(DEMO, directory)
            with ZipFile(export_project(sample(), directory / "output", directory)) as archive:
                self.assertEqual(
                    ET.fromstring(archive.read("project.fsprj")).findtext("{*}SoftwareVersion"), "3.0.14055.0"
                )
                pages = [
                    ET.fromstring(archive.read(n))
                    for n in archive.namelist()
                    if n.startswith("HMI/Frame/Basic/")
                ]
                self.assertEqual(len(pages), 2)
                self.assertEqual({p.findtext("{*}Name") for p in pages}, {"工艺总览", "设备设置"})
                for page in pages:
                    for element in page.findall(".//{*}NumberKeyBoardId"):
                        self.assertIn(f"HMI/Frame/Keyboard/{element.text}.wcfg", archive.namelist())
                self.assertFalse(
                    any(n.startswith(("Bin/", "temp/", "HMI/Macro/")) for n in archive.namelist())
                )
                # FStudio's own settings rows survive; demo content does not.
                with closing(sqlite3.connect(":memory:")) as db:
                    db.deserialize(archive.read("HMI/System/fs2.s3db"))
                    count = lambda table: db.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
                    self.assertGreater(count("SystemSetting"), 0)
                    self.assertGreater(count("FSTablesInfo"), 0)
                    self.assertEqual(count("DataSampleInfo"), 0)

    @skipUnless(DEMO.exists(), "繁易官方 3.0 示例未装入验证环境")
    def test_generated_xml_keeps_official_element_order(self):
        """FStudio's DataContract reader silently drops elements that arrive out of order."""
        def walk(element, path, visit):
            here = path + (element.get("{http://www.w3.org/2001/XMLSchema-instance}type") or element.tag.split("}")[-1],)
            visit(here[-2:], [child.tag.split("}")[-1] for child in element])
            for child in element:
                walk(child, here, visit)

        official = set()
        def learn(key, names):
            official.update((key, a, b) for i, a in enumerate(names) for b in names[i + 1:] if a != b)
        page_ids, registers = [], set()
        with ZipFile(DEMO) as archive:
            for name in archive.namelist():
                if name.endswith(".wcfg"):
                    root = ET.fromstring(archive.read(name))
                    walk(root, (), learn)
                    registers.update(e.text for e in root.iter("{http://schemas.flexem.com/fs/model/1}RegisterId"))
                    if "/Basic/" in name:
                        page_ids.append(int(root.findtext("{*}Id") or 0))
        wrong = set()
        def check(key, names):
            wrong.update((key, a, b) for i, a in enumerate(names) for b in names[i + 1:]
                         if (key, b, a) in official and (key, a, b) not in official)
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            install_template(DEMO, directory)
            with ZipFile(export_project(sample(), directory / "output", directory)) as archive:
                for name in archive.namelist():
                    if name.startswith("HMI/Frame/Basic/"):
                        root = ET.fromstring(archive.read(name))
                        walk(root, (), check)
                        self.assertGreater(int(root.findtext("{*}Id")), 0)
                        for tag in ("RecipeId", "RecipeDataId"):
                            self.assertEqual(root.findall(".//{*}" + tag), [])
                        for tag in ("RecipeAddress", "RecipePath"):
                            self.assertTrue(all(not e.text for e in root.iter("{http://schemas.flexem.com/fs/model/1}" + tag)))
        self.assertEqual(wrong, set())
        self.assertGreater(min(page_ids), 0)
        # The ids we write for LB and LW are ones the vendor's own project uses.
        self.assertLessEqual({str(LB_REGISTER), str(LW_REGISTER)}, registers)

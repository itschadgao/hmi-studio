import sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.flexem_graphics import read_page_xml, NS


class FlexemGraphicsTests(unittest.TestCase):
    def test_rejects_non_native(self):
        with self.assertRaises(ValueError):
            read_page_xml(b"<page/>")

    def test_rejects_duplicate_guid(self):
        ident = "00000000-0000-0000-0000-000000000001"
        node = f'<GraphicsBase xmlns:i="http://www.w3.org/2001/XMLSchema-instance" i:type="LineInfo"><UniqueId>{ident}</UniqueId></GraphicsBase>'
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            read_page_xml(
                f'<HMIWindowInfo xmlns="{NS}"><UniqueId>{ident}</UniqueId><Graphicses>{node}{node}</Graphicses></HMIWindowInfo>'
            )


class OfficialPrototypeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import os
        from backend.flexem_graphics import load_prototypes

        candidates = (Path(os.environ.get("TEMP", "")) / "hmi-flexem-official-demo-1024600-v3.zip",
                      Path(os.environ.get("LOCALAPPDATA", "")) / "HMIStudio" / "flexem" / "template.zip")
        path = next((p for p in candidates if p.is_file()), candidates[0])
        if not path.exists():
            raise unittest.SkipTest("Pinned official sample not installed")
        cls.prototypes = load_prototypes(path)

    def test_native_actions_and_addresses(self):
        import uuid
        from backend.models import Page, Control, Variable, Action
        from backend.flexem_graphics import build_page_xml, q

        variables = [Variable(id="v", name="Value"), Variable(id="b", name="Bit", type="switch")]
        target = str(uuid.uuid4())
        controls = [
            Control(id="s", kind="status", binding="Bit", x=120, y=0, w=100, h=40),
            Control(id="n", kind="numeric-display", binding="Value", decimals=0, x=0, y=0, w=100, h=40),
            Control(
                id="jump",
                kind="button",
                action=Action(kind="navigate", pageId="next"),
                x=0,
                y=40,
                w=100,
                h=40,
            ),
            Control(
                id="set",
                kind="button",
                action=Action(kind="set", variable="Bit", value=0),
                x=0,
                y=80,
                w=100,
                h=40,
            ),
        ]
        root = read_page_xml(
            build_page_xml(
                Page(id="p", name="Page", controls=controls),
                str(uuid.uuid4()),
                {"next": target},
                self.prototypes,
                variables=variables,
            )
        )
        self.assertEqual(root.findtext(".//" + q("Window")), target)
        self.assertEqual([x.text for x in root.findall(".//" + q("MainAddress"))], ["1", "0", "1"])
        self.assertEqual([x.text for x in root.findall(".//" + q("RegisterId"))], ["257", "65792", "257"])


if __name__ == "__main__":
    unittest.main()

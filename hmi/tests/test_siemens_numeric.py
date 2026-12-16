import unittest
from backend.models import Control, Page
from backend.siemens import changes_for


class NumericChangesTest(unittest.TestCase):
    def test_native_payload_and_geometry(self):
        c = Control(
            id="numeric1", name="Value", kind="numeric-input", x=20, y=20, w=100, h=50, binding="Temperature"
        )
        page = Page(id="page1", name="Page", controls=[c])
        change = changes_for(None, page, {}, {})[0]
        self.assertEqual(change["type"], "HmiIOField")
        self.assertEqual(change["binding"], {"tag": "Temperature", "readOnly": False})
        self.assertEqual(change["ioFieldType"], "InputOutput")
        moved = page.model_copy(deep=True)
        moved.controls[0].x = 30
        result = changes_for(
            page, moved, {"numeric1": "Native"}, {"items": [{"name": "Native", "attributes": {"Left": 20}}]}
        )
        self.assertEqual(result[0]["attributes"], {"Left": 30})
        moved.controls[0].binding = "Other"
        with self.assertRaises(ValueError):
            changes_for(page, moved, {}, {})

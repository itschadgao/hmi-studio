"""Keep kernel test output out of hmi/plc_defaults: point the default work dir at a temp folder."""
import os
import tempfile

import pytest


@pytest.fixture(autouse=True, scope="session")
def _isolated_work_dir():
    previous = os.environ.get("PLC_STUDIO_WORK")
    with tempfile.TemporaryDirectory(prefix="plc-work-") as work:
        os.environ.setdefault("PLC_STUDIO_WORK", work)
        yield
    if previous is None:
        os.environ.pop("PLC_STUDIO_WORK", None)

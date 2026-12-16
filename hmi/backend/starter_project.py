"""Bring the packaged sample project into a data directory, once.

Every path derives from the data directory of the current user, so nothing depends on the drive or folder
the application was built in or installed to.
"""
import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path

from .runtime import RESOURCE_ROOT
from .storage import atomic_json

EXAMPLE = RESOURCE_ROOT.parent / "examples" / "完整示例项目"
MARKER = "starter-project.json"


def _example():
    script = EXAMPLE / "prepare-example.py"
    if not script.is_file() or not (EXAMPLE / "templates" / "workspace").is_dir():
        raise FileNotFoundError("当前安装不含示例项目，请重新安装 HMI Studio")
    spec = importlib.util.spec_from_file_location("hmi_studio_example", script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def identity():
    """Workspace ID of the packaged sample, or None when this build carries no sample."""
    try:
        source = EXAMPLE / "templates" / "workspace" / ".hmi-studio" / "workspace.json"
        return json.loads(source.read_text(encoding="utf-8"))["id"]
    except (OSError, ValueError, KeyError):
        return None


def _add_workspace(example, catalog, sample_id):
    home = catalog.data / "workspaces"
    home.mkdir(parents=True, exist_ok=True)
    for name in (example.NAME, *(f"{example.NAME} 示例{n}" for n in ("", " 2", " 3", " 4"))):
        target = home / name
        if not os.path.lexists(target):
            # Publish the whole folder at once, so an interrupted copy never looks like a project.
            with tempfile.TemporaryDirectory(prefix=".starter-", dir=home) as staging:
                copy = Path(staging) / "w"
                example.copy_workspace(copy, target, catalog.data / "plc" / "rules")
                copy.rename(target)
            return catalog.register(str(target), False, sample_id)
        known = catalog.inspect(str(target))
        if known and known["id"] == sample_id:  # Removed from the list earlier. Keep what the user changed.
            return catalog.register(str(target), False, sample_id)
    raise ValueError("数据目录中已有多个同名文件夹，无法添加示例项目")


def _add_support(example, data, sample_id):
    project = example.read_json(EXAMPLE / "templates" / "support" / "HMIStudio.support.json")
    private = data / "support" / project["id"]
    record = private / "project.json"
    if record.is_file():
        value = example.read_json(record)
        if not value.get("registered"):
            atomic_json(record, {**value, "registered": True})
        return
    folder = data / "support-projects" / example.SUPPORT
    if os.path.lexists(private) or os.path.lexists(folder):
        return  # Another project owns this name.
    with tempfile.TemporaryDirectory(prefix=".starter-", dir=data) as staging:
        staging = Path(staging)
        example.copy_support(staging, data, sample_id)
        for target in (private, folder):
            target.parent.mkdir(parents=True, exist_ok=True)
            (staging / target.relative_to(data)).rename(target)
        link = data / "support-links" / f"{sample_id}.json"
        if not link.exists():
            link.parent.mkdir(parents=True, exist_ok=True)
            (staging / link.relative_to(data)).rename(link)


def ensure(catalog):
    """Register the sample, copying it first when this data directory has none. Existing files stay as they are."""
    example, sample_id = _example(), identity()
    with catalog.lock:
        row = next((row for row in catalog.list() if row["id"] == sample_id and row["available"]), None)
        row = row or _add_workspace(example, catalog, sample_id)
        _add_support(example, catalog.data, sample_id)
        atomic_json(catalog.data / MARKER, {"version": 1, "workspaceId": sample_id})
        return row


def seed_once(catalog):
    """First launch only. A sample the user removed later must not come back on its own."""
    preview = os.environ.get("HMI_STUDIO_PM_PREVIEW") == "1"
    if os.environ.get("HMI_STUDIO_STARTER", "0" if preview else "1") != "1":
        return
    if identity() is None or (catalog.data / MARKER).exists():
        return
    try:
        ensure(catalog)
    except Exception as error:  # The workbench must open even when the sample cannot be copied.
        print(f"未能添加示例项目：{error}", file=sys.stderr, flush=True)

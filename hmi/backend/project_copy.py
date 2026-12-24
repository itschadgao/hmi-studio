"""Copy a registered project as an independent sibling, without editing its source."""
from __future__ import annotations

import os
import re
import shutil
import tempfile
from datetime import date
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException
from pydantic import Field

from . import debug_packages as packages, plc, pm_link, project_index
from .storage import atomic_json
from .workspaces import DIRECTORY

# The source is the selected registration, never an arbitrary path from a client.
SKIP = {".git", ".svn", ".hg", ".trash", "__pycache__", ".venv", "node_modules",
        "secrets", ".env", "tauri-userdata"}
ROOT_SKIP = {"backup", "_backup", "_scratch", "tmp", "releases", "_release"}


class CopyRequest(packages.Strict):
    name: str = Field(min_length=1, max_length=64)
    source: str = Field(min_length=1, max_length=4096)
    projectId: pm_link.ProjectId | None = None
    review: packages.Hash | None = None


def _inventory(root, hmi, skip):
    entries, omitted = {}, []

    def scan(directory):
        for path in sorted(directory.iterdir()):
            key = path.relative_to(root).as_posix()
            name = path.name.lower()
            if (name in SKIP or name.startswith(".env.") or name.endswith(".tmp")
                    or (directory == root and (name in ROOT_SKIP or name.endswith(project_index.SUFFIX)))
                    or (directory == hmi and name in {packages.DIRECTORY, pm_link.SUMMARY.lower()})
                    or (directory == hmi / DIRECTORY and name == "jobs")):
                omitted.append(key)
                continue
            if path in skip:
                continue
            info = path.lstat()
            if path.is_symlink() or getattr(info, "st_file_attributes", 0) & 0x400:
                raise ValueError("项目包含链接或重解析点，请核对后再复制：" + key)
            if path.is_dir():
                if name == DIRECTORY and directory != hmi:
                    raise ValueError("此目录含其他自动化项目，请分别复制")
                entries[key] = None
                scan(path)
            elif path.is_file():
                entries[key] = (info.st_size, info.st_mtime_ns, info.st_ino)
            else:
                raise ValueError("无法复制特殊文件：" + key)
    scan(root)
    return entries, omitted


def clone(catalog, wid, body):
    name = body.name.strip()
    if (not name or name.endswith(".") or re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
            or re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", name, re.I)):
        raise ValueError("请填写有效的项目文件夹名称")
    hmi = pm_link._plain(plc.store_root().parent)
    root = hmi.parent if body.projectId else hmi
    target = root.parent / name
    if (root == Path(root.anchor) or Path(body.source) != root or not catalog.available(wid, hmi)
            or root == catalog.data or root in catalog.data.parents):
        raise ValueError("项目位置已变化，请重新选择项目")
    if os.path.lexists(target):
        raise ValueError("复制位置已有同名文件或目录，请换一个名称")
    marker = hmi / DIRECTORY / "workspace.json"
    rewrite = {marker: pm_link._read(marker)}
    if body.projectId:
        if hmi.name.lower() != "hmi" or pm_link._customer(hmi)[0] != body.projectId:
            raise ValueError("项目配置已改变，请刷新后重新选择")
        meta = root / ("pm" if (root / "pm").exists() else "_pm") / "project.json"
        rewrite[meta] = pm_link._read(meta)
        if os.path.lexists(hmi / pm_link.LINK):
            _, link, _ = pm_link._resolve(catalog, wid)
            rewrite[hmi / pm_link.LINK] = link.model_dump()
    elif os.path.lexists(hmi / pm_link.LINK):
        raise ValueError("此目录已关联客户项目，请先登记项目根目录再整体复制")
    if rewrite[marker]["id"] != wid:
        raise ValueError("项目标记已变更")
    files, omitted = _inventory(root, hmi, rewrite)
    digest = packages._hash(packages._json([wid, str(target), list(rewrite.values()), files, omitted]))
    preview = dict(review=digest, path=str(target), files=sum(v is not None for v in files.values()) + len(rewrite),
                   size=sum(v[0] for v in files.values() if v), skipped=len(omitted), omitted=omitted[:24])
    if not body.review:
        return preview
    packages._verify_review(body.review, preview)
    if shutil.disk_usage(root.parent).free < preview["size"]:
        raise ValueError("复制位置空间不足")
    with tempfile.TemporaryDirectory(dir=root.parent, prefix=".copy-") as tmp:
        dest = Path(tmp) / name
        dest.mkdir()
        for key, stamp in files.items():
            if stamp is None:
                (dest / key).mkdir()
            else:
                source = pm_link._plain(root / key)
                shutil.copyfile(source, dest / key)
                if packages._digest(source) != packages._digest(dest / key):
                    raise ValueError("复制校验失败：" + key)
        if (_inventory(root, hmi, rewrite) != (files, omitted)
                or any(pm_link._read(p) != value for p, value in rewrite.items())):
            raise HTTPException(409, "复制期间项目有变化，请重新检查")
        new_id = uuid4().hex
        rewrite[marker].update(id=new_id, name=name)
        if body.projectId:
            project_id = uuid4().hex
            rewrite[meta].update(name=name, project_id=project_id, created=date.today().isoformat())
            if hmi / pm_link.LINK in rewrite:
                rewrite[hmi / pm_link.LINK].update(projectId=project_id, workspaceId=new_id, linkId=uuid4().hex)
        for path, value in rewrite.items():
            atomic_json(dest / path.relative_to(root), value)
        if os.path.lexists(target):
            raise ValueError("目标目录已存在，停止复制")
        dest.rename(target)
    try:
        preview["workspace"] = catalog.register(target / hmi.relative_to(root), False, new_id)
    except (OSError, ValueError) as exc:
        raise HTTPException(409, "副本已保存，请手动登记目录 " + str(target)) from exc
    return preview

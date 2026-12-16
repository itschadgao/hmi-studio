"""Window-only registrations for the project's private technical support store."""
import os
import re
import subprocess
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from . import pm_link
from .storage import atomic_json, valid_id
from .workspaces import DIRECTORY, LOCAL, SUPPORT_MARKER


class Create(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(max_length=64)
    parent: str = Field(default="", max_length=4096)


class Attach(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str = Field(min_length=1, max_length=4096)


class Association(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    workspaceId: str = Field(pattern="^(local|[0-9a-f]{32})$")
    supportId: str = Field(pattern="^([0-9a-f]{32})?$")


class ChangeAssociation(Association):
    previous: str = Field(pattern="^([0-9a-f]{32})?$")


class Marker(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: pm_link.Id
    name: str = Field(min_length=1, max_length=64)


class Registration(Marker):
    path: str
    registered: bool

    def marker(self):
        return Marker(id=self.id, name=self.name)

    def available(self):
        try:
            return _marker(_folder(self.path)) == self.marker()
        except (OSError, ValueError, HTTPException):
            return False

    def view(self):
        return {"id": self.id, "name": self.name, "path": self.path, "available": self.available()}


def _folder(raw):
    path = Path(raw)
    if (not path.is_absolute() or str(path).startswith("\\\\") or ".." in path.parts
            or any(":" in part for part in path.parts[1:])):
        raise ValueError("请选择可用的本机目录")
    if not pm_link._plain(path).is_dir():
        raise ValueError("项目目录不存在或无法访问")
    return path.resolve(strict=True)


def _read_identity(path):
    # Match the native reader's file limit and plain UTF-8 JSON format.
    if pm_link._plain(path).stat().st_size > 64 * 1024 or not path.is_file():
        raise ValueError("技术支持项目标记格式错误")
    return path.read_bytes()


def _marker(folder):
    return Marker.model_validate_json(_read_identity(folder / SUPPORT_MARKER))


def _destination(data, body, groups):
    name = body.name.strip()
    if (not name or name.endswith(".") or re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
            or re.fullmatch(r"(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]) *(\..*)?", name, re.I)):
        raise ValueError("请填写有效的技术支持项目名称")
    default = data / "support-projects"
    if body.parent:
        parent = _folder(body.parent)
        if parent.is_relative_to(data) and parent != default and not any(
                parent == Path(group.path) and parent.parent == data / "workspace-folders" for group in groups):
            raise ValueError("请在工作区或独立目录下创建技术支持项目")
        if os.path.lexists(parent / SUPPORT_MARKER):
            raise ValueError("请选择技术支持项目的上级目录")
    else:
        parent = pm_link._plain(default)
        parent.mkdir(exist_ok=True)
    return parent / name


def create_router(catalog, access):
    router = APIRouter(prefix="/support")
    store = catalog.data / "support"

    def lookup(identity):
        source = store / valid_id(identity) / "project.json"
        try:
            project = Registration.model_validate_json(_read_identity(source))
        except FileNotFoundError as exc:
            raise HTTPException(404, "本机没有对应的技术支持项目登记") from exc
        if project.id != identity:
            raise ValueError("技术支持项目编号与本机记录不符")
        return project

    def save(project):
        target = pm_link._plain(store / project.id / "project.json")
        atomic_json(target, project.model_dump())

    def association(workspace):
        # Keep this local. A copied engineering project gets a new workspace ID,
        # and never inherits another customer's destination or tickets.
        if workspace != LOCAL:
            row = catalog.registrations().get(valid_id(workspace))
            if not row:
                raise HTTPException(404, "自动化项目未登记")
            directory = _folder(row["path"])
            pm_link._plain(directory / DIRECTORY / "workspace.json")
            if not catalog.available(workspace, directory):
                raise ValueError("自动化项目身份变化，请重新打开项目")
        path = pm_link._plain(catalog.data / "support-links" / (workspace + ".json"))
        item = (Association.model_validate_json(_read_identity(path)) if path.exists()
                else Association(workspaceId=workspace, supportId=""))
        if item.workspaceId != workspace:
            raise ValueError("技术支持关联与当前项目不符")
        return path, item

    @router.get("/workspace/{workspace}")
    def read_association(workspace: str, request: Request):
        with access(request):
            return association(workspace)[1]

    @router.post("/workspace/{workspace}")
    def change_association(workspace: str, body: ChangeAssociation, request: Request):
        with access(request):
            path, current = association(workspace)
            if workspace != body.workspaceId or current.supportId != body.previous:
                raise ValueError("项目关联已变化，请刷新后重新确认")
            if body.supportId:
                target = lookup(body.supportId)
                if not target.registered or not target.available():
                    raise ValueError("技术支持项目已移除或目录不可用")
            item = Association(workspaceId=workspace, supportId=body.supportId)
            atomic_json(path, item.model_dump())
            return item

    @router.get("")
    def projects(request: Request):
        with access(request):
            if not pm_link._plain(store).exists():
                return []
            rows = []
            for folder in store.iterdir():
                try:
                    project = lookup(folder.name)
                except (OSError, ValueError, HTTPException):
                    # One unreadable registration must not hide unrelated projects.
                    continue
                if project.registered:
                    rows.append(project.view())
            return sorted(rows, key=lambda row: (row["name"].casefold(), row["path"]))

    @router.post("")
    def create(body: Create, request: Request):
        with access(request) as tree:
            target = _destination(catalog.data, body, tree.groups)
            project = Registration(id=uuid4().hex, name=target.name, path=str(target), registered=True)
            private = pm_link._plain(store / project.id)
            if os.path.lexists(target):
                raise ValueError("项目目录已存在，请更换名称或登记已有技术支持项目")
            private.mkdir(parents=True)
            try:
                # Publish the external marker last. Before that, native requests
                # cannot pass the two-file identity check or create a database.
                save(project)
                target.mkdir()
                try:
                    marker = pm_link._plain(target / SUPPORT_MARKER)
                    atomic_json(marker, project.marker().model_dump())
                except (OSError, ValueError, HTTPException):
                    with suppress(OSError, HTTPException):
                        pm_link._plain(target).rmdir()  # Only our empty directory.
                    raise
            except (OSError, ValueError, HTTPException):
                with suppress(OSError, ValueError, HTTPException):
                    record = pm_link._plain(private / "project.json")
                    if record.exists() and lookup(project.id) == project:
                        record.unlink()
                    private.rmdir()
                raise
            return project.view()

    @router.post("/attach")
    def attach(body: Attach, request: Request):
        with access(request):
            folder = _folder(body.path)
            try:
                marker = _marker(folder)
            except (OSError, ValueError) as exc:
                raise ValueError("所选目录缺少有效的技术支持项目标记") from exc
            project = lookup(marker.id)
            if folder != Path(project.path) or marker != project.marker():
                raise ValueError("仅可重新登记本机原目录中的技术支持项目")
            if not project.registered:
                project.registered = True
                save(project)
            return project.view()

    @router.delete("/{identity}")
    def detach(identity: str, request: Request):
        with access(request):
            project = lookup(identity)
            if project.registered:
                project.registered = False
                save(project)
            return {"ok": True}

    @router.post("/{identity}/reveal")
    def reveal(identity: str, request: Request):
        with access(request):
            project = lookup(identity)
            if not project.registered or not project.available():
                raise HTTPException(404, "技术支持项目未登记或目录不可用")
            if os.name != "nt":
                raise HTTPException(422, "仅支持在 Windows 资源管理器中显示")
            subprocess.Popen(["explorer.exe", project.path])
            return {"ok": True}

    return router

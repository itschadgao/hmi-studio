"""Local registrations for HMI workspaces stored in user-selected folders."""
import json
import os
from pathlib import Path
from threading import RLock
from uuid import uuid4

from .storage import Store, atomic_json, valid_id

LOCAL = "local"
DIRECTORY = ".hmi-studio"
SUPPORT_MARKER = "HMIStudio.support.json"


class WorkspaceCatalog:
    def __init__(self, data):
        self.data = data
        self.lock = RLock()
        self.stores = {}

    @property
    def index(self):
        return self.data / "workspaces.json"

    def registrations(self):
        return json.loads(self.index.read_text(encoding="utf-8")) if self.index.is_file() else {}

    def manifest(self, directory):
        path = directory / DIRECTORY / "workspace.json"
        if not path.is_file():
            raise FileNotFoundError("所选目录没有画面工坊工作区")
        value = json.loads(path.read_text(encoding="utf-8"))
        if value.get("version") != 1:
            raise ValueError("此版本无法打开该工作区")
        return valid_id(value["id"]), value["name"]

    def available(self, identity, directory):
        try:
            return self.manifest(directory)[0] == identity
        except (OSError, ValueError, KeyError, TypeError):
            return False

    def list(self):
        with self.lock:
            return [{"id": LOCAL, "name": "本机工作区", "path": str(self.data), "available": True}, *[
                {"id": identity, **row, "available": self.available(identity, Path(row["path"]))}
                for identity, row in self.registrations().items()
            ]]

    def inspect(self, raw_path):
        """Recognize existing HMI folders without registering them or creating a marker."""
        try:
            directory = Path(raw_path)
            if not directory.is_absolute() or not directory.is_dir():
                return None
            directory = directory.resolve(strict=True)
            if directory == self.data.resolve():
                return {"id": LOCAL, "name": "本机工作区", "path": str(directory), "available": True}
            identity, name = self.manifest(directory)
            return {"id": identity, "name": name, "path": str(directory), "available": True}
        except (OSError, KeyError, TypeError, ValueError):
            return None

    def register(self, raw_path, create, expected_id=None, *, project_name=None):
        directory = Path(raw_path)
        if not directory.is_absolute() or not directory.is_dir():
            raise ValueError("请选择可访问的工作区文件夹")
        directory = directory.resolve(strict=True)
        if directory == self.data.resolve() or directory.name.lower() == DIRECTORY:
            raise ValueError("请选择工作区的外层目录")
        with self.lock:
            if os.path.lexists(directory / SUPPORT_MARKER):
                raise ValueError("这是技术支持项目，请在「登记已有项目」中打开技术支持项目")
            rows = self.registrations()
            owned = directory / DIRECTORY
            if create is True or (create is None and not os.path.lexists(owned)):
                try:
                    owned.mkdir()
                except FileExistsError as error:
                    raise ValueError("目录已含工作区数据，请使用「打开工作区」") from error
                identity, name = uuid4().hex, project_name or directory.name or str(directory)
                atomic_json(owned / "workspace.json", {"id": identity, "name": name, "version": 1})
            else:
                identity, name = self.manifest(directory)
                if expected_id is not None and identity != expected_id:
                    raise ValueError("所选目录与待定位的工作区不匹配")
            previous = rows.get(identity)
            if previous and os.path.normcase(previous["path"]) != os.path.normcase(str(directory)):
                if self.available(identity, Path(previous["path"])):
                    raise ValueError("该工作区已在另一目录注册")
            rows[identity] = {"name": name, "path": str(directory)}
            atomic_json(self.index, rows)
            return {"id": identity, **rows[identity], "available": True}

    def create(self, raw_name, raw_parent=None):
        """Make a named workspace folder (under the app's own data unless a parent is chosen) and register it."""
        name = str(raw_name or "").strip()
        invalid = set('<>:"/\\|?*')
        if (not name or len(name) > 64 or name.endswith((" ", "."))
                or any(char in invalid or ord(char) < 32 for char in name)):
            raise ValueError('工作区名称不能为空，也不能包含 < > : " / \\ | ? * 等字符')
        if raw_parent:
            parent = Path(raw_parent)
            if not parent.is_absolute() or not parent.is_dir():
                raise ValueError("请选择可访问的位置")
        else:
            parent = self.data / "workspaces"
            parent.mkdir(parents=True, exist_ok=True)
        directory = parent.resolve(strict=True) / name
        with self.lock:
            try:
                directory.mkdir()
            except FileExistsError as error:
                raise ValueError(f"“{name}”已存在，请换一个名称") from error
            return self.register(str(directory), True)

    def get_store(self, identity):
        with self.lock:
            row = self.registrations().get(valid_id(identity))
            if row is None:
                raise FileNotFoundError("工作区未打开")
            directory = Path(row["path"])
            if not self.available(identity, directory):
                raise FileNotFoundError("工作区目录不可用，请重新定位")
            root = directory / DIRECTORY
            if root not in self.stores:
                self.stores[root] = Store(root)
                for meta in (root / "jobs").glob("*.json"):
                    item = json.loads(meta.read_text(encoding="utf-8"))
                    if item.get("status") in {"queued", "running"}:
                        item.update(status="failed", error="应用已重新启动，请重新提交导出")
                        atomic_json(meta, item)
            return self.stores[root]

    def detach(self, identity):
        if identity == LOCAL:
            raise ValueError('不能移除本机工作区')
        with self.lock:
            rows = self.registrations()
            if valid_id(identity) not in rows:
                raise FileNotFoundError('文件夹未登记')
            del rows[identity]
            atomic_json(self.index, rows)

    def reidentify(self, raw_path):
        """Give a copied workspace folder its own marker identity, keeping its projects."""
        directory = Path(raw_path)
        if not directory.is_absolute() or not directory.is_dir():
            raise ValueError('请选择可访问的工作区文件夹')
        directory = directory.resolve(strict=True)
        with self.lock:
            identity, name = self.manifest(directory)
            rows = self.registrations()
            previous = rows.get(identity)
            if not previous or os.path.normcase(previous['path']) == os.path.normcase(str(directory)):
                raise ValueError('该工作区没有标记冲突')
            path = directory / DIRECTORY / 'workspace.json'
            manifest = json.loads(path.read_text(encoding='utf-8'))
            renamed = f'{name}（副本）'
            manifest.update(id=uuid4().hex, name=renamed)
            atomic_json(path, manifest)
            rows[manifest['id']] = {'name': renamed, 'path': str(directory)}
            atomic_json(self.index, rows)
            return {'id': manifest['id'], 'name': renamed, 'path': str(directory), 'available': True}

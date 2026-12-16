from datetime import datetime, timezone
from pathlib import Path
import json
import os
import re
import threading
import uuid
import logging
from .models import Project

def valid_id(value: str):
    if not re.fullmatch(r"[a-f0-9]{32}",value):raise ValueError("无效的记录ID")
    return value

def atomic_json(path: Path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    scratch=path.with_suffix("."+uuid.uuid4().hex+".tmp")
    try:
        scratch.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False),encoding="utf-8")
        os.replace(scratch,path)
    finally:
        scratch.unlink(missing_ok=True)

class Conflict(Exception):pass

class Store:
    def __init__(self,root:Path,on_saved=None):
        self._summary_cache={};self.root=root;self.projects=root/"projects";self.projects.mkdir(parents=True,exist_ok=True);self.lock=threading.RLock();self.on_saved=on_saved
    def path_for(self, ident, native_source=None):
        folder = self.root / 'weintek-projects' if native_source == 'weintek-ebpro' else self.projects
        return folder / (valid_id(ident) + '.json')
    def load(self, ident):
        path = self.path_for(ident)
        if not path.is_file():
            path = self.path_for(ident, 'weintek-ebpro')
        return Project.model_validate_json(path.read_text(encoding='utf-8'))
    def save(self,project:Project,create=False,*,notify=True):
        with self.lock:
            if create:
                project=project.model_copy(deep=True);project.id=uuid.uuid4().hex;project.revision=0
            else:
                previous=self.load(project.id)
                if previous.revision!=project.revision:raise Conflict("工程已在其他窗口更新，请重新打开工程后再保存")
                project=project.model_copy(deep=True)
            project.revision+=1
            atomic_json(self.path_for(project.id, project.nativeSource),project.model_dump())
            if notify and self.on_saved:
                try:self.on_saved(project.model_copy(deep=True))
                except Exception:logging.exception("Project revision was committed; native notification failed")
            return project
    def list(self):
        rows=[]
        for p in (*self.projects.glob('*.json'), *(self.root / 'weintek-projects').glob('*.json')):
            d=Project.model_validate_json(p.read_text(encoding="utf-8"));rows.append({"id":d.id,"name":d.name,"revision":d.revision,"pages":len(d.pages),"nativeSource":d.nativeSource,"targetPlatform":d.platform_id,"updated":p.stat().st_mtime})
        return sorted(rows,key=lambda x:x["updated"],reverse=True)

    def summary(self, ident):
        """Cache metadata by file identity; never validate/load the full project model."""
        with self.lock:
            path = self.path_for(ident)
            if not path.is_file():
                path = self.path_for(ident, 'weintek-ebpro')
            stat = path.stat()
            signature = (stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size)
            cached = self._summary_cache.get(path)
            if cached and cached[0] == signature:
                return dict(cached[1])
            value = json.loads(path.read_text(encoding='utf-8'))
            result = {key: value[key] for key in ('id', 'name', 'revision')}
            result['targetPlatform'] = value.get('targetPlatform') or ('weintek' if value.get('nativeSource') == 'weintek-ebpro' else 'mcgs')
            self._summary_cache[path] = (signature, result)
            return dict(result)

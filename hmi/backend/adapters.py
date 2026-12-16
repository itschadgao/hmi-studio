"""Offline compiler and separate native-bridge capability reporting."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys
from .compiler import compile_project
from .models import Project
from .storage import atomic_json
from .runtime import RESOURCE_ROOT,DATA_ROOT,worker_command,worker_environment
from .environment import probe_database

ROOT=RESOURCE_ROOT
VENDOR=ROOT/"vendor/mcgs-engineering"
FLAGS={"creationflags":subprocess.CREATE_NO_WINDOW} if os.name=="nt" else {}

def verify_vendor():
    manifest=json.loads((ROOT/"vendor-manifest.json").read_text(encoding="utf-8"))
    for row in manifest["files"]:
        data=(VENDOR/row["path"]).read_bytes()
        h=hashlib.sha1(f"blob {len(data)}\0".encode()+data).hexdigest()
        if h!=row["sha"]:raise ValueError(f"固定版本依赖不完整：{row['path']}")
    return manifest["commit"]

class OfflineAdapter:
    name="mcgs-pro-offline"

    def probe(self):
        result={"id":self.name,"name":"MCGS Pro 离线工程","available":False,"upstream":"SuperWater925 / MIT"}
        try:
            verify_vendor()
            result.update(probe_database())
        except Exception as e:result["reason"]=str(e)
        return result

    def export(self,project:Project,directory:Path):
        if project.nativeSource:
            raise ValueError('此工程需要原工程副本，请通过 HMI Studio APP 导出')
        verify_vendor()
        environment=self.probe()
        if not environment['available']:raise RuntimeError(environment.get('reason','数据库环境未就绪'))
        directory.mkdir(parents=True,exist_ok=False)
        spec=compile_project(project)
        spec["screen"] = project.screen.model_dump()
        atomic_json(directory/"native-spec.json",spec)
        atomic_json(directory/"source.hmi.json",project.model_dump())
        with (directory/'build.log').open('w',encoding='utf-8') as log:
            try:p=subprocess.run(worker_command('native',directory/'native-spec.json',directory/'project.mcp'),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=log,encoding="utf-8",errors="replace",timeout=180,env=worker_environment(MCGS_PWSH=environment['pwsh']),**FLAGS)
            except subprocess.TimeoutExpired as e:raise RuntimeError('原生导出超时，请查看该次导出的 build.log；源工程已保留') from e
            log.write('\n'+p.stdout)
        if p.returncode:
            try:message=json.loads(p.stdout.strip().splitlines()[-1]).get("error")
            except Exception:message=None
            raise RuntimeError(message or (directory/'build.log').read_text(encoding='utf-8')[-1200:] or "原生工程生成失败")
        receipt=json.loads(p.stdout.strip().splitlines()[-1])
        if receipt.get("status")!="file_readback_passed" or not receipt.get("byte_roundtrip"):
            raise RuntimeError("原生文件回读或字节回环未通过")
        atomic_json(directory/"validation.json",receipt)
        return receipt

class OnlineAdapter:
    """Separate contract: never interpret offline success as native bridge availability."""
    def probe(self,bindings=()):
        root=DATA_ROOT
        connections=list((root/"native-bridge/connections").glob("*.json"))
        return {"id":"mcgs-pro-online","name":"MCGS Pro 原生实时桥（实验）","available":bool(bindings),"verified_bindings":list(bindings),"configured_connections":len(connections),"requires_project_binding":True,"reason":"仅已核对并绑定的工程可同步；其他工程需要独立绑定" if bindings else "请在实时同步面板绑定并核对当前工程；连接记录不代表本机接口或工程已验证"}

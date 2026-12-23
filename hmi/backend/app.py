from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from pathlib import Path
from hmac import compare_digest
import json
import os
import threading
import time
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from .adapters import OfflineAdapter, OnlineAdapter
from .compiler import compile_project
from .models import Project
from .samples import pump_project
from .storage import Store, Conflict, atomic_json, valid_id
from .events import project_events
from .live_sync import LiveSync
from .bridge import NativeFailure
from .runtime import RESOURCE_ROOT,DATA_ROOT,PORT,VERSION
from . import engineering_folders, mcgs_import, weintek, flexem_export
from . import siemens
from .ai_edits import create_router as ai_edit_router
from .editor_context import create_router as editor_context_router
from .workbench_context import create_router as workbench_context_router
from .workspaces import WorkspaceCatalog, LOCAL
from . import starter_project

ROOT=RESOURCE_ROOT
DATA=DATA_ROOT
PROXY_TOKEN = os.environ.get('HMI_STUDIO_PROXY_TOKEN')
store=Store(DATA)
live=LiveSync(DATA,store)
store.on_saved=live.on_saved
workspaces = WorkspaceCatalog(DATA)
workspace_context = ContextVar("workspace_context", default=LOCAL)
request_store = ContextVar("request_store", default=None)


def get_store(identity=LOCAL):
    return store if identity == LOCAL else workspaces.get_store(identity)


def active_store():
    return request_store.get() or store


def native_status_for(ident):
    return live.status(ident) if workspace_context.get() == LOCAL else {"state": "disconnected"}

offline=OfflineAdapter()
pool=ThreadPoolExecutor(max_workers=1,thread_name_prefix="hmi-export")
probe_cache={"expires":0.0,"data":None}
probe_lock=threading.Lock()
stopping=threading.Event()

@asynccontextmanager
async def lifespan(app):
    stopping.clear()
    if not store.list():store.save(pump_project(),create=True)
    # A process crash never upgrades an in-flight export to success.
    for meta in (DATA/"jobs").glob("*.json") if (DATA/"jobs").exists() else []:
        item=json.loads(meta.read_text(encoding="utf-8"))
        if item.get("status") in ("queued","running"):
            item.update(status="failed",error="服务已重新启动；该导出未确认完成，请新建导出任务")
            atomic_json(meta,item)
    yield
    pool.shutdown(wait=True)
    siemens.connections.pool.shutdown(wait=True)
    live.close()

app=FastAPI(title="HMI Studio",version=VERSION,lifespan=lifespan)

@app.middleware("http")
async def local_mutations(request:Request,call_next):
    if PROXY_TOKEN and not compare_digest(PROXY_TOKEN, request.headers.get('x-hmistudio-proxy', '')):
        return JSONResponse({'detail': '请通过独立桌面应用连接'}, status_code=403)
    if stopping.is_set():return JSONResponse({'detail':'应用正在退出，请稍后重试'},status_code=503)
    if request.method not in ("GET","HEAD","OPTIONS"):
        expected_instance=request.headers.get('x-hmistudio-instance')
        if expected_instance and expected_instance!=os.environ.get('HMI_STUDIO_INSTANCE'):
            return JSONResponse({'detail':'APP 实例已变更，请重新读取工程后再提交'},status_code=409)
        origin=request.headers.get("origin")
        extra_origins=tuple(o.strip() for o in os.environ.get("HMI_STUDIO_ALLOWED_ORIGINS","").split(",") if o.strip())
        allowed_origins=(f"http://127.0.0.1:{PORT}",f"http://localhost:{PORT}","http://127.0.0.1:5178","http://localhost:5178",*extra_origins)
        if origin and origin not in allowed_origins:
            return JSONResponse({"detail":"不接受其他站点发起的本地写入请求"},status_code=403)
        length=request.headers.get("content-length")
        limit=20_000_000 if request.url.path=="/api/plc/library/imports" or (request.url.path.startswith("/api/plc/projects/") and request.url.path.endswith("/sources")) else 2_000_000
        if request.method == "POST" and request.url.path.rstrip("/") in ("/api/plc/linkscope/captures", "/api/plc/project-variables/captures", "/api/plc/project-variables"):
            if length and int(length) > 12 * 1024 * 1024:
                return JSONResponse({"detail": "采样记录超过 12 MiB，请缩短信号列表或窗口。"}, status_code=413)
        elif request.method == "POST" and request.url.path == "/api/plc/assemblies/glb":
            if length and int(length) > ASSEMBLY_GLB_LIMIT:
                return JSONResponse({"detail": "单个 GLB 不能超过 64 MiB"}, status_code=413)
        elif length and int(length)>limit:return JSONResponse({"detail":"工程文件过大" if limit==2_000_000 else "文件超过 20 MB"},status_code=413)
    if len(request.query_params.getlist("workspaceId")) > 1:
        return JSONResponse({"detail": "只能指定一个项目"}, status_code=400)
    identity = request.query_params.get("workspaceId", LOCAL)
    route = request.url.path
    preview = route.rstrip("/").endswith(("/check", "/validate"))
    agent = route.startswith(("/api/agent/", "/api/plc/agent-data/", "/api/plc/agent-scene/"))
    if agent:
        if (not PROXY_TOKEN or request.headers.get("x-hmistudio-mcp") != "1" or "origin" in request.headers
                or "sec-fetch-site" in request.headers or not request.headers.get("x-hmistudio-instance")
                or request.headers["x-hmistudio-instance"] != os.environ.get("HMI_STUDIO_INSTANCE")):
            return JSONResponse({"detail": "请通过当前桌面实例使用 MCP"}, status_code=403)
        if "workspaceId" not in request.query_params or not mcp_data.WORKSPACE.fullmatch(identity):
            return JSONResponse({"detail": "请指定有效项目"}, status_code=400)
        if request.method == "POST":
            length = request.headers.get("content-length", "")
            if not length.isdigit() or int(length) > 2_000_000:
                return JSONResponse({"detail": "自动化请求需提供有效正文长度，最大 2 MB"}, status_code=413)
            try:
                payload = await request.json()
                if not isinstance(payload, dict):
                    raise ValueError
            except (UnicodeError, ValueError):
                return JSONResponse({"detail": "需要 JSON 对象"}, status_code=422)
            preview = payload.get("dry_run", True) is True
            if not preview:
                try:
                    current_agent_workspace(identity)
                except HTTPException as error:
                    return JSONResponse({"detail": error.detail}, status_code=error.status_code)
    try:
        if (route.rstrip("/") in engineering_assistant.READ_ROUTES or route.startswith("/api/plc/agent-scene/")
                or route == "/api/agent/history"):
            # A diagnostic must not initialize directories or mark pending export jobs failed.
            target = engineering_assistant.read_target(workspaces, identity)
            request.state.assistant_target = target
        else:
            target = get_store(identity)
    except HTTPException as error:
        return JSONResponse({"detail": error.detail}, status_code=error.status_code)
    except (OSError, ValueError) as error:
        return JSONResponse({"detail": str(error)}, status_code=404)
    token = workspace_context.set(identity)
    store_token = request_store.set(target)
    try:
        with plc_module.automation_scope(None if identity == LOCAL else target.root):
            response = await call_next(request)
            if (request.method not in ("GET", "HEAD", "OPTIONS") and response.status_code < 300 and not preview
                    # The gateway marks every client that is not the window, and only some agent routes as MCP.
                    and request.headers.get("x-hmistudio-window") == "0" and not route.startswith("/api/workbench-context/")):
                workbench_router.agent_wrote()
            return response
    finally:
        request_store.reset(store_token)
        workspace_context.reset(token)

@app.exception_handler(RequestValidationError)
async def validation_error(request,error):
    return JSONResponse(status_code=422,content={"detail":[{"path":".".join(map(str,e["loc"])),"message":e["msg"]} for e in error.errors()]})

@app.get("/api/health")
def health():
    return {"ok": True, "version": VERSION, "service": "HMI Studio",
            "instance": os.environ.get('HMI_STUDIO_INSTANCE'), "desktop": os.environ.get('HMI_STUDIO_DESKTOP') == '1',
            **({"edition": "standalone"} if PROXY_TOKEN else {})}

@app.post('/api/environment/refresh')
def refresh_environment():
    with probe_lock:probe_cache['expires']=0
    return environment()

@app.get("/api/environment")
def environment():
    with probe_lock:
        if time.monotonic()>probe_cache["expires"]:
            probe_cache.update(data=offline.probe(),expires=time.monotonic()+30)
        offline_status=probe_cache["data"]
    with live.lock:
        bindings=[{"project_id":ident,**live.status(ident)} for ident in live.sessions if live.status(ident).get("state") in ("synced","syncing")]
    return {"offline":offline_status,"online":OnlineAdapter().probe(bindings),
            "weintek":weintek.component_status(store.root), "flexem":flexem_export.status(DATA)}

class WorkspaceRequest(BaseModel):
    path: str = Field(min_length=1, max_length=4096)
    expectedId: str | None = None


@app.get("/api/workspaces")
def list_workspaces():
    sample = starter_project.identity()
    return [{**row, "starter": True} if row["id"] == sample else row for row in workspaces.list()]


@app.post("/api/workspaces/starter")
def add_starter_project():
    try:
        return starter_project.ensure(workspaces)
    except (OSError, ValueError, KeyError) as error:
        raise HTTPException(422, str(error)) from error


@app.get("/api/workspaces/inspect")
def inspect_workspace(path: str):
    return {"workspace": workspaces.inspect(path)}


@app.post("/api/workspaces")
@app.post("/api/workspaces/open")
@app.post("/api/workspaces/attach")
def register_workspace(body: WorkspaceRequest, request: Request):
    mode = {
        "/api/workspaces": True,
        "/api/workspaces/open": False,
        "/api/workspaces/attach": False if body.expectedId else None,
    }[request.url.path]
    try:
        return workspaces.register(body.path, mode, body.expectedId)
    except (OSError, ValueError, KeyError) as error:
        raise HTTPException(422, str(error)) from error


class NewWorkspaceRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    parent: str | None = Field(default=None, max_length=4096)


@app.post("/api/workspaces/new")
def create_workspace(body: NewWorkspaceRequest):
    try:
        return workspaces.create(body.name, body.parent)
    except (OSError, ValueError) as error:
        raise HTTPException(422, str(error)) from error


@app.post("/api/workspaces/reidentify")
def reidentify_workspace(body: WorkspaceRequest):
    try:
        return workspaces.reidentify(body.path)
    except (OSError, ValueError, KeyError) as error:
        raise HTTPException(422, str(error)) from error


@app.get("/api/projects")
def list_projects():return active_store().list()

@app.post("/api/projects")
def create_project(project:Project):
    if project.nativeSource or project.platform_id == 'weintek':
        raise HTTPException(422,'请通过对应的原生工程导入入口创建此类工程')
    saved = active_store().save(project,create=True)
    engineering_folders.attempt(active_store().root, "HMI", saved.id, saved.name)
    return saved

@app.get("/api/projects/{ident}")
def load_project(ident:str):
    try:return active_store().load(ident)
    except (FileNotFoundError,ValueError):raise HTTPException(404,"工程不存在")


@app.put("/api/projects/{ident}")
def save_project(ident:str,project:Project):
    if ident!=project.id:raise HTTPException(400,"工程ID不匹配")
    with active_store().lock:
        previous = load_project(ident)
        if previous.revision != project.revision:
            raise HTTPException(409,'工程已在其他窗口更新，请重新打开工程后再保存')
        if previous.nativeSource != project.nativeSource or previous.platform_id != project.platform_id:
            raise HTTPException(422,'不能更改工程的原工程关联')
        try:
            if project.nativeSource:
                adapter = native_adapter(project)
                adapter.change_spec(adapter.import_folder(active_store().root, ident), project)
            saved = active_store().save(project)
            siemens.connections.on_saved(active_store(), saved)
            if saved.name != previous.name:
                engineering_folders.attempt(active_store().root, "HMI", saved.id, saved.name)
            return saved
        except Conflict as e:raise HTTPException(409,str(e))
        except (FileNotFoundError, ValueError) as e:raise HTTPException(422,str(e))


@app.get('/api/projects/{ident}/mcgs-import')
def imported_project_info(ident:str):
    if load_project(ident).nativeSource != 'mcgs-pro':
        raise HTTPException(404,'工程没有 MCGS 原工程关联')
    try:
        return mcgs_import.read_info(mcgs_import.import_folder(active_store().root, ident))
    except ValueError as e:
        raise HTTPException(422,str(e))

def native_adapter(project):
    return weintek if project.nativeSource == 'weintek-ebpro' else mcgs_import


@app.get('/api/projects/{ident}/weintek-import')
def weintek_project_info(ident: str):
    if load_project(ident).nativeSource != 'weintek-ebpro':
        raise HTTPException(404, '工程没有威纶通原工程关联')
    try:
        return weintek.read_info(weintek.import_folder(active_store().root, ident))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/api/projects/{ident}/download")
def download_project(ident:str):
    project=load_project(ident)
    if project.platform_id == 'siemens':
        raise HTTPException(409, '西门子工程使用本地草稿与博途连接')
    return JSONResponse(project.model_dump(),headers={"Content-Disposition":"attachment; filename=project.hmi.json"})

@app.get("/api/projects/{ident}/events")
async def events(ident:str,request:Request,since:int=0):
    load_project(ident)
    try:cursor=max(0,int(request.headers.get("last-event-id",since)))
    except ValueError:raise HTTPException(400,"无效的事件修订号")
    return StreamingResponse(project_events(request,active_store(),ident,cursor,live.status if workspace_context.get() == LOCAL else lambda _: {"state": "disconnected"},stopping),media_type="text/event-stream",headers={"Cache-Control":"no-cache","X-Accel-Buffering":"no"})

@app.get("/api/native/connections")
def native_connections():return live.connections()

@app.get("/api/native/preparation")
def native_preparation():
    path=DATA/"native-bridge/materialize-progress.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"status":"not_prepared"}

@app.get("/api/projects/{ident}/live")
def native_status(ident:str):load_project(ident);return native_status_for(ident)

class NativeBinding(BaseModel):
    connection_id:str

@app.post("/api/projects/{ident}/live/bind")
def native_bind(ident:str,binding:NativeBinding):
    if workspace_context.get() != LOCAL:
        raise HTTPException(422, "原生实时桥仅用于本机工作区；此工程可离线导出")
    project = load_project(ident)
    if project.platform_id != 'mcgs' or project.nativeSource:
        raise HTTPException(422,'此类工程通过离线副本导出')
    try:return live.bind(ident,binding.connection_id)
    except (ValueError,NativeFailure,FileNotFoundError) as e:raise HTTPException(409,str(e))

@app.post("/api/projects/{ident}/live/pause")
def native_pause(ident:str):
    if workspace_context.get() != LOCAL:
        raise HTTPException(422, "此工作区未启用原生实时桥")
    if load_project(ident).platform_id != 'mcgs':
        raise HTTPException(422, '此设备使用独立的平台连接')
    try:return live.pause(ident)
    except ValueError as e:raise HTTPException(409,str(e))

@app.post("/api/validate")
def validate_project(project:Project):
    if project.platform_id in ('siemens', 'flexem'):
        return {'ok': True, 'pages': len(project.pages), 'controls': sum(len(p.controls) for p in project.pages),
                'variables': len(project.variables), 'scope': 'canvas', 'targetPlatform': project.platform_id}
    if project.nativeSource:
        try:
            adapter = native_adapter(project)
            changes = adapter.change_spec(adapter.import_folder(active_store().root, project.id), project)
        except (FileNotFoundError, ValueError) as e:
            raise HTTPException(422,str(e))
        return {'ok':True,'pages':len(project.pages),'changed_controls':len(changes.get('edits', [])) if adapter is weintek else sum(len(p['controls']) for p in changes['pages']),
                'variables':len(project.variables),'host_validation':'pending'}
    spec=compile_project(project)
    return {"ok":True,"pages":len(spec["pages"]),"native_controls":sum(len(p["controls"]) for p in spec["pages"]),"variables":len(spec["variables"]),"host_validation":"pending"}

def job_path(ident, root=None):
    return (active_store().root if root is None else root) / "jobs" / (valid_id(ident) + ".json")

def run_export(ident, project, root=None):
    root = active_store().root if root is None else root
    meta={"id":ident,"projectId":project.id,"projectName":project.name,"revision":project.revision,"status":"running","started":datetime.now(timezone.utc).isoformat(),"logs":["queued","running"]}
    atomic_json(job_path(ident, root),meta)
    try:
        if project.platform_id not in ('mcgs', 'weintek', 'flexem'):
            raise ValueError('此平台不支持该离线工程导出方式')
        target = root / 'exports' / ident
        if project.platform_id == 'flexem':
            import hashlib
            path = flexem_export.export_project(project, target, DATA)
            receipt = {'status':'source_readback_passed', 'vendor_validated':False, 'extension':'.zip',
                       'sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'pages':len(project.pages)}
        elif project.nativeSource:
            if project.nativeSource == 'weintek-ebpro':
                receipt = weintek.export_project(root, project, target, component_root=DATA)
            else:
                receipt = mcgs_import.export_project(root, project, target)
        else:
            receipt = offline.export(project, target)
        meta.update(status="succeeded",validation=receipt,download=f"/api/exports/{ident}/download")
        try:
            meta["saved"] = str(engineering_folders.publish(root, project.id, project.name,
                                                            target / ("project" + receipt.get("extension", ".mcp"))))
        except (OSError, ValueError) as error:
            # The export itself is fine and can still be downloaded.
            meta["savedError"] = "未能放入工程文件夹：" + str(error)
    except Exception as e:meta.update(status="failed",error=str(e))
    meta["logs"].append(meta["status"])
    meta["finished"]=datetime.now(timezone.utc).isoformat()
    atomic_json(job_path(ident, root),meta)

class ExportRequest(BaseModel):
    expected_revision:int|None=None
    validation_only: bool = False

@app.post("/api/projects/{ident}/exports",status_code=202)
def start_export(ident:str,request:ExportRequest|None=None):
    with active_store().lock:
        project=load_project(ident);job=uuid.uuid4().hex
        if project.platform_id == 'siemens':
            raise HTTPException(409, '西门子工程通过已连接的博途 V21.0 修改画面')
        if project.platform_id == 'flexem' and not (request and request.validation_only):
            raise HTTPException(422, '繁易原厂画面导出尚待 FStudio 验证，请使用「生成原厂验收包」')
        if project.platform_id == 'flexem' and not flexem_export.status(DATA)['ready']:
            raise HTTPException(422, '请先载入繁易官方 DEMO_1024600_V3.0.zip')
        if project.nativeSource == 'weintek-ebpro' and not weintek.component_status(DATA)['available']:
            raise HTTPException(422, '请先在 APP 中下载威纶通离线组件')
        if request and request.expected_revision is not None and request.expected_revision!=project.revision:
            raise HTTPException(409,'导出修订已变更，请重新读取工程后再提交')
        atomic_json(job_path(job),{"id":job,"projectId":project.id,"projectName":project.name,"revision":project.revision,"status":"queued",
                                  "started":datetime.now(timezone.utc).isoformat(),"logs":["queued"]})
        pool.submit(run_export, job, project, root=active_store().root)
    return {"id":job,"status":"queued"}

@app.get("/api/projects/{ident}/exports")
def list_exports(ident:str):
    load_project(ident)
    entries=[]
    for path in (active_store().root / "jobs").glob("*.json"):
        item=json.loads(path.read_text(encoding="utf-8"))
        if item["projectId"]==ident:entries.append(item)
    return [export_log_tail(item) for item in sorted(entries,key=lambda x:x.get("started",x["id"]),reverse=True)[:20]]

def export_log_tail(job):
    lines = list(job.get("logs", [job["status"]]))
    try:
        log = active_store().root / "exports" / valid_id(job["id"]) / "build.log"
        with log.open("rb") as stream:
            stream.seek(0, 2)
            stream.seek(max(0, stream.tell() - 8192))
            lines.extend(stream.read(8192).decode("utf-8", errors="replace").splitlines()[-40:])
    except OSError:
        pass
    return {**job, "logs": lines}

@app.get("/api/exports/{ident}")
def export_status(ident:str):
    try:return export_log_tail(json.loads(job_path(ident).read_text(encoding="utf-8")))
    except (ValueError,FileNotFoundError):raise HTTPException(404,"导出任务不存在")

@app.get("/api/exports/{ident}/download")
def download_export(ident:str):
    job=export_status(ident)
    if job["status"]!="succeeded":raise HTTPException(409,"工程尚未通过文件校验")
    extension = job.get("validation", {}).get("extension", ".mcp")
    if extension not in {".mcp", ".emtp", ".cmtp", ".zip"}:
        raise HTTPException(500, '导出文件格式无效')
    return FileResponse(active_store().root/"exports"/ident/("project"+extension),
                        filename=job["projectName"]+extension, media_type="application/zip" if extension==".zip" else "application/octet-stream")

app.include_router(siemens.router(active_store, load_project))
app.include_router(ai_edit_router(active_store, load_project, validate_project, save_project))
from .io_monitor import create_router as io_monitor_router
app.include_router(io_monitor_router(load_project))
editor_router = editor_context_router(active_store, load_project, get_store if PROXY_TOKEN else None)
workbench_router = workbench_context_router(workspaces)
app.include_router(editor_router)
app.include_router(workbench_router)


def current_agent_workspace(identity):
    frame, _ = workbench_router.agent_focus()
    if not frame or frame.workspaceId != identity:
        raise HTTPException(409, "当前项目不匹配或工作台状态已超时，请先在窗口打开目标项目并刷新上下文")
    editor = editor_router.agent_editor() if frame.module == "editor" else None
    if frame.running or frame.dirty or frame.busy or editor and editor.get("dirty"):
        raise HTTPException(409, "当前工作台忙碌、有未保存编辑或正在仿真，请先保存并停止运行")
    return frame, editor


def guard_agent_project(identity, current, target):
    frame, editor = current_agent_workspace(identity)
    if frame.module == "editor" and (not editor or editor["workspaceId"] != identity or
                                     editor["projectId"] != current.id or editor["revision"] != current.revision):
        raise HTTPException(409, "请刷新画布，确认工作区、工程和修订与目标一致")
    state = pm_link_module._plain(target.root / "ai-edits" / (current.id + ".json"))
    if state.exists():
        setting = json.loads(state.read_text(encoding="utf-8"))
        if setting.get("draft") or setting.get("mode") != "direct":
            raise HTTPException(409, "工程设置为审阅或有待审草案，请在画布确认")
    if identity == LOCAL and native_status_for(current.id).get("state") != "disconnected":
        raise HTTPException(409, "请先断开原厂编辑器同步")
    if current.platform_id == "siemens" and siemens.connections.link(target, current.id).state != "disconnected":
        raise HTTPException(409, "请先断开原厂编辑器同步")


from . import mcp_data, mcp_projects, mcp_scene, pm_link as pm_link_module
app.include_router(mcp_projects.create_router(active_store, load_project, validate_project, guard_agent_project))
app.include_router(mcp_data.router)
app.include_router(mcp_scene.router)
from .pm_link import create_router as pm_link_router
app.include_router(pm_link_router(workspaces))
from .project_tree import create_router as project_tree_router
app.include_router(project_tree_router(workspaces))
from .debug_packages import create_router as debug_package_router
app.include_router(debug_package_router(workspaces))
from .project_data import create_router as project_data_router
app.include_router(project_data_router(workspaces))
from .engineering_links import router as engineering_links_router
app.include_router(engineering_links_router)
from .device_registry import router as device_registry_router
app.include_router(device_registry_router)
from .closed_loop import router as closed_loop_router
app.include_router(closed_loop_router)
from .line import router as line_router
app.include_router(line_router)
from .project_variables import router as project_variables_router
app.include_router(project_variables_router)
from .linkscope_store import router as linkscope_store_router
app.include_router(linkscope_store_router)
from . import engineering_assistant
app.include_router(engineering_assistant.router)
from . import plc as plc_module
from .plc import router as plc_router
plc_module.store_root = lambda: active_store().root
app.include_router(plc_router)
from .fblib.routes import router as library_router
app.include_router(library_router)
from .cams import router as cams_router
from .frameworks import router as frameworks_router
app.include_router(cams_router)
from .timings import router as timings_router
app.include_router(timings_router)
from .sequences import router as sequences_router
app.include_router(sequences_router)
from .vsims import router as vsims_router
app.include_router(vsims_router)
from .station_merge import router as station_merge_router
app.include_router(station_merge_router)
from .assemblies import LIMIT as ASSEMBLY_GLB_LIMIT, router as assemblies_router
app.include_router(assemblies_router)
from .sizings import router as sizings_router
app.include_router(sizings_router)
from .pid_loops import router as pid_loops_router
app.include_router(pid_loops_router)
from .motions import router as motions_router
app.include_router(motions_router)
app.include_router(frameworks_router)
from .plc_insight import router as plc_insight_router
app.include_router(plc_insight_router)
from .plc_plan import router as plc_plan_router
app.include_router(plc_plan_router)
from .implementation_plans import router as implementation_plans_router
app.include_router(implementation_plans_router)
from .plc_history import router as plc_history_router
app.include_router(plc_history_router)
from .io_checks import router as io_checks_router
app.include_router(io_checks_router)
if PROXY_TOKEN:
    from .desktop_api import router as desktop_router
    app.include_router(desktop_router(get_store, store.root))

@app.delete('/api/workspaces/{identity}')
def detach_workspace(identity: str):
    try:
        workspaces.detach(identity)
        return {'ok': True}
    except FileNotFoundError as error:
        raise HTTPException(404, str(error)) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@app.delete('/api/projects/{ident}')
def delete_project(ident: str):
    from .project_delete import dispose_project
    target_store = active_store()
    with target_store.lock:
        project = load_project(ident)
        try:
            if workspace_context.get() == LOCAL:
                with live.lock:
                    if ident in live.busy or (ident in live.sessions and live.status(ident).get('state') in ('synced', 'syncing')):
                        raise ValueError('工程正在连接原生编辑器，请先断开后再删除')
            if project.platform_id == 'siemens':
                link = siemens.connections.link(target_store, ident)
                with link.lock:
                    if link.busy or link.state in ('connected', 'syncing'):
                        raise ValueError('工程正在连接博途，请先断开后再删除')
            dispose_project(target_store, ident)
            engineering_folders.forget(target_store.root, "HMI", ident)
            return {'ok': True}
        except (OSError, ValueError) as error:
            raise HTTPException(409, '无法删除工程：' + str(error)) from error

@app.post('/api/projects/{ident}/copy')
def copy_project(ident: str):
    with active_store().lock:
        project = load_project(ident).model_copy(deep=True)
        from .project_delete import clone_project
        try:
            copy = clone_project(active_store(), project)
            engineering_folders.attempt(active_store().root, "HMI", copy.id, copy.name)
            return copy
        except (OSError, ValueError) as error:
            raise HTTPException(422, str(error)) from error


def reveal_directory(path):
    import subprocess
    if os.name != 'nt':
        raise HTTPException(422, '仅支持在 Windows 资源管理器中显示')
    subprocess.Popen(['explorer.exe', str(path.resolve())])
    return {'ok': True}


@app.post('/api/projects/{ident}/reveal')
def reveal_project(ident: str):
    project = load_project(ident)
    try:
        return reveal_directory(engineering_folders.ensure(active_store().root, "HMI", ident, project.name))
    except (OSError, ValueError) as error:
        raise HTTPException(409, '无法打开工程文件夹：' + str(error)) from error


@app.post('/api/engineering-folders/reveal')
def reveal_engineering():
    """Every PLC and HMI project gets its folder first, so older projects show up complete."""
    target = active_store()
    try:
        for row in target.list():
            engineering_folders.ensure(target.root, "HMI", row["id"], row["name"])
        for meta in (target.root / plc_module.PROJECTS).glob("*/project.json"):
            data = plc_module.read_project(meta.parent)
            engineering_folders.ensure(target.root, "PLC", data["id"], data["name"])
        folder = engineering_folders.root_of(target.root)
        folder.mkdir(exist_ok=True)
    except (OSError, ValueError, KeyError) as error:
        raise HTTPException(409, '无法准备工程文件夹：' + str(error)) from error
    return reveal_directory(folder)


@app.post('/api/workspaces/{identity}/reveal')
def reveal_workspace(identity: str):
    rows = [row for row in workspaces.list() if row['id'] == identity]
    if not rows or not rows[0]['available']:
        raise HTTPException(404, '文件夹不可用')
    return reveal_directory(Path(rows[0]['path']))


frontend = Path(os.environ.get('HMI_STUDIO_FRONTEND', str(ROOT / 'dist')))
if frontend.is_dir():
    app.mount('/', StaticFiles(directory=frontend, html=True), name='frontend')

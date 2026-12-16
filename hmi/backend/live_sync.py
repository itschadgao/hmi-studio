"""Serial native synchronization. A timeout/partial mutation is never replayed."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json,threading
from .models import Project
from .storage import atomic_json,valid_id
from .changes import scene_diff,native_targets
from .compiler import color,compile_project
from .bridge import NativeBridge,NativeFailure,NativeUnknown,NativeConflict,property_action,property_signature,geometry_action,geometry_signature,action_id,expected_geometry,expected_properties

def property_writes(before,fields):
    owner=before["selected_owner"];writes=[]
    for field,value in fields.items():
        keys={"text":["显示文本"],"textColor":["字符颜色"],"fill":["填充颜色"],"border":["边线颜色","线颜色"]}[field]
        rows=[r for r in before["properties"] if r.get("native_owner")==owner and r.get("native_key") in keys and r.get("native_type_tag")== (8 if field=="text" else 0)]
        if len(rows)!=1:raise NativeFailure(f"此控件的 {field} 原生属性不可唯一定位，已停止覆盖")
        row=rows[0];writes.append({"native_key":row["native_key"],"native_type_tag":row["native_type_tag"],"value":value if field=="text" or isinstance(value,int) else color(value)})
    return writes

def initial_properties(control):
    kind=control["type"];fields={}
    if kind=="button":return fields
    if kind=="label":fields["text"]=control["text"]
    if "text_color" in control:fields["textColor"]=control["text_color"]
    if kind in ("rectangle","numeric-input","numeric-display"):fields["fill"]=control["fill"]
    if kind in ("rectangle","line"):fields["border"]=control["border"]
    return fields

class NativeSession:
    def __init__(self,bridge,project):
        self.bridge=bridge;self.baseline=project.model_copy(deep=True);self.targets=native_targets(project);self.snapshots={};self.geometries={};self.current_properties={}
    def capture(self,project,initial=False):
        specification=compile_project(project) if initial else None
        for page_number,page in enumerate(project.pages,1):
            targets=[{"page_id":page_number,"page_name":page.name,"control_path":[0],"control_name":"页面底色","class":"CDrawRect"}]
            targets += [t for c in page.controls for t in self.targets[(page.id,c.id)]]
            snap=self.bridge.inspect(geometry_action(page_number,page.name,targets))
            signature=geometry_signature(snap)
            if len(signature)!=len(targets):raise NativeConflict("原生控件数量或层级与绑定工程不一致")
            if initial:
                expected={"页面底色":[0,0,project.screen.width,project.screen.height]}
                for c in page.controls:
                    for target in self.targets[(page.id,c.id)]:expected[target["control_name"]]=[c.x,c.y,c.x+c.w,c.y+c.h]
                for node in snap.get("forest",[]):
                    if node.get("name") not in expected or node.get("rectangle")!=expected[node["name"]]:raise NativeConflict("MCGS 画面与网页基线不一致，请先打开该工程对应的导出工程")
                captions={target["control_name"]:c.text for c in page.controls if c.kind=="label" for target in self.targets[(page.id,c.id)]}
                for node in snap.get("forest",[]):
                    if node.get("name") in captions and node.get("caption")!=captions[node["name"]]:raise NativeConflict("MCGS 文字与网页基线不一致，不能用网页值覆盖已有原生修改")
            elif signature!=self.geometries.get(page.id):raise NativeConflict("MCGS 画面被手动修改，已保留双方内容并暂停覆盖")
            self.geometries[page.id]=signature
            for target in targets:
                key=(page.id,target["control_name"]);props=self.bridge.inspect(property_action(target));signature=property_signature(props)
                if initial:
                    native=next(c for c in specification["pages"][page_number-1]["controls"] if c["name"]==target["control_name"])
                    expected=property_writes(props,initial_properties(native))
                    for write in expected:
                        row=next(r for r in props["properties"] if r.get("native_owner")==props["selected_owner"] and r["native_key"]==write["native_key"] and r["native_type_tag"]==write["native_type_tag"])
                        if row["value"]!=write["value"]:raise NativeConflict("MCGS 控件颜色或文字与网页基线不一致，请先核对工程或重新导出")
                if not initial and self.snapshots.get(key)!=signature:raise NativeConflict("MCGS 控件文字或颜色被手动修改，已暂停覆盖")
                self.snapshots[key]=signature
                self.current_properties[key]=props
    def apply(self,project):
        diff=scene_diff(self.baseline,project)
        if not diff["supported"]:return {"state":"unsupported","unsupported":diff["unsupported"],"error":"；".join(diff["unsupported"])}
        # Protect the entire bound visual baseline before the first mutation.
        self.capture(self.baseline)
        # Reject unavailable properties for the whole plan before moving anything.
        for change in diff["changes"]:
            visual={k:v for k,v in change["fields"].items() if k not in {"x","y","w","h"}}
            for target in change["targets"]:
                if visual:property_writes(self.current_properties[(change["page"],target["control_name"])],visual)
        completed=0
        try:
          for change in diff["changes"]:
            for target in change["targets"]:
                page_id=target["page_id"];page_name=target["page_name"]
                fields=change["fields"]
                if set(fields)&{"x","y","w","h"}:
                    page=next(p for p in project.pages if p.id==change["page"]);c=next(c for c in page.controls if c.id==change["control"])
                    rectangle=[c.x,c.y,c.x+c.w,c.y+c.h]
                    action={"action_id":action_id(),"kind":"control-geometry","target":target,"after":{"rectangle":rectangle}}
                    before=self.bridge.inspect(action)
                    if geometry_signature(before)!=self.geometries[change["page"]]:raise NativeConflict("MCGS 在准备更新时又发生了手动修改，已停止覆盖")
                    self.bridge.execute_checked(action,before);completed+=1
                    self.geometries[change["page"]]=expected_geometry(self.geometries[change["page"]],target["control_name"],rectangle=rectangle)
                visual=set(fields)-{"x","y","w","h"}
                if visual:
                    if target["class"]=="CDrawButton":raise NativeFailure("标准按钮两态样式需要额外原生适配；已停止，未覆盖按钮样式")
                    action=property_action(target);before=self.bridge.inspect(action);owner=before["selected_owner"]
                    key=(change["page"],target["control_name"])
                    if property_signature(before)!=self.snapshots[key]:raise NativeConflict("MCGS 属性在准备更新时发生了手动修改，已停止覆盖")
                    writes=property_writes(before,{field:fields[field] for field in visual})
                    action["after"]={"properties":writes};self.bridge.execute_checked(action,before);completed+=1
                    self.snapshots[key]=expected_properties(self.snapshots[key],owner,writes)
                    if "text" in fields:self.geometries[change["page"]]=expected_geometry(self.geometries[change["page"]],target["control_name"],caption=fields["text"])
        except Exception as e:
            if completed:raise NativeUnknown(f"已完成{completed}项原生修改，后续步骤未完成。必须核对工程，不能自动重发。{e}") from e
            raise
        # Capture fresh authoritative post-images; never reuse native pointers.
        if completed:
            try:self.capture(project)
            except Exception as e:raise NativeUnknown(f"原生修改已执行，但最终后像未核对完整，禁止重发。{e}") from e
        self.baseline=project.model_copy(deep=True)
        return {"state":"synced","native_revision":project.revision,"error":None,"unsupported":[]}

class LiveSync:
    def __init__(self,root,store,bridge_factory=NativeBridge):
        self.root=root;self.store=store;self.bridge_factory=bridge_factory;self.lock=threading.RLock();self.sessions={};self.latest={};self.busy=set();self.binding_pids={};self.states={};self.pool=ThreadPoolExecutor(max_workers=1,thread_name_prefix="hmi-native")
        for path in (root/"live").glob("*.json") if (root/"live").exists() else []:
            state=json.loads(path.read_text(encoding="utf-8"));state.update(state="paused",error="服务已重启，请核对原生工程后重新绑定；不会自动重放旧请求");self.states[path.stem]=state
    def status(self,ident):
        with self.lock:return dict(self.states.get(ident,{"state":"disconnected","native_revision":None,"error":None}))
    def update(self,ident,**fields):
        with self.lock:
            state=self.states.setdefault(ident,{});state.update(fields);atomic_json(self.root/"live"/(valid_id(ident)+".json"),state)
    def connections(self):
        result=[]
        for path in (self.root/"native-bridge/connections").glob("*.json") if (self.root/"native-bridge/connections").exists() else []:
            config=json.loads(path.read_text(encoding="utf-8"));result.append({k:config[k] for k in ("id","pid","project","scope_file")})
        return result
    def bind(self,ident,connection_id):
        project=self.store.load(ident);path=self.root/"native-bridge/connections"/(valid_id(connection_id)+".json")
        if not path.is_file():raise ValueError("原生连接不存在，请先准备并接入原生桥")
        bridge=self.bridge_factory(path)
        with self.lock:
            if ident in self.busy:raise ValueError("该工程仍有原生请求未结束，不能重新绑定")
            if bridge.config["pid"] in self.binding_pids:raise ValueError("该 MCGS 进程正在绑定其他工程，请等待前像核对完成")
            if any(k!=ident and s.bridge.config["pid"]==bridge.config["pid"] for k,s in self.sessions.items()):raise ValueError("该 MCGS 进程已绑定其他网页工程")
            self.binding_pids[bridge.config["pid"]]=ident
            self.busy.add(ident)
            self.latest.pop(ident,None)
            self.sessions.pop(ident,None)
        try:
            self.update(ident,state="syncing",web_revision=project.revision,project_path=bridge.config["project"],pid=bridge.config["pid"])
            session=NativeSession(bridge,project);session.capture(project,initial=True)
            with self.lock:self.sessions[ident]=session
            self.update(ident,state="synced",native_revision=project.revision,error=None)
        except Exception as e:
            self.update(ident,state="unknown" if isinstance(e,NativeUnknown) else "conflict" if isinstance(e,NativeConflict) else "error",error=str(e));raise
        finally:
            with self.lock:
                self.busy.discard(ident)
                self.binding_pids.pop(bridge.config["pid"],None)
        latest=self.store.load(ident)
        if latest.revision>project.revision:self.on_saved(latest)
        return self.status(ident)
    def on_saved(self,project):
        try:
            with self.lock:
                if project.id not in self.sessions:
                    if project.id in self.states:self.update(project.id,web_revision=project.revision)
                    return
                self.latest[project.id]=project.model_copy(deep=True)
                self.update(project.id,web_revision=project.revision)
                if project.id in self.busy:return
                self.busy.add(project.id)
            self.pool.submit(self.run,project.id)
        except Exception as e:self.update(project.id,state="error",error=str(e))
    def run(self,ident):
        try:
            while True:
                with self.lock:
                    if ident not in self.sessions:return
                    project=self.latest.pop(ident,None);session=self.sessions[ident]
                if project is None:return
                self.update(ident,state="syncing",web_revision=project.revision)
                try:
                    result=session.apply(project);self.update(ident,**result)
                    if result["state"]!="synced":
                        with self.lock:self.sessions.pop(ident,None)
                        return
                except Exception as e:
                    state="unknown" if isinstance(e,NativeUnknown) else "conflict" if isinstance(e,NativeConflict) else "error"
                    self.update(ident,state=state,error=str(e),automatic_retry=False)
                    with self.lock:self.sessions.pop(ident,None)
                    return
        finally:
            with self.lock:
                self.busy.discard(ident)
                if ident in self.sessions and ident in self.latest:
                    self.busy.add(ident);self.pool.submit(self.run,ident)
    def pause(self,ident):
        with self.lock:
            if ident in self.busy:raise ValueError("当前同步任务尚未结束，不能把暂停当作取消；请等待当前回执")
            self.sessions.pop(ident,None);self.latest.pop(ident,None)
        self.update(ident,state="paused",error=None);return self.status(ident)
    def close(self):self.pool.shutdown(wait=True)

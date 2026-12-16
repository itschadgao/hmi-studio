from pathlib import Path
import json,subprocess,sys,uuid,os
from .adapters import ROOT,FLAGS
from .runtime import worker_command,worker_environment

class NativeFailure(Exception):pass
class NativeUnknown(NativeFailure):pass
class NativeConflict(NativeFailure):pass

class NativeBridge:
    def __init__(self,connection_file:Path,timeout=30):
        self.file=connection_file;self.config=json.loads(connection_file.read_text(encoding="utf-8"));self.timeout=timeout
    def rpc(self,mode,actions):
        request={"request_id":"hmi_"+uuid.uuid4().hex,"mode":mode,"timeout":self.timeout,"specification":{"actions":actions,"commit":False,"save_scope":{"root_save":False}}}
        try:
            p=subprocess.run(worker_command('bridge',self.file),input=json.dumps(request,ensure_ascii=False),capture_output=True,encoding="utf-8",errors="replace",timeout=self.timeout+8,env=worker_environment(),**FLAGS)
        except subprocess.TimeoutExpired as e:raise NativeUnknown("原生请求结果不明，已停止同步；必须核对实际工程，禁止自动重发") from e
        try:result=json.loads(p.stdout.strip().splitlines()[-1])
        except Exception as e:raise NativeUnknown("原生桥未返回可核对回执，已停止同步。"+p.stderr[-400:]) from e
        if result.get("hmi_result_unknown") or result.get("native_result_may_be_partial") or (not result.get("ok") and result.get("write_attempted")):
            raise NativeUnknown(result.get("error","原生工程可能部分修改，必须核对后重新绑定"))
        if not result.get("ok"):raise NativeFailure(result.get("error",json.dumps(result,ensure_ascii=False)[-1200:]))
        return result
    def inspect(self,action):
        result=self.rpc("inspect",[action])
        if result.get("partial_inspection") or result.get("all_requested_features_available") is False:
            unavailable=result.get("unsupported_actions",[])
            reason=unavailable[0].get("error","") if unavailable else "没有完整目标前像"
            raise NativeFailure("本机 MCGS 的该项原生接口未适配："+reason)
        rows=result.get("action_preimages",[])
        row=next((x for x in rows if x.get("action_id")==action["action_id"]),None)
        if not row or not isinstance(row.get("before"),dict):raise NativeFailure("原生桥没有返回该目标的完整前像")
        return row["before"]
    def execute_checked(self,action,before):
        # SDK checks this full fresh before image again on the native UI thread.
        action={**action,"before":before,"abi_profile_sha256":before["abi_profile_sha256"]}
        return self.rpc("execute",[action])
    def open_page(self,page_id,page_name):
        action={"action_id":"open_page","kind":"page-view-open","target":{"page_id":page_id,"page_name":page_name},"after":{"open":True}}
        before=self.inspect(action)
        self.execute_checked(action,before)

def action_id():return "a_"+uuid.uuid4().hex[:16]

def property_action(target):
    native_target={k:v for k,v in target.items() if k!="class"}
    native_target["rtti"]=".?AV"+target["class"]+"@@"
    return {"action_id":action_id(),"kind":"control-properties","target":native_target,"after":{"properties":[]}}

def property_signature(snapshot):
    keys={"显示文本","字符颜色","填充颜色","边线颜色","线颜色"}
    return sorted((str(r.get("native_owner")),r["native_key"],r["native_type_tag"],json.dumps(r.get("value"),sort_keys=True,ensure_ascii=False)) for r in snapshot.get("properties",[]) if r.get("native_key") in keys and r.get("native_type_tag") in (0,8))

def geometry_action(page_id,page_name,targets):
    return {"action_id":action_id(),"kind":"control-geometry-batch","target":{"page_id":page_id,"page_name":page_name},"after":{"controls":[{"target":{k:v for k,v in t.items() if k in ("control_path","control_name","class")},"rectangle":[0,0,1,1]} for t in targets]}}

def geometry_signature(snapshot):
    return [(x["name"],x.get("class"),tuple(x["rectangle"]),x.get("caption"),x.get("input_variable"),x.get("native_id")) for x in snapshot.get("forest",snapshot.get("target_forest",[]))]

def expected_geometry(signature,name,rectangle=None,caption=None):
    result=[]
    for entry in signature:
        row=list(entry)
        if row[0]==name:
            if rectangle is not None:row[2]=tuple(rectangle)
            if caption is not None:row[3]=caption
        result.append(tuple(row))
    return result

def expected_properties(signature,owner,writes):
    values={(owner,w["native_key"],w["native_type_tag"]):json.dumps(w["value"],sort_keys=True,ensure_ascii=False) for w in writes}
    return sorted((o,k,t,values.get((o,k,t),v)) for o,k,t,v in signature)

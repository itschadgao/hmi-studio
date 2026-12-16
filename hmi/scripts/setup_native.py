"""Prepare pinned native bridge files, then explicitly attach one chosen Pro PID.

Preparation never opens/closes/edits a project. Attach installs the upstream
thread-scoped bridge and its own COM registration; it does not edit controls.
An ambiguous attach is never retried automatically.
"""
from pathlib import Path
import argparse,gzip,hashlib,json,os,shutil,subprocess,sys,uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from backend.storage import atomic_json
NATIVE=ROOT/"vendor/mcgs-engineering/assets/pro-native-bridge"
DATA=Path(os.environ.get("HMI_STUDIO_DATA",ROOT/"data"))
FLAGS={"creationflags":subprocess.CREATE_NO_WINDOW} if os.name=="nt" else {}

def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def run(command,log,timeout=None):
    log.parent.mkdir(parents=True,exist_ok=True)
    with log.open("w",encoding="utf-8") as stream:
        p=subprocess.run(list(map(str,command)),stdout=stream,stderr=subprocess.STDOUT,timeout=timeout,env={**os.environ,"PYTHONUTF8":"1"},**FLAGS)
    if p.returncode:raise RuntimeError(f"Native preparation failed ({p.returncode}): {log.read_text(encoding='utf-8',errors='replace')[-1800:]}")

def processes():
    pwsh=os.environ.get("MCGS_PWSH") or shutil.which("pwsh")
    if not pwsh:raise RuntimeError("PowerShell 7 is required")
    p=subprocess.run([pwsh,"-NoProfile","-File",str(ROOT/"scripts/native_processes.ps1")],capture_output=True,encoding="utf-8-sig",errors="replace",timeout=15,**FLAGS)
    if p.returncode:raise RuntimeError(p.stderr[-1000:])
    return json.loads(p.stdout)

def visual_catalog(path):
    catalog=json.loads(gzip.decompress((NATIVE/"abi-adapter/catalogs/reference.json.gz").read_bytes()))
    source=json.loads((NATIVE/"abi-adapter/catalogs/source-addresses.json").read_text(encoding="utf-8"));need=set()
    for row in source.get("entries",[])+source.get("source_ordinals",[])+source.get("source_guards",[]):
        if row.get("reference_rva") is not None and row.get("status","confirmed")=="confirmed":need.add((row.get("module","editor"),int(row["reference_rva"])))
    selected=("static/read-tree-guard-profile","static/document-dirty-save-abi","current-template-control-abi-profile.v2","history-store-selection-projection","live-label-abi-profile","page-view-open-abi-profile.v2","strategy-write-guard-profile")
    for profile in catalog["profiles"]:
        if any(x in profile["relative_path"] for x in selected):
            for row in profile.get("guards",[]):
                if row.get("reference_rva") is not None:need.add((row.get("module","editor"),int(row["reference_rva"])))
    # NativeEngine.Virtual validates the exact core slot being called. Table
    # identity alone does not establish any of its callable entry addresses.
    core=json.loads((NATIVE/"delivery/source/artifacts/static/read-tree-guard-profile.json").read_text(encoding="utf-8"))
    for table in core["vtable_guards"]:
        for value in table["slot_entry_rvas"]:need.add(("editor",int(value,0) if isinstance(value,str) else value))
    # Imported editor helpers are verified through export-role evidence in MFC.
    # Keeping only directly consumed RVAs loses those dependencies, even when
    # the installed MFC has exactly the same bytes as the reference module.
    catalog["signatures"]=[s for s in catalog["signatures"] if s["module"]=="mfc" or (s["module"],int(s["reference_rva"])) in need]
    catalog["signatures"].sort(key=lambda s:s["module"]!="mfc")
    catalog["catalog_scope"]="HMI Studio visual hot-update signatures with MFC import-role and core virtual-slot dependencies; all original profile contracts retained; unresolved unrelated features remain unavailable"
    path.write_text(json.dumps(catalog,separators=(",",":")),encoding="utf-8")

def prepare(editor):
    manifest=json.loads((ROOT/"native-vendor-manifest.json").read_text(encoding="utf-8"))
    for row in manifest["files"]:
        raw=(ROOT/"vendor/mcgs-engineering"/row["path"]).read_bytes()
        if hashlib.sha1(f"blob {len(raw)}\0".encode()+raw).hexdigest()!=row["sha"]:raise ValueError("Pinned native source differs: "+row["path"])
    root=DATA/"native-bridge"/("connection-"+uuid.uuid4().hex[:10]);root.mkdir(parents=True)
    runtime=root/"runtime";payload=root/"payload";boot=root/"bootstrap"
    runtime.mkdir();payload.mkdir();(runtime/"engineering").mkdir()
    settings={"task_root":str(root),"runtime_root":str(runtime),"engineering_root":str(payload),"bootstrap_root":str(boot),"editor":str(editor),"install_root":str(editor.parent.parent)}
    atomic_json(root/"preparation.json",settings)
    build=DATA/"native-bridge/portable-build-020"
    engine=build/"McgsEngineering.Portable.dll"
    if not engine.exists():
        run([sys.executable,NATIVE/"portable-engine/build_generic.py","--output-directory",build],root/"build-sources.log")
        csc=Path(os.environ.get("WINDIR","C:/Windows"))/"Microsoft.NET/Framework/v4.0.30319/csc.exe"
        run([os.environ.get("MCGS_PWSH") or shutil.which("pwsh"),"-NoProfile","-File",build/"build-release.ps1","-Csc",csc],root/"build-engine.log")
    run([sys.executable,NATIVE/"hot-attach/prepare_hot_attach.py","--task-root",root,"--runtime-root",runtime,"--bootstrap-root",boot,"--install-root",settings["install_root"],"--editor",editor,"--host-kind","pro"],root/"prepare-hot.log")
    transport=runtime/"bridge_client.py";shutil.copy2(NATIVE/"transport/bridge_client.py",transport)
    scope={"schema":1,"task_root":str(root),"runtime_root":str(runtime),"engineering_root":str(payload),"install_root":settings["install_root"],"editor_executable":str(editor),"transport_client_file":str(transport),"transport_client_sha256":sha(transport)}
    atomic_json(root/"scope-base.json",scope);visual_catalog(root/"visual-catalog.json")
    command=[sys.executable,ROOT/"scripts/materialize_native.py","--scope-base-json",root/"scope-base.json","--engine-file",engine,"--engine-sha256",sha(engine),"--output-directory",runtime/"visual-prepared","--abi-catalog",root/"visual-catalog.json","--abi-cache-root",DATA/"native-bridge/abi-cache","--progress-file",DATA/"native-bridge/materialize-progress.json"]
    seed_file=DATA/"native-bridge/resolution-seed.json"
    if seed_file.is_file():
        seed=json.loads(seed_file.read_text(encoding="utf-8"))
        if Path(seed["catalog"]).is_file() and Path(seed["cache_root"]).is_dir():command.extend(["--seed-catalog",seed["catalog"],"--seed-cache-root",seed["cache_root"]])
    run(command,root/"materialize.log")
    return root/"preparation.json"

def attach(preparation,pid):
    settings=json.loads(Path(preparation).read_text(encoding="utf-8-sig"));root=Path(settings["task_root"]);runtime=Path(settings["runtime_root"]);boot=Path(settings["bootstrap_root"])
    target=next((p for p in processes() if p["pid"]==pid),None)
    if not target or not target.get("project") or not target.get("ui_thread"):raise ValueError("Selected Pro PID has no verifiable open project/UI thread")
    if Path(target["executable"]).resolve()!=Path(settings["editor"]).resolve():raise ValueError("Selected Pro executable differs from the prepared target")
    registry=DATA/"native-bridge/connections";registry.mkdir(parents=True,exist_ok=True)
    for path in registry.glob("*.json"):
        old=json.loads(path.read_text(encoding="utf-8"))
        if old["pid"]==pid and old["creation_filetime"]==target["creation_filetime"]:return old
    materialized=json.loads((runtime/"visual-prepared/materialization-manifest.json").read_text(encoding="utf-8"))
    if not (runtime/"active-engine.json").exists():run([sys.executable,NATIVE/"bootstrap/stage_engine.py","--bootstrap-root",boot,"--engine-file",materialized["engine_file"],"--engine-scope-file",materialized["engine_scope_file"]],root/"stage.log")
    client=boot/"McgsHotAttach.exe";config=boot/"hot-attach.json"
    plan=subprocess.run([str(client),"--plan",str(config),str(pid),str(target["ui_thread"])],capture_output=True,encoding="utf-8-sig",errors="replace",timeout=20,**FLAGS)
    if plan.returncode:raise RuntimeError(plan.stdout+plan.stderr)
    evidence=json.loads(plan.stdout);atomic_json(root/f"attach-plan-{pid}.json",evidence)
    if not evidence.get("ok") or evidence["creation_filetime"]!=target["creation_filetime"]:raise ValueError("Native attach plan does not match the selected process")
    attempt=root/f"attach-attempt-{pid}.json"
    if attempt.exists():raise RuntimeError("This attach was already attempted. Inspect the existing receipt; do not replay an ambiguous attach.")
    atomic_json(attempt,{"pid":pid,"creation_filetime":target["creation_filetime"],"automatic_retry":False})
    applied=subprocess.run([str(client),"--connect",str(config),str(pid),str(target["ui_thread"]),str(target["creation_filetime"])],capture_output=True,encoding="utf-8-sig",errors="replace",timeout=60,**FLAGS)
    (root/f"attach-receipt-{pid}.json").write_text(applied.stdout+"\n"+applied.stderr,encoding="utf-8")
    if applied.returncode:raise RuntimeError("Attach failed or outcome is unknown; do not replay. "+applied.stdout[-1400:]+applied.stderr[-600:])
    reply=json.loads(applied.stdout)
    if not reply.get("ok"):raise RuntimeError("Attach did not confirm success: "+applied.stdout[-1500:])
    current=next((p for p in processes() if p["pid"]==pid),None)
    if not current or current["creation_filetime"]!=target["creation_filetime"] or current["project"]!=target["project"]:raise RuntimeError("Target changed during attach; no project binding was published")
    connection={"id":uuid.uuid4().hex,"pid":pid,"ui_thread":target["ui_thread"],"creation_filetime":target["creation_filetime"],"project":target["project"],"scope_file":materialized["engine_scope_file"],"scope_sha256":materialized["scope_sha256"],"runtime_root":str(runtime),"preparation":str(Path(preparation).resolve()),"attach_receipt":str(root/f"attach-receipt-{pid}.json")}
    atomic_json(registry/(connection["id"]+".json"),connection)
    return connection

def select(connection_id,manifest_file):
    """Select a fresh immutable engine for an existing bridge; never reattach."""
    from backend.storage import valid_id
    path=DATA/"native-bridge/connections"/(valid_id(connection_id)+".json")
    connection=json.loads(path.read_text(encoding="utf-8"))
    settings=json.loads(Path(connection["preparation"]).read_text(encoding="utf-8"))
    root=Path(settings["task_root"]);runtime=Path(settings["runtime_root"]).resolve()
    manifest_file=Path(manifest_file).resolve()
    if not manifest_file.is_relative_to(runtime):raise ValueError("New materialization must belong to this connection runtime")
    materialized=json.loads(manifest_file.read_text(encoding="utf-8"))
    scope=Path(materialized["engine_scope_file"])
    mapping=json.loads(scope.read_text(encoding="utf-8"))
    if Path(mapping["runtime_root"]).resolve()!=runtime or sha(scope)!=materialized["scope_sha256"]:raise ValueError("New engine scope/runtime differs")
    current=next((p for p in processes() if p["pid"]==connection["pid"]),None)
    if not current or current["creation_filetime"]!=connection["creation_filetime"] or current["project"]!=connection["project"]:raise ValueError("Bound native process/project changed")
    operation=root/("select-"+uuid.uuid4().hex[:10]);operation.mkdir()
    cli=[sys.executable,NATIVE/"bootstrap/select_engine.py","--bootstrap-root",settings["bootstrap_root"]]
    run(cli+["--status"],operation/"before.json")
    previous=json.loads((operation/"before.json").read_text(encoding="utf-8"))
    arguments=["--engine-file",materialized["engine_file"],"--engine-scope-file",scope,
               "--engine-sha256",materialized["engine_sha256"],"--engine-scope-sha256",materialized["scope_sha256"],
               "--manifest-sha256",previous["manifest_sha256"]]
    run(cli+arguments+["--plan"],operation/"plan.json")
    run(cli+arguments,operation/"result.json")
    result=json.loads((operation/"result.json").read_text(encoding="utf-8"))
    if result.get("status") not in ("engine_selected_file_only","already_selected_verified"):raise RuntimeError("New engine selection was not verified; inspect "+str(operation))
    connection.update(scope_file=str(scope),scope_sha256=materialized["scope_sha256"],selection_receipt=str(operation/"result.json"))
    atomic_json(path,connection)
    return {"connection":connection,"host_invoked":False,"native_called":False,"project_binding_required":True}

if __name__=="__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser=argparse.ArgumentParser(description=__doc__);sub=parser.add_subparsers(dest="command",required=True)
    sub.add_parser("processes")
    p=sub.add_parser("prepare");p.add_argument("--editor",required=True,type=Path)
    a=sub.add_parser("attach");a.add_argument("--preparation",required=True,type=Path);a.add_argument("--pid",required=True,type=int)
    s=sub.add_parser("select");s.add_argument("--connection",required=True);s.add_argument("--manifest",required=True,type=Path)
    args=parser.parse_args()
    try:
        result=processes() if args.command=="processes" else {"preparation":str(prepare(args.editor.resolve()))} if args.command=="prepare" else select(args.connection,args.manifest) if args.command=="select" else attach(args.preparation,args.pid)
        print(json.dumps(result,ensure_ascii=False,indent=2))
    except Exception as e:print(json.dumps({"ok":False,"error":str(e)},ensure_ascii=False));raise SystemExit(1)

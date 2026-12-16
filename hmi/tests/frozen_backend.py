"""Acceptance against the actual EXE with developer tools absent from PATH."""
from pathlib import Path
import json,os,queue,subprocess,threading,time,urllib.request,urllib.error,uuid
ROOT=Path(__file__).resolve().parents[1]

def main():
    folder=ROOT/'.build/qa'/('backend-'+uuid.uuid4().hex[:8]);folder.mkdir(parents=True)
    exe=ROOT/'.build/backend/HMIStudio.Backend/HMIStudio.Backend.exe';port=18871;instance=uuid.uuid4().hex
    env={k:v for k,v in os.environ.items() if not k.startswith(('PYTHON','HMI_STUDIO','MCGS_'))};env.update(PATH=str(Path(os.environ['WINDIR'])/'System32'),PYTHONUTF8='1')
    proc=subprocess.Popen([str(exe),'--serve','--port',str(port),'--data-dir',str(folder/'用户 数据'),'--instance',instance],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',env=env,creationflags=subprocess.CREATE_NO_WINDOW)
    lines=queue.Queue()
    def reader():
        for line in proc.stdout:lines.put(line)
    threading.Thread(target=reader,daemon=True).start()
    base=f'http://127.0.0.1:{port}/api'
    def api(path,method='GET',body=None):
        request=urllib.request.Request(base+path,method=method,data=None if body is None else json.dumps(body,ensure_ascii=False).encode(),headers={'Content-Type':'application/json'})
        with urllib.request.urlopen(request,timeout=60) as response:return json.loads(response.read())
    report={}
    try:
        for _ in range(100):
            try:
                health=api('/health')
                if health['instance']==instance:break
            except Exception:time.sleep(.1)
        else:raise RuntimeError('No isolated frozen backend')
        assert health['version']=='0.3.6';report['isolated_data_and_health']=True
        projects=api('/projects');assert len(projects)==1
        project=api('/projects/'+projects[0]['id']);project['name']='冻结 EXE Agent 验收';project=api('/projects/'+project['id'],'PUT',project)
        working=folder/'项目 with spaces.hmi.json';working.write_text(json.dumps(project,ensure_ascii=False),encoding='utf-8')
        push=subprocess.run([str(exe),'--agent','--server',base[:-4],'push',str(working)],capture_output=True,text=True,encoding='utf-8',env=env,timeout=30)
        assert push.returncode==0,push.stdout+push.stderr;report['agent_without_python']=True
        try:api('/projects/'+project['id'],'PUT',project);raise AssertionError('Stale write accepted')
        except urllib.error.HTTPError as e:assert e.code==409
        job=api('/projects/'+project['id']+'/exports','POST',{})
        for _ in range(900):
            exported=api('/exports/'+job['id'])
            if exported['status'] in ('succeeded','failed'):break
            time.sleep(.2)
        assert exported['status']=='succeeded',exported
        assert exported['validation']['byte_roundtrip'];report['frozen_worker_export']=exported['validation']
        old=folder/'旧版数据';(old/'projects').mkdir(parents=True);copy=api('/projects/'+project['id']);copy['name']='旧版冲突项目';(old/'projects'/(copy['id']+'.json')).write_text(json.dumps(copy,ensure_ascii=False),encoding='utf-8')
        proc.stdin.write(json.dumps({'type':'import','id':'migration','source':str(old)},ensure_ascii=False)+'\n');proc.stdin.flush()
        deadline=time.time()+20
        while time.time()<deadline:
            line=json.loads(lines.get(timeout=20))
            if line.get('id')=='migration':break
        assert line['ok'] and line['result']['copies']==1,line;report['migration_with_conflict']=True
        conflict=subprocess.run([str(exe),'--serve','--port',str(port),'--data-dir',str(folder/'other'),'--instance','other'],input='',capture_output=True,text=True,encoding='utf-8',env=env,timeout=20)
        assert conflict.returncode==2 and '占用' in conflict.stdout;assert api('/health')['instance']==instance;report['port_conflict_does_not_adopt_or_stop_service']=True
        proc.stdin.write('{"type":"shutdown"}\n');proc.stdin.flush();proc.wait(timeout=30);assert proc.returncode==0;report['graceful_shutdown']=True
        assert (folder/'用户 数据/projects'/ (project['id']+'.json')).exists()
        report['ok']=True
    finally:
        if proc.poll() is None:
            try:proc.stdin.write('{"type":"shutdown"}\n');proc.stdin.flush();proc.wait(timeout=30)
            except Exception:proc.terminate();proc.wait(timeout=10)
        (folder/'stderr.log').write_text(proc.stderr.read(),encoding='utf-8');(folder/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({'result':str(folder/'result.json'),**report},ensure_ascii=False,indent=2))

if __name__=='__main__':main()

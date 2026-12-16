import asyncio,copy,gzip,json,tempfile,threading,unittest
from pathlib import Path
from unittest.mock import patch
from backend.samples import pump_project
from backend.storage import Store
from backend.changes import scene_diff,native_targets
from backend.events import project_events
from backend.bridge import NativeUnknown,NativeBridge,NativeConflict,NativeFailure,property_signature
from backend.compiler import color,compile_project
from backend.changes import CLASSES
from backend.live_sync import NativeSession,LiveSync

class DifferenceTests(unittest.TestCase):
    def test_visual_catalog_keeps_mfc_import_role_evidence_and_all_profile_contracts(self):
        from scripts.setup_native import visual_catalog,NATIVE
        original=json.loads(gzip.decompress((NATIVE/'abi-adapter/catalogs/reference.json.gz').read_bytes()))
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'catalog.json';visual_catalog(path);catalog=json.loads(path.read_text(encoding='utf-8'))
        self.assertEqual(catalog['profiles'],original['profiles'])
        self.assertEqual(catalog['types'],original['types'])
        signatures={(s['module'],s['reference_rva']) for s in catalog['signatures']}
        self.assertIn(('editor',0x6c060),signatures)
        self.assertIn(('mfc',32922),signatures) # GetAfxApp's imported AfxGetModuleState role.
        self.assertIn(('editor',0x2cb5b),signatures) # Core manager's slot 15.
    def test_visual_change_uses_stable_scene_ids_and_native_mapping(self):
        before=pump_project();before.id='a'*32;before.revision=1
        after=before.model_copy(deep=True);after.revision=2;after.pages[0].controls[1].text='新的监控标题';after.pages[0].controls[1].x+=8
        result=scene_diff(before,after)
        self.assertTrue(result['supported']);self.assertEqual(len(result['changes']),1)
        self.assertEqual(result['changes'][0]['targets'][0]['control_name'],'元件001')
        self.assertEqual(result['changes'][0]['targets'][0]['control_path'],[2])
    def test_status_maps_both_native_labels(self):
        before=pump_project();after=before.model_copy(deep=True)
        item=next(c for c in after.pages[0].controls if c.kind=='status');item.x+=8
        change=scene_diff(before,after)['changes'][0]
        self.assertEqual(len(change['targets']),2)
    def test_structural_change_is_rejected_before_any_native_call(self):
        before=pump_project();after=before.model_copy(deep=True);after.pages.reverse()
        session=NativeSession(object(),before)
        self.assertEqual(session.apply(after)['state'],'unsupported')
    def test_button_visual_update_is_rejected_as_one_whole_plan(self):
        before=pump_project();after=before.model_copy(deep=True)
        after.pages[0].controls[1].x+=8
        next(c for c in after.pages[0].controls if c.kind=='button').fill='#111111'
        self.assertFalse(scene_diff(before,after)['supported'])
        self.assertEqual(NativeSession(object(),before).apply(after)['state'],'unsupported')
    def test_callback_failure_does_not_turn_a_committed_save_into_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            def fail(p):raise RuntimeError('queue unavailable')
            store=Store(Path(tmp),fail)
            with self.assertLogs(level='ERROR'):saved=store.save(pump_project(),create=True)
            self.assertEqual(store.load(saved.id).revision,1)
    def test_native_timeout_is_not_replayed(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'connection.json';path.write_text(json.dumps({'project':'test.mcp','scope_file':'scope.json','scope_sha256':'f'*64}),encoding='utf-8')
            bridge=NativeBridge(path)
            with patch('backend.bridge.subprocess.run',side_effect=subprocess.TimeoutExpired('worker',1)) as call:
                with self.assertRaises(NativeUnknown):bridge.rpc('execute',[{}])
                self.assertEqual(call.call_count,1)
    def test_unavailable_native_feature_reports_its_exact_dependency(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'connection.json';path.write_text('{}')
            bridge=NativeBridge(path)
            with patch.object(bridge,'rpc',return_value={'partial_inspection':True,'unsupported_actions':[{'error':'GlobalBusy/rva'}]}):
                with self.assertRaisesRegex(NativeFailure,'GlobalBusy/rva'):bridge.inspect({'action_id':'test'})

class EventsTests(unittest.IsolatedAsyncioTestCase):
    async def test_sse_delivers_current_and_later_revisions_with_independent_native_state(self):
        class Request:
            async def is_disconnected(self):return False
        with tempfile.TemporaryDirectory() as tmp:
            store=Store(Path(tmp));project=store.save(pump_project(),create=True)
            stream=project_events(Request(),store,project.id,0,lambda _: {'state':'disconnected'})
            first=await anext(stream);self.assertIn('event: project',first);self.assertIn('id: 1',first)
            second=await anext(stream);self.assertIn('event: native',second);self.assertIn('disconnected',second)
            project.name='Agent 新修订';project=store.save(project)
            while True:
                message=await asyncio.wait_for(anext(stream),2)
                if 'event: project' in message:break
            self.assertIn('id: 2',message);self.assertIn('Agent 新修订',message)
            await stream.aclose()
    async def test_reconnect_cursor_does_not_replay_old_project_revision(self):
        class Request:
            async def is_disconnected(self):return False
        with tempfile.TemporaryDirectory() as tmp:
            store=Store(Path(tmp));project=store.save(pump_project(),create=True)
            stream=project_events(Request(),store,project.id,1,lambda _: {'state':'unknown','native_revision':0})
            self.assertIn('event: native',await anext(stream))
            await stream.aclose()

class StateTests(unittest.TestCase):
    def test_restart_pauses_recorded_native_binding_without_resuming_requests(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);store=Store(root);p=store.save(pump_project(),create=True)
            (root/'live').mkdir();(root/'live'/(p.id+'.json')).write_text(json.dumps({'state':'synced','native_revision':1}),encoding='utf-8')
            manager=LiveSync(root,store)
            self.assertEqual(manager.status(p.id)['state'],'paused');self.assertEqual(manager.sessions,{})
            manager.close()
    def test_two_projects_cannot_bind_the_same_pid_concurrently(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);store=Store(root);first=store.save(pump_project(),create=True);second=store.save(pump_project(),create=True)
            registry=root/'native-bridge/connections';registry.mkdir(parents=True)
            ident='c'*32;(registry/(ident+'.json')).write_text('{}')
            class Bridge:
                config={'pid':100,'project':'test.mcp'}
                def open_page(self,*args):pass
            entered=threading.Event();release=threading.Event()
            class Session:
                def __init__(self,bridge,project):self.bridge=bridge
                def capture(self,*args,**kwargs):entered.set();release.wait(3)
            manager=LiveSync(root,store,lambda _:Bridge());errors=[]
            def bind():
                try:manager.bind(first.id,ident)
                except Exception as e:errors.append(e)
            with patch('backend.live_sync.NativeSession',Session):
                thread=threading.Thread(target=bind);thread.start()
                try:
                    self.assertTrue(entered.wait(2))
                    with self.assertRaisesRegex(ValueError,'正在绑定'):manager.bind(second.id,ident)
                finally:release.set();thread.join(3);manager.close()
            self.assertFalse(errors);self.assertFalse(manager.binding_pids)

class MemoryBridge:
    """Native protocol double: independent state, rather than echoing requests."""
    def __init__(self,project):
        self.pages={};self.properties={};self.writes=[];self.fail_properties=False
        for index,page in enumerate(compile_project(project)['pages'],1):
            self.pages[index]=[]
            for n,c in enumerate(page['controls']):
                name=c['name'];kind=CLASSES[c['type']];rect=c['bounds'];caption=c.get('text',c.get('caption',''))
                self.pages[index].append(dict(name=name,**{'class':kind},rectangle=rect,caption=caption,native_id=n))
                owner=f'{index}:{name}'
                self.properties[(index,name)]=dict(selected_owner=owner,properties=[
                    dict(native_owner=owner,native_key=key,native_type_tag=tag,value=value)
                    for key,tag,value in [('显示文本',8,caption),('字符颜色',0,c.get('text_color',0)),('填充颜色',0,c.get('fill',0)),('边线颜色',0,c.get('border',0))]])
    def open_page(self,*args):pass
    def inspect(self,action):
        target=action['target'];page=target['page_id'];kind=action['kind']
        if kind=='control-properties':value=self.properties[(page,target['control_name'])]
        else:value={'forest' if kind.endswith('-batch') else 'target_forest':self.pages[page]}
        return copy.deepcopy(dict(value,abi_profile_sha256='a'*64))
    def execute_checked(self,action,before):
        if before!=self.inspect(action):raise NativeConflict('before image changed')
        target=action['target'];page=target['page_id'];name=target['control_name']
        if action['kind']=='control-properties':
            if self.fail_properties:raise NativeFailure('property rejected')
            for write in action['after']['properties']:
                for row in self.properties[(page,name)]['properties']:
                    if row['native_key']==write['native_key']:row['value']=write['value']
                if write['native_key']=='显示文本':
                    next(row for row in self.pages[page] if row['name']==name)['caption']=write['value']
        else:next(row for row in self.pages[page] if row['name']==name)['rectangle']=action['after']['rectangle']
        self.writes.append(copy.deepcopy(action))

class NativeSessionTests(unittest.TestCase):
    def setUp(self):
        self.project=pump_project();self.project.id='b'*32;self.project.revision=1
        self.bridge=MemoryBridge(self.project);self.session=NativeSession(self.bridge,self.project)
        self.session.capture(self.project,initial=True)
    def test_geometry_and_caption_are_verified_then_revision_advances(self):
        p=self.project.model_copy(deep=True);p.revision=2;p.pages[0].controls[1].x+=8;p.pages[0].controls[1].text='同步标题'
        result=self.session.apply(p)
        self.assertEqual(result['native_revision'],2);self.assertEqual(len(self.bridge.writes),2)
        self.assertEqual(self.bridge.pages[1][2]['caption'],'同步标题')
        self.assertEqual(self.bridge.pages[1][2]['rectangle'][0],p.pages[0].controls[1].x)
    def test_manual_edit_is_detected_before_any_write(self):
        self.bridge.pages[1][2]['rectangle'][0]+=1
        p=self.project.model_copy(deep=True);p.pages[0].controls[1].text='Agent改动'
        with self.assertRaises(NativeConflict):self.session.apply(p)
        self.assertEqual(self.bridge.writes,[])
    def test_rebind_does_not_adopt_unapplied_color_as_current_revision(self):
        rows=self.bridge.properties[(1,'元件001')]['properties']
        next(r for r in rows if r['native_key']=='字符颜色')['value']=123
        with self.assertRaises(NativeConflict):NativeSession(self.bridge,self.project).capture(self.project,initial=True)
        self.assertEqual(self.bridge.writes,[])
    def test_unavailable_property_is_rejected_before_geometry_mutation(self):
        props=self.bridge.properties[(1,'元件001')]
        props['properties']=[r for r in props['properties'] if r['native_key']!='显示文本']
        self.session.snapshots[(self.project.pages[0].id,'元件001')]=property_signature(props)
        p=self.project.model_copy(deep=True);p.pages[0].controls[1].x+=8;p.pages[0].controls[1].text='标题'
        with self.assertRaises(NativeFailure):self.session.apply(p)
        self.assertEqual(self.bridge.writes,[])
    def test_partial_success_stops_without_replaying_first_write(self):
        p=self.project.model_copy(deep=True);p.revision=2;p.pages[0].controls[1].x+=8;p.pages[0].controls[1].text='标题'
        self.bridge.fail_properties=True
        with self.assertRaises(NativeUnknown):self.session.apply(p)
        self.assertEqual(len(self.bridge.writes),1);self.assertEqual(self.session.baseline.revision,1)
    def test_unexpected_postimage_does_not_advance_baseline(self):
        p=self.project.model_copy(deep=True);p.revision=2;p.pages[0].controls[1].text='标题'
        execute=self.bridge.execute_checked
        def altered(action,before):
            execute(action,before);self.bridge.pages[1][2]['rectangle'][0]+=1
        self.bridge.execute_checked=altered
        with self.assertRaises(NativeUnknown):self.session.apply(p)
        self.assertEqual(self.session.baseline.revision,1)
    def test_coalescing_keeps_latest_revision_while_one_request_is_running(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);store=Store(root);p=store.save(self.project,create=True);manager=LiveSync(root,store)
            entered=threading.Event();release=threading.Event();done=threading.Event();seen=[]
            class Session:
                def apply(self,project):
                    seen.append(project.revision)
                    if len(seen)==1:entered.set();release.wait(3)
                    else:done.set()
                    return {'state':'synced','native_revision':project.revision}
            manager.sessions[p.id]=Session()
            try:
                p.revision=2;manager.on_saved(p);self.assertTrue(entered.wait(2))
                p.revision=3;manager.on_saved(p);p.revision=4;manager.on_saved(p)
                release.set();self.assertTrue(done.wait(3))
            finally:release.set();manager.close()
            self.assertEqual(seen,[2,4]);self.assertEqual(manager.status(p.id)['native_revision'],4)
    def test_new_web_revision_does_not_resume_an_unknown_native_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);store=Store(root);p=store.save(pump_project(),create=True);manager=LiveSync(root,store)
            manager.update(p.id,state='unknown',native_revision=1)
            p.revision=3;manager.on_saved(p)
            self.assertEqual(manager.status(p.id)['web_revision'],3);self.assertEqual(manager.status(p.id)['state'],'unknown');self.assertFalse(manager.busy)
            manager.close()

if __name__=='__main__':unittest.main()

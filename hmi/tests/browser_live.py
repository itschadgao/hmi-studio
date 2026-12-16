"""Manual browser acceptance: running local server + optional pip install playwright.

Uses a fresh headless Edge context and creates independent QA projects.
No existing browser profile or MCGS process is controlled.
"""
import asyncio,json,os,sys,time,urllib.request,uuid
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from backend.samples import pump_project
from playwright.async_api import async_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
URL=os.environ.get('HMI_STUDIO_TEST_SERVER','http://127.0.0.1:8767')

async def api(path,method='GET',body=None):
    def request():
        req=urllib.request.Request(URL+'/api'+path,method=method,data=None if body is None else json.dumps(body,ensure_ascii=False).encode(),headers={'Content-Type':'application/json'})
        with urllib.request.urlopen(req,timeout=15) as response:return json.loads(response.read())
    return await asyncio.to_thread(request)

async def main():
    out=ROOT/'.build/qa/browser-live'/uuid.uuid4().hex[:10];out.mkdir(parents=True)
    model=pump_project().model_dump();model['name']='网页实时同步验收 '+out.name
    model['pages'][0]['controls'][1]['text']='网页同步验收基线'
    project=await api('/projects','POST',model);ident=project['id'];errors=[]
    report={'project_id':ident,'browser':'fresh headless Edge','native_host_tested':False}
    async with async_playwright() as pw:
        browser=await pw.chromium.launch(headless=True,executable_path=r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
        context=await browser.new_context(viewport={'width':1440,'height':1000},device_scale_factor=1)
        await context.add_init_script('localStorage.setItem("hmi-studio:last",'+json.dumps(ident)+')')
        page=await context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
        try:
            await page.goto(URL,wait_until='domcontentloaded')
            await expect(page.get_by_text('网页同步验收基线',exact=True)).to_be_visible(timeout=20000)
            await page.locator('.control').filter(has=page.get_by_text('网页同步验收基线',exact=True)).click()
            project['pages'][0]['controls'][1]['text']='Agent 已更新网页'
            project['pages'][0]['controls'][1]['x']+=8
            started=time.monotonic();project=await api('/projects/'+ident,'PUT',project)
            await expect(page.get_by_text('Agent 已更新网页',exact=True)).to_be_visible()
            await expect(page.get_by_label('控件X',exact=True)).to_have_value(str(project['pages'][0]['controls'][1]['x']))
            report.update(clean_remote_revision=project['revision'],browser_update_seconds=round(time.monotonic()-started,3),selection_preserved=True)
            await page.get_by_label('显示文字',exact=True).fill('网页本地草稿')
            project['pages'][0]['controls'][1]['text']='Agent 并发修订'
            project=await api('/projects/'+ident,'PUT',project)
            await expect(page.locator('.live-conflict')).to_contain_text('收到修订 '+str(project['revision']))
            await expect(page.get_by_text('网页本地草稿',exact=True)).to_be_visible()
            await page.wait_for_timeout(1100)
            current=await api('/projects/'+ident)
            assert current['revision']==project['revision'] and current['pages'][0]['controls'][1]['text']=='Agent 并发修订'
            report['dirty_draft_not_overwritten']=True;report['remote_not_overwritten_by_autosave']=True
            copying=asyncio.Event();release_copy=asyncio.Event()
            async def hold_copy(route):
                if route.request.method=='POST':
                    copying.set();await release_copy.wait()
                await route.continue_()
            await page.route(URL+'/api/projects',hold_copy)
            await page.get_by_role('button',name='保留本地副本并载入新修订',exact=True).click()
            await asyncio.wait_for(copying.wait(),5)
            await page.get_by_label('显示文字',exact=True).fill('保留副本期间继续输入的草稿')
            release_copy.set()
            await expect(page.get_by_role('button',name='保留本地副本并载入新修订',exact=True)).to_be_enabled()
            await expect(page.get_by_text('保留副本期间继续输入的草稿',exact=True)).to_be_visible()
            await expect(page.locator('.live-conflict')).to_be_visible()
            report['editing_during_copy_preserved']=True
            await page.unroute(URL+'/api/projects',hold_copy)
            await page.get_by_role('button',name='保留本地副本并载入新修订',exact=True).click()
            await expect(page.get_by_text('Agent 并发修订',exact=True)).to_be_visible()
            projects=await api('/projects')
            copies=[await api('/projects/'+p['id']) for p in projects if p['name']==model['name']+' 本地修改副本']
            assert {c['pages'][0]['controls'][1]['text'] for c in copies}=={'网页本地草稿','保留副本期间继续输入的草稿'}
            report['local_copy_preserved']=True;report['local_copy_ids']=[c['id'] for c in copies]
            await expect(page.locator('.workbench-status')).to_contain_text('项目更新已连接')
            await expect(page.get_by_role('button',name='原生同步（实验）')).to_have_attribute('title','MCGS 未连接')
            await page.screenshot(path=out/'verified.png',full_page=True)
            # Delay a mocked binding reply, then change projects. This never
            # reaches the native bridge or creates a real native connection.
            second=pump_project().model_dump();second['name']='晚到请求隔离验收 '+out.name
            second['pages'][0]['controls'][1]['text']='请求隔离验收页'
            second=await api('/projects','POST',second)
            binding=asyncio.Event();release_binding=asyncio.Event()
            async def fake_connections(route):
                await route.fulfill(json=[{'id':'d'*32,'pid':9999999,'project':'browser-test-only.mcp','scope_file':'test-only'}])
            async def fake_bind(route):
                binding.set();await release_binding.wait()
                await route.fulfill(json={'state':'synced','native_revision':3})
            await page.route(URL+'/api/native/connections',fake_connections)
            await page.route(URL+'/api/projects/'+ident+'/live/bind',fake_bind)
            await page.get_by_role('button',name='原生同步（实验）').click()
            await page.get_by_role('button',name='绑定并启用同步',exact=True).click()
            await asyncio.wait_for(binding.wait(),5)
            await page.locator('.native-dialog .close').click()
            await page.get_by_role('button',name='项目中心',exact=True).click()
            await page.get_by_text(second['name'],exact=True).click()
            await expect(page.get_by_text('请求隔离验收页',exact=True)).to_be_visible()
            release_binding.set();await page.wait_for_timeout(500)
            await expect(page.get_by_role('button',name='原生同步（实验）')).to_have_attribute('title','MCGS 未连接')
            report['late_native_reply_isolated_from_new_project']=True
            assert not errors,errors
            report.update(ok=True,page_errors=errors,screenshot=str(out/'verified.png'))
        except Exception as e:
            await page.screenshot(path=out/'failure.png',full_page=True)
            report.update(ok=False,error=str(e),page_errors=errors)
            raise
        finally:
            (out/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
            await context.close();await browser.close()
    print(json.dumps(report,ensure_ascii=False,indent=2))

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8');asyncio.run(main())

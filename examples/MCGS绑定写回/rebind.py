import hashlib, json, sys
from pathlib import Path
HMI = Path(__file__).resolve().parents[2] / 'hmi'
sys.path.insert(0, str(HMI)); sys.path.insert(0, str(HMI / 'vendor/mcgs-engineering/assets/pro-3.5-cli/scripts'))
import mcgs_file as up
from backend.mcgs_projection import inspect_project
src = Path(sys.argv[1]); out = Path(__file__).parent / 'rebind.mcp'
digest = hashlib.sha256(src.read_bytes()).hexdigest()
data = up.read(src)
def sha(pid, name):
    row = [r for r in data['WndUser']['rows'] if r['iID'] == pid][0]
    _, records, _ = up.f.window(up.f.archive(row['lbObjects']))
    return [hashlib.sha256(b).hexdigest() for k, b in records if up.f.common(b)['name'] == name][0]
def attempt(label, spec, target):
    if target.exists(): target.unlink()
    try:
        receipt = up.write_project(target, spec, src); print(label, 'OK', {k: receipt[k] for k in list(receipt)[:4]})
        return True
    except Exception as e:
        print(label, 'REFUSED', type(e).__name__, str(e)[:160]); return False
spec = {'source_sha256': digest,
        'add_variables': [{'name': '液位', 'type': 'number', 'initial': 0, 'note': '1#罐液位'}],
        'pages': [{'id': 1, 'controls': [{'name': '元件006', 'sha256': sha(1, '元件006'), 'edits': {'binding': '运行频率'}}]},
                  {'id': 2, 'controls': [{'name': '元件003', 'sha256': sha(2, '元件003'), 'edits': {'binding': '液位', 'minimum': 0, 'maximum': 100, 'unit': 'm'}}]}]}
if attempt('rebind+add', spec, out):
    after = inspect_project(up, up.read(out))
    print('variables', [(v['name'], v['type']) for v in after['project']['variables']])
    for p in after['project']['pages']:
        for c in p['controls']:
            if c['kind'] == 'numeric-display': print(' ', p['name'], c['name'], c['binding'], c['unit'])
    before = inspect_project(up, data)
    changed = [(p['name'], a['name']) for p, q in zip(before['project']['pages'], after['project']['pages']) for a, b in zip(p['controls'], q['controls']) if a != b]
    print('changed controls', changed)
    print('pages compile flag', [(r['strName'], r['iCompileFlag']) for r in up.read(out)['WndUser']['rows']])
bad = json.loads(json.dumps(spec)); bad.pop('add_variables'); bad['pages'] = [{'id': 1, 'controls': [{'name': '元件006', 'sha256': sha(1, '元件006'), 'edits': {'binding': 'InputUser1'}}]}]
attempt('number->string', bad, Path(__file__).parent / 'bad1.mcp')
bad['pages'][0]['controls'][0]['edits'] = {'binding': '不存在'}
attempt('missing var', bad, Path(__file__).parent / 'bad2.mcp')
bad['pages'][0]['controls'][0]['edits'] = {'binding': '水泵运行'}
attempt('number->switch', bad, Path(__file__).parent / 'sw.mcp')

"""Rebind native MCGS input/display controls through the pinned upstream edit path and read the result back."""
import hashlib, json, shutil, struct, sys
from pathlib import Path
HMI = Path(__file__).resolve().parents[2] / 'hmi'
sys.path.insert(0, str(HMI)); sys.path.insert(0, str(HMI / 'vendor/mcgs-engineering/assets/pro-3.5-cli/scripts'))
import mcgs_file as up
from backend.mcgs_projection import inspect_project
from control_factory import InputRecord, _common
src = Path(sys.argv[1]); work = Path(__file__).parent
data = up.read(src)
proj = inspect_project(up, data)
print('variables', [(v['name'], v['type']) for v in proj['project']['variables']])
page_ids = proj['info']['pages']
for page in proj['project']['pages']:
    for c in page['controls']:
        if c['kind'] == 'numeric-display':
            print(page['name'], c['id'], c['name'], 'binding=', c['binding'], 'fields=', proj['info']['controls'][c['id']]['fields'])
# raw records with their native variable ids
rows = {r['iID']: r for r in data['WndUser']['rows']}
def inputs(d, pid):
    row = [r for r in d['WndUser']['rows'] if r['iID'] == pid][0]
    _, records, _ = up.f.window(up.f.archive(row['lbObjects']))
    out = []
    for kind, b in records:
        if kind == 0x5025:
            cm = _common(up.f.record(kind, b) if hasattr(up.f, 'record') else None) if False else None
            name = up.f.common(b)['name']
            from control_factory import record
            value = record(kind, b); q = InputRecord.parse(_common(value).project_without_animations())
            out.append((name, q.variable, q.variable_id, q.variable_type, len(q.expression_cache), hashlib.sha256(b).hexdigest()))
    return out
for pid in set(page_ids.values()):
    print('page', pid, inputs(data, pid))
json.dump({'pages': page_ids}, open(work / 'probe.json', 'w'))

import sys
from pathlib import Path
HMI = Path(__file__).resolve().parents[2] / 'hmi'
sys.path.insert(0, str(HMI)); sys.path.insert(0, str(HMI / 'vendor/mcgs-engineering/assets/pro-3.5-cli/scripts'))
import mcgs_file as up
from control_factory import ButtonArchive, record, _common
data = up.read(Path(sys.argv[1]))
for row in data['WndUser']['rows']:
    _, records, _ = up.f.window(up.f.archive(row['lbObjects']))
    for kind, b in records:
        if kind == 0x5027:
            q = ButtonArchive.parse(_common(record(kind, b)).project_without_animations())
            fields = {k: getattr(q, k) for k in dir(q) if not k.startswith('_') and not callable(getattr(q, k))}
            print(row['strName'], q.caption.value, 'press=', repr(q.metadata.properties.press_script.value), 'release=', repr(q.release_script.value))
            print('   actions', q.action_texts, q.action_ids, q.action_modes, q.action_words)

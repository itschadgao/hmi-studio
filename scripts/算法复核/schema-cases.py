"""Confirm three counterexamples pass the actual persisted model validators."""
import json
from pathlib import Path
import sys

scratch = Path(__file__).resolve().parent
sys.path.insert(0, str(scratch.parents[1] / 'hmi'))
from backend import pid_loops, sequences, sizings

rows = {row['id']: row['input'] for row in json.loads((scratch / 'parity-inputs.json').read_text(encoding='utf-8'))['cases']}
results = {}
for case, cls, data, handler in (
    ('sizing-009', sizings.Sizing, rows['sizing-009'], sizings.check_sizing),
    ('pid-010', pid_loops.PidLoop, rows['pid-010']['loop'], pid_loops.check_loop),
    ('sequence-009', sequences.Sequence, rows['sequence-009'], sequences.check_sequence),
):
    model = cls.model_validate(data)
    try:
        response = handler(model)
        results[case] = {'inputValid': True, 'check': response.get('check')}
    except (OverflowError, ValueError, MemoryError) as exc:
        results[case] = {'inputValid': True, 'exception': type(exc).__name__, 'message': str(exc)}

assert results['sizing-009']['exception'] == 'OverflowError'
assert results['pid-010']['exception'] == 'OverflowError'
assert results['sequence-009']['check']['errors'] == 0
(scratch / 'schema-results.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
sys.stdout.reconfigure(encoding='utf-8')
print(json.dumps(results, ensure_ascii=False, indent=2))

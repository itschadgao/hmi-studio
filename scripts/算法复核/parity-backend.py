"""Read the same JSON inputs as the TypeScript runner and emit Python outputs."""
import json
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'hmi'))
from backend import (cam_engine as cam, motion_engine as motion, pid_engine as pid,
                     sequence_engine as seq, sizing_engine as sizing, timing_engine as timing)


def run(case):
    model = case['module']
    x = case['input']
    if model == 'cam':
        p = x['profile']
        out = cam.analyze(p)
        segments = out['segments']
        return {
            'masterSpeed': out['master_speed'],
            'segments': [{'index': s['index'], 'law': s['law'], 'start': s['start'], 'end': s['end'],
                          'span': s['end']-s['start'], 'from': s['from'], 'to': s['to'],
                          'stroke': s['stroke'], 'durationMs': s['duration_ms'], 'vMax': s['v_max'], 'aMax': s['a_max']} for s in segments],
            'metrics': {new: out['metrics'][old] for new, old in {
                'travel': 'travel', 'vMax': 'v_max', 'aMax': 'a_max', 'jMax': 'j_max', 'vOver': 'v_over',
                'aOver': 'a_over', 'thrust': 'thrust_n', 'torque': 'torque_nm'}.items()},
            'diagnosis': out['diagnosis'],
            'evaluate': [cam.evaluate(p, probe) for probe in x['probes']],
            'laws': [cam.law(kind, t) for kind, t in x['laws']],
        }
    if model == 'motion':
        p = motion.plan(motion.normalize(x['job']))
        return {'plan': p, 'states': [[motion.state_at(a, t) for t in x['times']] for a in p['axes']]}
    if model == 'sizing':
        return sizing.analyze(x)
    if model == 'pid':
        loop = pid.normalize(x['loop'])
        return {'simulation': pid.simulate(loop), 'rules': pid.rules(loop),
                'identify': pid.identify(pid.parse_series(x['series']), x['stepAt'], x['du'])}
    if model == 'sequence':
        c = seq.check(x)
        return {**c, 'reachable': sorted(c['reachable'])}
    if model == 'timing':
        c = timing.analyze(x)
        return {'cycle': c['cycle'], 'times': c['times'], 'issues': c['issues'], 'criticalCount': c['critical_count'],
                'schedule': [row['id'] for row in c['schedule']]}
    raise ValueError(model)


def safe(value):
    if isinstance(value, float) and not math.isfinite(value):
        return {'$number': 'NaN' if math.isnan(value) else 'Infinity' if value > 0 else '-Infinity'}
    if isinstance(value, dict):
        return {key: safe(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [safe(item) for item in value]
    return value


def result(case):
    try:
        return {'value': safe(run(case))}
    except (ValueError, TypeError, KeyError, OverflowError, ZeroDivisionError, MemoryError) as exc:
        return {'exception': type(exc).__name__, 'message': str(exc)}


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    cases = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))['cases']
    print(json.dumps({case['id']: result(case) for case in cases}, ensure_ascii=False, allow_nan=False))

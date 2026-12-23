"""Behaviour of the built-in algorithm blocks. Every case runs on both the SCL and the ST source."""
import itertools
import random
import statistics
import sys
import unittest
from collections import deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tests.st_runner import Runner, RunError  # noqa: E402

LIBRARY = Path(__file__).resolve().parents[1] / 'plc_defaults' / 'library'
SUFFIX = {'tia': '.scl', 'codesys': '.st'}
TYPES = {'tia': 'tia/UDT_TrackItem.udt', 'codesys': 'codesys/UDT_TrackItem.st'}


def load(name, platform):
    return Runner((LIBRARY / platform / (name + SUFFIX[platform])).read_text(encoding='utf-8'), platform,
                  [(LIBRARY / TYPES[platform]).read_text(encoding='utf-8')])


def pulse(block, **inputs):
    """A rising edge on every BOOL given, then back to FALSE."""
    edges = [k for k, v in inputs.items() if v is True]
    block(**inputs)
    seen = {m.name: block.plain(m.name) for m in block.block.interface if m.section == 'Output'}
    block(**{k: False for k in edges})
    return seen


class AlgorithmTests(unittest.TestCase):
    def both(self, name):
        for platform in ('tia', 'codesys'):
            with self.subTest(name=name, platform=platform):
                yield load(name, platform)

    def test_runner_rejects_unsafe_code(self):
        def body(text, extra=''):
            return Runner('FUNCTION_BLOCK FB_X\nVAR\n a : ARRAY[0..2] OF INT;\n n : INT;\n' + extra +
                          'END_VAR\nVAR_TEMP\n t : INT;\nEND_VAR\n' + text + '\nEND_FUNCTION_BLOCK\n', 'codesys')
        for text in ('n := a[3];', 'n := t;', 'n := 32767; n := n + 1;', 'n := 1.5;', 'n := 1 / (n - n);', 'IF n THEN n := 1; END_IF;'):
            with self.subTest(text=text), self.assertRaises(RunError):
                body(text)()
        self.assertEqual(body('FOR n := 5 TO 1 BY -2 DO a[n / 2] := n; END_FOR; n := -7 MOD 3;')().a, [1, 3, 5])

    def test_queues_match_a_reference_queue(self):
        for name, value in (('FB_FifoDint', lambda n: n), ('FB_FifoReal', lambda n: n + 0.5),
                            ('FB_FifoTrack', lambda n: {'Present': True, 'Id': n}), ('FB_LifoDint', lambda n: n)):
            for q in self.both(name):
                rng, model, lifo = random.Random(7), deque(), 'Lifo' in name
                same = (lambda got, want: got['id'] == want['Id']) if 'Track' in name else (lambda got, want: got == want)
                for n in range(1, 400):
                    push, pop = rng.random() < (0.7 if n < 200 else 0.3), rng.random() < 0.5
                    out = pulse(q, Push=push, Pop=pop, Value=value(n), Depth=5)
                    want = (model.pop() if lifo else model.popleft()) if pop and model else None
                    self.assertEqual(out['PopDone'], want is not None)
                    if pop:
                        self.assertEqual(out['PopError'], want is None)
                    if want is not None:
                        self.assertTrue(same(out['Item'], want))
                    refused = push and len(model) >= 5
                    if push and not refused:
                        model.append(value(n))
                    if push:
                        self.assertEqual(out['PushError'], refused)
                    self.assertEqual((out['Count'], out['Empty'], out['Full']), (len(model), not model, len(model) == 5))
                    if model:
                        self.assertTrue(same(out['Top' if lifo else 'First'], model[-1 if lifo else 0]))
                q(Reset=True)
                self.assertEqual((q.Count, q.PopDone, q.PopError, q.PushError), (0, False, False, False))
                for n in (1, 2):
                    pulse(q, Push=True, Reset=False, Value=value(n))
                self.assertTrue(same(pulse(q, Pop=True)['Item'], value(2 if lifo else 1)), '复位后重新排队')

    def test_fifo_edges_and_depth(self):
        for q in self.both('FB_FifoDint'):
            for _ in range(3):
                q(Push=True, Value=9)
            self.assertEqual(q.Count, 1, '电平保持只写入一次')
            q(Push=False, Depth=3)
            self.assertEqual(q.Count, 0, '修改长度后清空')
            self.assertTrue(pulse(q, Pop=True)['PopError'])
            for n in range(100):
                pulse(q, Push=True, Value=n, Depth=999)
            self.assertEqual((q.Count, q.Full, q.First), (64, True, 0))

    def test_priority_queue(self):
        for q in self.both('FB_PriorityQueue'):
            jobs = [(n, random.Random(n).randint(1, 4)) for n in range(32)]
            for n, priority in jobs:
                pulse(q, Push=True, Value=n, Priority=priority)
            self.assertTrue(pulse(q, Push=True, Value=99, Priority=9)['PushError'])
            order = [pulse(q, Pop=True)['Item'] for _ in jobs]
            self.assertEqual(order, [n for n, _ in sorted(jobs, key=lambda j: -j[1])])
            self.assertTrue(pulse(q, Pop=True)['PopError'])
            pulse(q, Push=True, Value=5, Priority=1)
            out = pulse(q, Pop=True)
            self.assertEqual((out['PopError'], out['PopDone'], out['Item'], out['ItemPriority']), (False, True, 5, 1))
            self.assertFalse(q().PopDone)
            pulse(q, Push=True)
            self.assertEqual(q(Reset=True).Count, 0)

    def test_shift_track(self):
        for t in self.both('FB_ShiftTrack'):
            item = lambda n: {'Present': n != 3, 'Id': n}
            for n in range(1, 5):
                pulse(t, Shift=True, NewItem=item(n), Stations=4)
            self.assertEqual([i['id'] for i in t.Items[:5]], [4, 3, 2, 1, 0])
            self.assertEqual(t.Count, 3)
            # Marked and moved in the same cycle: the part at station 4 leaves as rejected.
            out = pulse(t, Shift=True, MarkNg=True, NgStation=4, NewItem=item(5))
            self.assertEqual((out['OutValid'], out['OutItem']['id'], out['OutItem']['ng']), (True, 1, True))
            pulse(t, MarkNg=True, NgStation=3)
            self.assertFalse(t.Items[2]['ng'], '空工位不标记')
            pulse(t, MarkNg=True, NgStation=99)
            t(MarkNg=True, NgStation=2)
            t(NgStation=1)
            self.assertEqual([i['ng'] for i in t.Items[:2]], [False, True], '电平保持只标记一次')
            t(MarkNg=False)
            t(Stations=2)
            self.assertEqual((t.Count, [i['id'] for i in t.Items[:3]]), (2, [5, 4, 0]))
            t(Reset=True)
            self.assertEqual((t.Count, t.Items[0]['id']), (0, 0))

    def test_encoder_reject(self):
        for modulo in (0, 1000):
            for e in self.both('FB_EncoderReject'):
                position, fired, marks = 990, [], {5, 9, 30}
                wrap = lambda p: p % modulo if modulo else p
                e(Position=wrap(position), Modulo=modulo, Distance=200)
                for step in range(120):
                    position += 0 if 12 <= step < 20 else 7
                    e(Position=wrap(position), Mark=step in marks)
                    if step in marks:
                        fired.append([position, None])
                    if e.Trigger:
                        next(f for f in fired if f[1] is None)[1] = position
                self.assertEqual((e.Total, e.Pending), (3, 0))
                for start, end in fired:
                    self.assertTrue(200 <= end - start < 207, (start, end))
        for e in self.both('FB_EncoderReject'):
            e(Position=0, Distance=100)
            pulse(e, Mark=True)
            e(Position=60)
            e(Position=20)
            self.assertEqual(e.NextDistance, 80, '倒转加回行程')
            for _ in range(32):
                pulse(e, Mark=True)
            self.assertEqual((e.Pending, e.Overflow), (32, True))
            e(Reset=True)
            self.assertEqual((e.Pending, e.Overflow, e.NextDistance), (0, False, 0))
            pulse(e, Mark=True, Reset=False, Position=5, Modulo=1000)
            e(Position=995)
            self.assertEqual(e.NextDistance, 110, '倒转经过零点')
            e(Position=5)
            self.assertEqual(e.NextDistance, 100)

    def test_delay_line(self):
        for d in self.both('FB_DelayLine'):
            for n in range(500):
                d(Value=n, Samples=200)
                self.assertEqual((d.Out, d.Valid), (max(0, n - 200), n >= 200))
            for n, samples, want in ((500, 0, 500), (501, 3, 498), (502, -5, 502), (503, 999, 303)):
                self.assertEqual(d(Value=n, Samples=samples).Out, want)

    def test_ring_log(self):
        for r in self.both('FB_RingLog'):
            r(ReadBack=0)
            self.assertFalse(r.ReadValid)
            for n in range(3):
                pulse(r, Record=True, Value=n)
            r(Record=True)
            r()
            self.assertEqual((r.Count, r.Total), (4, 4), '电平保持只记录一次')
            r(Record=False, Reset=True)
            r(Reset=False)
            for n in range(300):
                pulse(r, Record=True, Value=n)
            self.assertEqual((r.Count, r.Total), (128, 300))
            for back, want in ((0, 299), (1, 298), (127, 172)):
                self.assertEqual((r(ReadBack=back).ReadValue, r.ReadValid), (want, True))
            for back in (-1, 128):
                self.assertFalse(r(ReadBack=back).ReadValid)

    def test_duplicate_check(self):
        for d in self.both('FB_DupCheck'):
            recent, rng = deque(maxlen=6), random.Random(3)
            for _ in range(300):
                code = rng.randint(1, 12)
                out = pulse(d, Check=True, Code=code, Depth=6)
                self.assertEqual((out['Done'], out['Duplicate']), (True, code in recent))
                self.assertEqual(out['PiecesAgo'], list(reversed(recent)).index(code) + 1 if code in recent else 0)
                if code not in recent:
                    recent.append(code)
                self.assertEqual(out['Count'], len(recent))
            d(Check=True, Code=77)
            self.assertFalse(d.Duplicate)
            d()
            self.assertEqual((d.Done, d.Duplicate, d.PiecesAgo), (False, False, 0), '电平保持只检查一次')
            pulse(d, Check=True)
            d(Reset=True)
            self.assertEqual((d.Duplicate, d.PiecesAgo, d.Count), (False, 0, 0))

    def test_find_and_sort(self):
        for f in self.both('FC_FindDint'):
            data = [5, 7, 7, 9]
            self.assertEqual([f(Values=data, Count=c, Target=t) for c, t in ((4, 7), (4, 9), (3, 9), (0, 5), (-3, 5), (999, 0))], [1, 3, -1, -1, -1, 4])
            self.assertEqual((f(Count=4, Target=5), f.Found), (0, True))
            self.assertEqual((f(Target=6), f.Found), (-1, False))
        for s in self.both('FC_SortReal'):
            rng = random.Random(1)
            for count in (0, 1, 2, 17, 32, 50, -1):
                for descending in (False, True):
                    data = [float(rng.randint(0, 9)) for _ in range(32)]
                    n = min(max(count, 0), 32)
                    self.assertEqual(s(Values=data, Count=count, Descending=descending), n)
                    order = sorted(range(n), key=lambda i: -data[i] if descending else data[i]) + list(range(n, 32))
                    self.assertEqual((s.Values, s.Order), ([data[i] for i in order], order))

    def test_statistics(self):
        for s in self.both('FB_Stats'):
            rng = random.Random(2)
            data = [rng.gauss(100, 0.5) for _ in range(300)]
            for v in data:
                pulse(s, Sample=True, Value=v, LowerLimit=98.5, UpperLimit=101.0)
            mean, dev = statistics.fmean(data), statistics.stdev(data)
            self.assertAlmostEqual(s.Mean, mean, 3)
            self.assertAlmostEqual(s.StdDev, dev, 3)
            self.assertAlmostEqual(s.Cpk, min(101 - mean, mean - 98.5) / 3 / dev, 2)
            self.assertEqual((s.Count, s.NgCount), (300, sum(not 98.5 <= v <= 101 for v in data)))
            s(LowerLimit=99.5, UpperLimit=105)
            self.assertAlmostEqual(s.Cpk, (mean - 99.5) / 3 / dev, 2)
            self.assertFalse(s(LowerLimit=0, UpperLimit=0).CpkValid)
            self.assertAlmostEqual(s.Smallest, min(data), 4)
            self.assertAlmostEqual(s.Largest, max(data), 4)
            s(Reset=True)
            pulse(s, Sample=True, Reset=False, Value=1)
            pulse(s, Sample=True, Value=1)
            self.assertEqual((s.Count, s.StdDev, s.CpkValid, s.Cpk), (2, 0, False, 0))

    def test_trend(self):
        for t in self.both('FB_Trend'):
            # 0.5 per 2 s sample is 15 per minute; the last value is 29.5, so 60 is 30.5 / 15 minutes away.
            for n in range(60):
                pulse(t, Sample=True, Value=n * 0.5, SampleTime=2, WindowSize=10, LimitValue=60)
                self.assertEqual(t.Valid, n >= 9)
            self.assertAlmostEqual(t.Slope, 15, 3)
            self.assertAlmostEqual(t.MinutesToLimit, 30.5 / 15, 3)
            pulse(t, Sample=True, Value=30, LimitValue=10)
            self.assertEqual((t.Approaching, t.MinutesToLimit), (False, 0))
            for n in range(12):
                pulse(t, Sample=True, Value=40 - n, WindowSize=5)
            self.assertAlmostEqual(t.Slope, -30, 3)
            self.assertAlmostEqual(t.MinutesToLimit, 19 / 30, 3)
            for _ in range(12):
                pulse(t, Sample=True, Value=5, SampleTime=2)
            self.assertEqual((t.Slope, t.Approaching, t.MinutesToLimit), (0, False, 0))
            pulse(t, Sample=True, Value=5, SampleTime=0)
            self.assertFalse(t.Valid)

    def test_takt_time(self):
        for t in self.both('FB_TaktTime'):
            for n in range(1, 1001):
                t(Part=n % 200 == 0)
            self.assertEqual(t.Count, 5)
            self.assertAlmostEqual(t.AvgTakt, 2.0, 4)
            self.assertAlmostEqual(t.PerHour, 1800, 1)
            for _ in range(100):
                t(Part=False, Running=False)
            self.assertAlmostEqual(t.Elapsed, 0, 4)
            t(Part=True, Running=True, Reset=True)
            self.assertEqual((t.Count, t.PerHour), (0, 0))

    def test_kalman(self):
        for k in self.both('FB_Kalman'):
            rng, noisy, smooth = random.Random(4), [], []
            for n in range(600):
                value = 50 + rng.gauss(0, 1)
                k(Value=value)
                self.assertTrue(0 <= k.Gain <= 1)
                if n > 100:
                    noisy.append(value)
                    smooth.append(k.Out)
            self.assertLess(statistics.stdev(smooth), statistics.stdev(noisy) / 3)
            self.assertAlmostEqual(k.Out, 50, 0)
            k(Value=7, ProcessNoise=-1, MeasureNoise=-1)
            k(Reset=True)
            self.assertEqual(k(Value=8, Reset=False).Out, 8, '噪声都为 0 时直接跟随')

    def test_combination_weighing(self):
        for c in self.both('FB_ComboWeigh'):
            rng = random.Random(5)
            for hoppers, target, over, per_call in ((10, 100, 0, 64), (6, 60, 2, 7), (3, 500, 0, 1), (10, 1, 0, 1023)):
                weights = [rng.uniform(10, 30) for _ in range(10)]
                weights[1] = -5.0
                calls = 0
                c(Execute=True, Weights=weights, Hoppers=hoppers, Target=target, MaxOver=over, StepsPerCall=per_call)
                while c.Busy:
                    calls += 1
                    c(Execute=False, Weights=[99.0] * 10)
                    self.assertNotEqual(c.Busy, c.Done)
                self.assertEqual(calls + 1, -(-(2 ** hoppers - 1) // per_call))
                sums = [sum(p) for size in range(1, hoppers + 1)
                        for p in itertools.combinations([w for w in weights[:hoppers] if w > 0], size)]
                good = [s for s in sums if s >= target and (not over or s <= target + over)]
                self.assertEqual((c.Done, c.Found), (True, bool(good)))
                self.assertAlmostEqual(c.TotalWeight, min(good) if good else 0, 3)
                self.assertAlmostEqual(sum(w for w, on in zip(weights, c.Selected) if on), c.TotalWeight, 3)
                self.assertFalse(c.Selected[1])
                c(Execute=False)
            c(Execute=True, StepsPerCall=1)
            c(Reset=True)
            self.assertEqual((c.Busy, c.Done, c.Found, any(c.Selected)), (False, False, False, False))

    def test_pump_rotation(self):
        for p in self.both('FB_PumpRotate'):
            on = lambda: [n + 1 for n, r in enumerate(p.Run) if r]
            hours, ok = [50, 10, 30, 20, 0, 0, 0, 0], [True] * 4 + [False] * 4
            p(Demand=2, Available=ok, RunHours=hours)
            self.assertEqual((on(), p.Running), ([2], 1), '每次只增加一台')
            self.assertEqual(p().Run[3], True)
            self.assertEqual(on(), [2, 4])
            p(RunHours=[50, 90, 30, 80, 0, 0, 0, 0])
            self.assertEqual(on(), [2, 4], '运行时间变化不切换')
            pulse(p, Rotate=True)
            self.assertEqual(on(), [3, 4])
            p(Available=[True, True, False, True] + [False] * 4)
            self.assertEqual(on(), [1, 4], '故障泵由运行时间短的备用泵顶上')
            p(Demand=8, StageEnable=False)
            self.assertEqual((on(), p.Shortage), ([1, 4], True))
            p(Demand=1, StageEnable=True)
            self.assertEqual(on(), [1], '先停运行时间长的')
            pulse(p, Rotate=True)
            self.assertEqual(on(), [1], '备用泵时间更长时不轮换')
            p(Demand=0)
            self.assertEqual((on(), p.Running), ([], 0))

    def test_arbiter(self):
        for a in self.both('FB_Arbiter'):
            rng, request, held, wait = random.Random(6), [False] * 8, 0, [0] * 8
            for _ in range(3000):
                before = a.Owner
                for n in range(8):
                    if a.Grant[n]:
                        held += 1
                        if held > 3:
                            request[n], held = False, 0
                    elif not request[n]:
                        request[n] = rng.random() < 0.3
                a(Request=list(request))
                self.assertLessEqual(sum(a.Grant), 1)
                if before and a.Owner != before:
                    self.assertEqual(a.Owner, 0, '两方许可之间隔一个周期')
                self.assertEqual(a.Waiting, sum(request) - (a.Owner > 0))
                wait = [w + 1 if request[n] and not a.Grant[n] else 0 for n, w in enumerate(wait)]
                self.assertLess(max(wait), 8 * 7)
            a(Reset=True)
            self.assertEqual(a.Owner, 0)
            self.assertEqual(a(Reset=False, Enable=False, Request=[True] * 8).Owner, 0)

    def test_random(self):
        for r in self.both('FB_Random'):
            data = [r(Low=-5, High=5).Out for _ in range(4000)]
            self.assertTrue(all(-5 <= v <= 5 for v in data))
            self.assertAlmostEqual(statistics.fmean(data), 0, 0)
            self.assertAlmostEqual(statistics.pstdev(data), 10 / 12 ** 0.5, 1)
            self.assertEqual(r(Seed=7).state, 7 * 16807)
            r(Seed=2147483647)
            self.assertEqual(r.state, 16807)
        # Park and Miller's published check value for this generator.
        state = 1
        for _ in range(10000):
            state = state * 16807 % 2147483647
        self.assertEqual(state, 1043618065)
        for r in self.both('FB_Random'):
            for _ in range(10000):
                r()
            self.assertEqual(r.state, state)

    def test_checks_and_gray(self):
        text = list(b'123456789')
        for c in self.both('FC_Crc16Modbus'):
            self.assertEqual(c(Data=text, Length=9), 0x4B37)
            self.assertEqual(c(Data=[1, 3, 0, 0, 0, 10], Length=6), 0xCDC5)
            self.assertEqual((c(Length=0), c(Length=-1)), (0xFFFF, 0xFFFF))
            c(Data=[255] * 256, Length=999)
        for c in self.both('FC_Checksum'):
            self.assertEqual(c(Data=text, First=0, Length=9), 0x31)
            self.assertEqual((c.Sum8, c.Lrc), (sum(text) % 256, -sum(text) % 256))
            self.assertEqual(c(First=2, Length=2), text[2] ^ text[3])
            for length in (6, 7, 100, 32767):
                self.assertEqual((c(Data=[1] * 256, First=250, Length=length), c.Sum8), (0, 6))
            for first, length in ((-1, 5), (256, 5), (0, 0)):
                self.assertEqual((c(First=first, Length=length), c.Sum8, c.Lrc), (0, 0, 0))
        for g in self.both('FC_GrayToDint'):
            for bits in (1, 8, 12, 31):
                for n in {0, 1, 2 ** bits - 1, 2 ** bits // 3}:
                    self.assertEqual(g(Gray=n ^ n >> 1, Bits=bits), n)
            self.assertEqual(g(Gray=0xFFFFF000 | (1234 ^ 1234 >> 1), Bits=12), 1234, '高位状态位不影响')


if __name__ == '__main__':
    unittest.main()

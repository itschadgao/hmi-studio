"""Runs library blocks written in the common subset of SCL and structured text, for tests only.

It is stricter than a controller on purpose: integer overflow, an index outside its array, reading a
temporary variable before it is written and mixing integers with REAL all raise. AND / OR evaluate
both sides, as TIA Portal and CODESYS may do.
"""
import copy
import math
import re
import struct

from backend.fblib.parse import mask, parse_text

RANGES = {'INT': (-2**15, 2**15 - 1), 'DINT': (-2**31, 2**31 - 1), 'TIME': (-2**31, 2**31 - 1)}
WIDTHS = {'BYTE': 8, 'WORD': 16, 'DWORD': 32}
TOKEN = re.compile(r'\s*(16#[0-9A-Fa-f]+|\d+\.\d+|\d+|[A-Za-z_]\w*|:=|<=|>=|<>|\.\.|[-+*/()\[\].,;:<>=])')
UNSET = object()


class RunError(Exception):
    pass


class Bits(int):
    """BYTE, WORD and DWORD values: bit operations only, no arithmetic."""


class Exit(Exception):
    pass


def real(value):
    try:
        out = struct.unpack('f', struct.pack('f', value))[0]
    except OverflowError as error:
        raise RunError('REAL 溢出') from error
    if not math.isfinite(out):
        raise RunError('REAL 无效')
    return out


class Array:
    def __init__(self, low, items, type_):
        self.low, self.items, self.type = low, items, type_

    def at(self, index):
        if type(index) is not int or not 0 <= index - self.low < len(self.items):
            raise RunError(f'下标 {index} 超出 {self.low}..{self.low + len(self.items) - 1}')
        return index - self.low


class Runner:
    """One instance of a block. Call it with inputs; read outputs and statics as attributes of `v`."""

    def __init__(self, source, platform, types=()):
        blocks, failures = parse_text(source, platform)
        if failures or len(blocks) != 1:
            raise RunError(str(failures))
        self.block = blocks[0]
        self.types = {t.name.lower(): t for s in types for t in parse_text(s, platform)[0]}
        self.members = {m.name.lower(): m for m in self.block.interface}
        self.types_of = {k: m.type.replace('"', '') for k, m in self.members.items()}
        self.v = {k: self.initial(self.types_of[k], m.default) for k, m in self.members.items() if m.section != 'Temp'}
        code = mask(self.block.body)
        if platform == 'tia':
            code = re.sub(r'(?<!\w)#(?=[A-Za-z_])', '', code)
            code = re.sub(r'\bIN := |\bN := ', '', code)
        self.tokens, at = [], 0
        code = code.rstrip()
        while at < len(code):
            m = TOKEN.match(code, at)
            if not m:
                raise RunError('无法识别：' + code[at:at + 30])
            self.tokens.append(m[1])
            at = m.end()
        self.i = 0
        self.program = self.statements(set())
        if self.i != len(self.tokens):
            raise RunError('多余内容：' + self.tokens[self.i])
        self.result = None

    # ---- values

    def initial(self, type_, default=''):
        upper = type_.upper()
        if m := re.match(r'ARRAY\s*\[(-?\d+)\.\.(-?\d+)\]\s*OF\s+(\w+)$', upper):
            return Array(int(m[1]), [self.initial(m[3]) for _ in range(int(m[2]) - int(m[1]) + 1)], m[3])
        if upper == 'BOOL':
            return default.upper() == 'TRUE'
        if upper == 'REAL':
            return real(float(default or 0))
        if upper == 'TIME':
            m = re.fullmatch(r'T#(\d+)(MS|S)', default.upper() or 'T#0MS')
            return int(m[1]) * (1000 if m[2] == 'S' else 1)
        if upper in RANGES:
            return int(default or 0)
        if upper in WIDTHS:
            return Bits(0)
        udt = self.types[type_.lower()]
        return {m.name.lower(): self.initial(m.type, m.default) for m in udt.interface} | {'': type_.lower()}

    def convert(self, value, type_):
        upper = type_.upper()
        if isinstance(value, (Array, dict)):
            return copy.deepcopy(value)
        if upper == 'BOOL' and type(value) is bool:
            return value
        if upper == 'REAL' and type(value) is float:
            return real(value)
        if upper in RANGES and type(value) is int:
            low, high = RANGES[upper]
            if low <= value <= high:
                return value
            raise RunError(f'{upper} 溢出：{value}')
        if upper in WIDTHS and type(value) is Bits and value < 1 << WIDTHS[upper]:
            return value
        raise RunError(f'{value!r} 不能赋给 {type_}')

    def outside(self, value, type_):
        """A value handed over by a test: Python numbers and lists become block values."""
        upper = type_.upper()
        if m := re.match(r'ARRAY\s*\[(-?\d+)\.\.(-?\d+)\]\s*OF\s+(\w+)$', upper):
            out = self.initial(type_)
            for n, item in enumerate(value):
                out.items[n] = self.outside(item, m[3])
            return out
        if isinstance(value, dict):
            return self.initial(type_) | {k.lower(): v for k, v in value.items()}
        return self.convert(float(value) if upper == 'REAL' else Bits(value) if upper in WIDTHS else value, type_)

    def plain(self, name):
        value = self.v[name.lower()]
        return value.items if isinstance(value, Array) else value

    def __getattr__(self, name):
        if name.lower() in self.__dict__.get('members', {}):
            return self.plain(name)
        raise AttributeError(name)

    def __call__(self, **inputs):
        for name, value in inputs.items():
            if self.members[name.lower()].section not in ('Input', 'InOut'):
                raise RunError(name + ' 不是输入')
            self.v[name.lower()] = self.outside(value, self.types_of[name.lower()])
        for name, member in self.members.items():
            if member.section == 'Temp':
                value = self.initial(self.types_of[name])
                if isinstance(value, Array):
                    value.items = [UNSET] * len(value.items)
                    self.v[name] = value
                else:
                    self.v[name] = UNSET
            elif self.block.kind == 'FC' and member.section == 'Output':
                value = self.initial(self.types_of[name])
                if isinstance(value, Array):
                    value.items = [UNSET] * len(value.items)
                self.v[name] = value if isinstance(value, Array) else UNSET
        self.result = UNSET
        self.run(self.program)
        if self.block.kind == 'FC':
            left = [n for n, m in self.members.items() if m.section == 'Output'
                    and (self.v[n] is UNSET or isinstance(self.v[n], Array) and UNSET in self.v[n].items)]
            if self.result is UNSET or left:
                raise RunError(f'函数没有写全返回值或输出：{left}')
            return self.result
        return self

    # ---- parsing; statements become tuples, expressions become closures

    def peek(self):
        return self.tokens[self.i].upper() if self.i < len(self.tokens) else ''

    def take(self, expected=None):
        token = self.tokens[self.i]
        if expected and token.upper() != expected:
            raise RunError(f'应为 {expected}，实际 {token}（{" ".join(self.tokens[max(0, self.i - 8):self.i + 3])}）')
        self.i += 1
        return token

    def statements(self, stop):
        out = []
        while self.i < len(self.tokens) and self.peek() not in stop:
            word = self.peek()
            if word == 'IF':
                self.take()
                branches, other = [], []
                branches.append((self.expr(), self.take('THEN') and self.statements({'ELSIF', 'ELSE', 'END_IF'})))
                while self.peek() == 'ELSIF':
                    self.take()
                    branches.append((self.expr(), self.take('THEN') and self.statements({'ELSIF', 'ELSE', 'END_IF'})))
                if self.peek() == 'ELSE':
                    self.take()
                    other = self.statements({'END_IF'})
                self.take('END_IF')
                out.append(('if', branches, other))
            elif word == 'FOR':
                self.take()
                name = self.take().lower()
                self.take(':=')
                first = self.expr()
                self.take('TO')
                last, by = self.expr(), None
                if self.peek() == 'BY':
                    self.take()
                    by = self.expr()
                self.take('DO')
                out.append(('for', name, first, last, by, self.statements({'END_FOR'})))
                self.take('END_FOR')
            elif word == 'WHILE':
                self.take()
                test = self.expr()
                self.take('DO')
                out.append(('while', test, self.statements({'END_WHILE'})))
                self.take('END_WHILE')
            elif word == 'EXIT':
                self.take()
                out.append(('exit',))
            else:
                path = self.path()
                self.take(':=')
                out.append(('set', path, self.expr()))
            self.take(';')
        return out

    def path(self):
        name, steps = self.take().lower(), []
        if name not in self.members and name != self.block.name.lower():
            raise RunError('没有声明 ' + name)
        while self.peek() in ('[', '.'):
            if self.take() == '[':
                steps.append(self.expr())
                self.take(']')
            else:
                steps.append(self.take().lower())
        return name, steps

    LEVELS = [('OR',), ('XOR',), ('AND',), ('=', '<>'), ('<', '>', '<=', '>='), ('+', '-'), ('*', '/', 'MOD')]

    def expr(self, level=0):
        if level == len(self.LEVELS):
            return self.unary()
        left = self.expr(level + 1)
        while self.peek() in self.LEVELS[level]:
            left = self.binary(self.take().upper(), left, self.expr(level + 1))
        return left

    def binary(self, op, a, b):
        def run():
            x, y = a(), b()
            if type(x) is not type(y):
                raise RunError(f'类型不同：{x!r} {op} {y!r}')
            if op in ('AND', 'OR', 'XOR'):
                if type(x) not in (bool, Bits):
                    raise RunError(f'{op} 不能用于 {x!r}')
                return type(x)(x & y if op == 'AND' else x | y if op == 'OR' else x ^ y)
            if op in ('=', '<>'):
                return (x == y) == (op == '=')
            if type(x) not in (int, float):
                raise RunError(f'{op} 不能用于 {x!r}')
            if op in ('<', '>', '<=', '>='):
                return {'<': x < y, '>': x > y, '<=': x <= y, '>=': x >= y}[op]
            if op in ('/', 'MOD') and y == 0:
                raise RunError('除数为 0')
            if type(x) is float:
                return real({'+': x + y, '-': x - y, '*': x * y}[op] if op != '/' else x / y)
            quotient = abs(x) // abs(y) * (1 if (x < 0) == (y < 0) else -1) if op in ('/', 'MOD') else 0
            out = {'+': x + y, '-': x - y, '*': x * y, '/': quotient, 'MOD': x - quotient * y}[op]
            return self.convert(out, 'DINT')
        return run

    def unary(self):
        word = self.peek()
        if word == 'NOT':
            self.take()
            inner = self.unary()

            def negate():
                value = inner()
                if type(value) is not bool:
                    raise RunError('NOT 只用于 BOOL')
                return not value
            return negate
        if word == '-':
            self.take()
            inner = self.unary()
            return lambda: -inner()
        if word == '(':
            self.take()
            inner = self.expr()
            self.take(')')
            return inner
        if word in ('TRUE', 'FALSE'):
            self.take()
            return lambda: word == 'TRUE'
        if word.startswith('16#'):
            self.take()
            return lambda: Bits(int(word[3:], 16))
        if word[0].isdigit():
            self.take()
            return (lambda: real(float(word))) if '.' in word else (lambda: int(word))
        if self.tokens[self.i + 1] == '(':
            return self.function()
        name, steps = self.path()
        return lambda: self.read(name, steps)

    def function(self):
        name = self.take().upper()
        self.take('(')
        args = [self.expr()]
        while self.peek() == ',':
            self.take()
            args.append(self.expr())
        self.take(')')

        def needs(value, kind):
            if type(value) is not kind:
                raise RunError(f'{name} 参数类型不符：{value!r}')
            return value

        def shift(value, count):
            # The result keeps the operand's width; the widest is enough here because assignment checks it.
            return Bits(needs(value, Bits) >> count) if name == 'SHR' else Bits((needs(value, Bits) << count) & 0xFFFFFFFF)
        table = {
            'SHR': shift, 'SHL': shift, 'SQRT': lambda a: real(math.sqrt(needs(a, float))),
            'INT_TO_REAL': lambda a: real(float(self.convert(a, 'INT'))), 'DINT_TO_REAL': lambda a: real(float(needs(a, int))),
            'TIME_TO_DINT': lambda a: needs(a, int), 'BYTE_TO_WORD': lambda a: needs(a, Bits),
            'BYTE_TO_INT': lambda a: int(needs(a, Bits)), 'INT_TO_BYTE': lambda a: self.convert(Bits(needs(a, int)), 'BYTE'),
            'DWORD_TO_DINT': lambda a: self.convert(int(needs(a, Bits)), 'DINT'),
        }
        if name not in table:
            raise RunError('测试解释器不支持 ' + name)
        return lambda: table[name](*[a() for a in args])

    # ---- running

    def read(self, name, steps):
        value = self.v[name]
        for step in steps:
            value = value[step] if isinstance(step, str) else value.items[value.at(step())]
        if value is UNSET:
            raise RunError(f'{name} 未赋值就读取')
        return value

    def write(self, name, steps, value):
        if name == self.block.name.lower() and name not in self.members:
            self.result = self.convert(value, self.block.return_type)
            return
        if self.members[name].section == 'Input':
            raise RunError('写入了输入 ' + name)
        type_ = self.types_of[name]
        if not steps:
            self.v[name] = self.convert(value, type_)
            return
        holder = self.read(name, steps[:-1])
        if isinstance(steps[-1], str):
            udt = self.types[holder['']]
            holder[steps[-1]] = self.convert(value, next(m.type for m in udt.interface if m.name.lower() == steps[-1]))
        else:
            holder.items[holder.at(steps[-1]())] = self.convert(value, holder.type)

    def run(self, program):
        for op, *args in program:
            if op == 'set':
                (name, steps), value = args
                self.write(name, steps, value())
            elif op == 'if':
                for test, body in args[0]:
                    if self.truth(test()):
                        self.run(body)
                        break
                else:
                    self.run(args[1])
            elif op == 'for':
                name, first, last, by, body = args
                index, end, step = first(), last(), by() if by else 1
                self.write(name, [], index)
                while index <= end if step > 0 else index >= end:
                    try:
                        self.run(body)
                    except Exit:
                        break
                    index += step
                    self.write(name, [], index)
            elif op == 'while':
                for _ in range(10000):
                    if not self.truth(args[0]()):
                        break
                    try:
                        self.run(args[1])
                    except Exit:
                        break
                else:
                    raise RunError('WHILE 没有结束')
            else:
                raise Exit

    @staticmethod
    def truth(value):
        if type(value) is not bool:
            raise RunError(f'条件不是 BOOL：{value!r}')
        return value

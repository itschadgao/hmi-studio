"""Read the variable table of an MCGS Pro project and the device channel each variable is connected to.

Loaded only in the native worker, which configures the vendor import paths. Read-only: nothing here writes a table back.
"""
import re
import struct

from .models import LONG_NAME, Variable

PARSE_ERRORS = (ValueError, UnicodeError, IndexError, struct.error)
TYPES = {1: 'switch', 2: 'number', 3: 'string'}
WIDE = b'\xff\xfe\xff'
# Channel type codes of the MCGS drivers: 16 bit signed / unsigned, 32 bit signed / unsigned, 32 bit float, one bit.
WIDTHS = {'WB': ('W', 'Int'), 'WUB': ('W', 'Word'), 'DB': ('D', 'DInt'), 'DUB': ('D', 'DWord'), 'DF': ('D', 'Real'),
          'BB': ('B', 'SInt'), 'BUB': ('B', 'Byte'), 'BT': ('', 'Bool'), None: ('', 'Bool')}
CODE = r'(WB|WUB|DB|DUB|DF|BB|BUB|BT)?0*(\d+)(?:\.(\d))?'
AREA = re.compile(r'([IQMV])' + CODE)
BLOCK = re.compile(r'DB(\d+):' + CODE)


def _record(f, blob, pos, count, alarm_bytes, alarm_tail):
    """One table record. Unlike the vendor codec, either member list of any record may hold names instead of IDs."""
    row = {}
    for key in ('name', 'note', 'unit'):
        row[key], pos = f.string(blob, pos)
    row['kind'] = f.u32(blob, pos)
    if row['kind'] not in (*TYPES, 0xffffffff):
        raise ValueError('Unsupported variable type')
    _, middle = f.string(blob, pos + 36)
    row['initial'], end = f.string(blob, middle + 28)
    row['id'] = f.u32(blob, end + 12)
    pos = end + 24
    for index in range(2):
        size = f.u32(blob, pos)
        pos += 4
        if size > max(count, 65535):
            raise ValueError('Invalid member list')
        if size and blob[pos:pos + 3] == WIDE:
            for _ in range(size):
                _, pos = f.string(blob, pos)
        else:
            pos += 4 * size
        if index == 0:
            enabled = f.u32(blob, pos)
            pos += 4
            if enabled not in (0, 1):
                raise ValueError('Invalid alarm flag')
            if enabled:
                alarms = f.u32(blob, pos)
                pos += 4
                if alarms > len(blob) // (alarm_bytes + 4):
                    raise ValueError('Invalid alarm count')
                for _ in range(alarms):
                    _, pos = f.string(blob, pos + alarm_bytes)
                    pos += alarm_tail
    _, pos = f.string(blob, pos)
    return row, pos


def table_rows(f, blob):
    """Every record of the table, or an error when no known layout reads it to its last byte."""
    try:
        return f.variables(blob)
    except PARSE_ERRORS as error:
        failure = error
    for alarm_bytes, alarm_tail in ((40, 0), (52, 4)):
        try:
            count, pos, rows = f.u32(blob, 8), 12, []
            if count > len(blob) // 60:
                raise ValueError('Invalid variable count')
            for _ in range(count):
                row, pos = _record(f, blob, pos, count, alarm_bytes, alarm_tail)
                rows.append(row)
            if pos != len(blob) or len({r['name'] for r in rows}) != count or len({r['id'] for r in rows}) != count:
                raise ValueError('Variable extent or identity differs')
            return rows
        except PARSE_ERRORS:
            continue
    raise ValueError(str(failure))


def plc_address(channel):
    """(address, PLC type) of a driver channel name. Siemens style areas become plain addresses, the rest stays as written."""
    text = re.sub(r'^(?:读写|只读|只写)', '', channel).strip()
    for pattern, block in ((BLOCK, True), (AREA, False)):
        match = pattern.fullmatch(text)
        if not match:
            continue
        head, code, number, bit = match.groups()
        width, kind = WIDTHS[code]
        if bool(bit) != (width == ''):
            continue
        tail = number + ('.' + bit if bit else '')
        return (f'DB{head}.DB{width or "X"}{tail}' if block else head + width + tail), kind
    return text, ''


def channels(f, data, names):
    """Variable name to channel name. The device window stores each channel's name directly before the variable's."""
    known = {name.casefold() for name in names}
    found = {}
    for row in (data.get('WndDevice') or {}).get('rows', []):
        try:
            blob = f.archive(row['lbObjects'])
        except (*PARSE_ERRORS, KeyError, TypeError):
            continue
        pos, before, ends = 0, '', -1
        while (start := blob.find(WIDE, pos)) >= 0:
            try:
                text, pos = f.string(blob, start)
            except PARSE_ERRORS:
                pos, before = start + 1, ''
                continue
            key = text.casefold()
            if start == ends and before and before != '通讯状态' and key in known and before.casefold() not in known:
                # A variable can have a read channel and a write channel; the one that is read describes it.
                if key not in found or found[key].startswith('只写'):
                    found[key] = before
            before, ends = text, pos
    return found


def read_variables(engine, data, valid=LONG_NAME.fullmatch):
    """(rows by variable name, variable views, skipped) for the names `valid` accepts."""
    rows = table_rows(engine.f, engine.f.archive(engine.system(data, 'ObjData')['lbContext']))
    linked = channels(engine.f, data, [row['name'] for row in rows])
    views, identities, skipped = {}, {}, []
    for row in rows:
        name, kind = str(row['name']), row['kind']
        reason = ''
        if kind not in TYPES:
            reason = '组对象，没有单独的值'
        elif not valid(name):
            reason = '名称含有不支持的字符或过长'
        elif name.casefold() in identities:
            reason = '名称重复（不区分大小写）'
        if not reason:
            address, plc_type = plc_address(linked.get(name.casefold(), ''))
            try:
                initial = row['initial'] if kind == 3 else float(row['initial'] or 0)
                if kind == 1:
                    initial = float(initial != 0)
                views[name] = Variable(id=f"v{row['id']}", name=name, type=TYPES[kind], initial=initial, note=row['note'][:240],
                                       address=address if len(address) <= 64 else '', plcType=plc_type)
                identities[name.casefold()] = row
                continue
            except ValueError:
                reason = '初始值无法读取'
        skipped.append({'name': name, 'reason': reason})
    return views, identities, skipped


def read_table(engine, data):
    engine.check_family(data)
    try:
        views, _, skipped = read_variables(engine, data)
    except PARSE_ERRORS as error:
        raise ValueError('这个工程的变量表格式暂时无法读取') from error
    return {'variables': [v.model_dump(exclude={'id'}) for v in views.values()], 'skipped': skipped}

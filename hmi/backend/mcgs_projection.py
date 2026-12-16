"""Read-only projection of pinned Pro archive codecs into the HMI scene model.

Loaded only in the native worker, which configures the vendor import paths.
The projection is never used to regenerate the original file.
"""
from collections import Counter
import hashlib
import re
import struct

from control_factory import ButtonArchive, InputRecord, LabelRecord, _common, record, unit_slot

from .models import NAME, Control, Page, Project, Variable
from .native_compat import page_resolution, panel_resolution

KINDS = {0x5002: 'line', 0x5004: 'rectangle', 0x5008: 'label', 0x5025: 'numeric-display', 0x5027: 'button'}
GEOMETRY = ['x', 'y', 'w', 'h']
ALIGNS = {0: 'left', 1: 'center', 2: 'right'}
PARSE_ERRORS = (ValueError, UnicodeError, IndexError, struct.error)


def rgb(value):
    return '#' + (value & 0xffffff).to_bytes(3, 'little').hex()


def variables(engine, data):
    try:
        rows = engine.f.variables(engine.f.archive(engine.system(data, 'ObjData')['lbContext']))
    except PARSE_ERRORS:
        return {}, {}, False
    types = {1: 'switch', 2: 'number', 3: 'string'}
    views = {}
    identities = {}
    for row in rows:
        name, kind = row['name'], row['kind']
        if kind not in types or not NAME.fullmatch(name) or name.casefold() in identities or len(views) >= 200:
            continue
        try:
            initial = row['initial'] if kind == 3 else float(row['initial'])
            v = Variable(id=f"v{row['id']}", name=name, type=types[kind], initial=initial, note=row['note'][:240])
        except ValueError:
            continue
        views[name] = v
        identities[name.casefold()] = row
    return views, identities, True


def project_control(control_id, kind, cm, view_vars, identities, dimensions):
    width, height = dimensions
    x, y, right, bottom = cm.rect
    if not (0 <= x <= right <= width and 0 <= y <= bottom <= height):
        return None, []
    w, h = max(2, right - x), max(2, bottom - y)
    if x + w > width or y + h > height:
        return None, []
    name = cm.name.value[:48] or '原生控件'
    geometry = GEOMETRY.copy() if w == right - x and h == bottom - y else []
    values = dict(id=control_id, kind=KINDS.get(kind, 'label'), name=name, x=x, y=y, w=w, h=h)
    if kind not in KINDS:
        return Control(**values, text=name), []

    fields = geometry
    projected = cm.project_without_animations()
    pen = struct.unpack_from('<I', cm.prefix, cm.pen_offset + 14)[0]
    brush = struct.unpack_from('<I', cm.prefix, cm.brush_offset + 6)[0]
    values.update(fill=rgb(brush), border=rgb(pen))
    if kind in (0x5002, 0x5004):
        return Control(**values), fields + (['border'] if kind == 0x5002 else ['fill', 'border'])
    parser = {0x5008: LabelRecord, 0x5025: InputRecord, 0x5027: ButtonArchive}[kind]
    result = parser.parse(projected)
    if result.to_bytes() != projected.payload:
        raise ValueError('Native control projection failed to round-trip')
    height = abs(struct.unpack_from('<i', result.font, 9)[0]) if len(result.font) >= 13 else 22
    values['fontSize'] = min(96, max(10, height))
    fields = fields + ['textColor', 'fontSize']
    if kind == 0x5008:
        values.update(text=result.caption[:500], textColor=rgb(result.colour), align=ALIGNS.get(result.style, 'center'))
        fields += ['text', 'align']
    elif kind == 0x5027:
        properties = result.metadata.properties
        values.update(text=result.caption.value[:500], textColor=rgb(result.caption_words[1]),
                      fill=rgb(properties.words[1]), border=rgb(properties.words[2]))
        fields += ['text', 'fill', 'border']
    else:
        row = identities.get(result.variable.casefold())
        if (result.variable not in view_vars or view_vars[result.variable].type == 'string' or not row or
                (result.variable_id, result.variable_type) != (row['id'], row['kind'])):
            raise ValueError('Input is not bound to a supported scalar variable')
        unit, offset, visible = unit_slot(result.appearance, 20)
        values.update(binding=result.variable, textColor=rgb(result.properties[0]),
                      fill=rgb(result.properties[1]), align=ALIGNS.get(result.properties[3], 'center'),
                      unit=unit[:24] if visible else '', decimals=min(6, struct.unpack_from('<I', result.appearance, offset+12)[0]))
        # Preview native input and display controls as read-only values. Original
        # input behavior, limit expressions and bindings stay in the .mcp file.
        fields += ['align']
    return Control(**values), fields


def inspect_project(engine, data):
    engine.check_family(data)
    view_vars, identities, variables_read = variables(engine, data)
    pages = []
    controls = {}
    page_map = {}
    hidden = 0
    conditional = 0
    skipped_pages = []
    used_names = set()
    native_pages = [row for row in data['WndUser']['rows'] if not row.get('iDeleteFlag')]
    ids = Counter(row['iID'] for row in native_pages)
    candidates = []
    for row in native_pages:
        try:
            raw = engine.f.archive(row['lbObjects'])
            header, records, trailer = engine.f.window(raw)
            if engine.f.pack_window(header, records, trailer) != raw or ids[row['iID']] != 1:
                raise ValueError('Window byte round-trip or identity check failed')
            candidates.append((row, records, page_resolution(trailer)))
        except PARSE_ERRORS:
            skipped_pages.append(row['strName'])
    if not candidates:
        raise ValueError('工程中没有可读取的 MCGS Pro 用户画面')

    try:
        dimensions = panel_resolution(data, engine)
    except PARSE_ERRORS:
        dimensions = None
    if not any(size == dimensions for _, _, size in candidates):
        dimensions = max((size for _, _, size in candidates), key=lambda size: size[0] * size[1])
    width, height = dimensions

    for row, records, size in candidates:
        native_id, native_name = row['iID'], row['strName']
        if size != dimensions or len(pages) >= 30:
            skipped_pages.append(native_name)
            continue
        name = re.sub(r'[^A-Za-z0-9_\u4e00-\u9fff]', '_', native_name)[:32]
        if not NAME.fullmatch(name) or name.casefold() in used_names:
            name = f'画面{len(pages)+1}'
            while name.casefold() in used_names:
                name += '_'
        used_names.add(name.casefold())
        page_id = f'p{len(pages)+1}'
        page_map[page_id] = native_id
        parsed = []
        for kind, payload in records:
            try:
                parsed.append(_common(record(kind, payload)))
            except PARSE_ERRORS:
                parsed.append(None)
        names = Counter(cm.name.value for cm in parsed if cm is not None)
        duplicate_names = any(n > 1 for n in names.values())
        page_controls = []
        for index, ((kind, payload), cm) in enumerate(zip(records, parsed)):
            if cm is None or len(page_controls) >= 300:
                hidden += 1
                continue
            control_id = f'{page_id}-c{index+1}'
            try:
                view, fields = project_control(control_id, kind, cm, view_vars, identities, dimensions)
            except PARSE_ERRORS:
                view, fields = project_control(control_id, 0, cm, view_vars, identities, dimensions)
            if view is None:
                hidden += 1
                continue
            if duplicate_names:
                fields = []
            if cm.animations:
                conditional += 1
            page_controls.append(view)
            controls[control_id] = {'kind': hex(kind), 'name': cm.name.value,
                                    'sha256': hashlib.sha256(payload).hexdigest(), 'fields': fields}
        pages.append(Page(id=page_id, name=name, controls=page_controls))
    project = Project(name='MCGS 工程', screen={'width': width, 'height': height},
                      variables=list(view_vars.values()), pages=pages)
    info = {'pages': page_map, 'controls': controls, 'hidden_controls': hidden,
            'animated_controls': conditional, 'skipped_pages': skipped_pages,
            'variables_read': variables_read,
            'editable_controls': sum(bool(item['fields']) for item in controls.values()),
            'native_controls': len(controls)+hidden}
    return {'project': project.model_dump(), 'info': info}

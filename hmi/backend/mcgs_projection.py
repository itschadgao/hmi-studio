"""Read-only projection of pinned Pro archive codecs into the HMI scene model.

Loaded only in the native worker, which configures the vendor import paths.
The projection is never used to regenerate the original file.
"""
from collections import Counter
import hashlib
import re
import struct

from control_factory import ButtonArchive, GroupArchive, InputRecord, LabelRecord, _common, record, unit_slot
from mcs_window_archive import WindowSettings
from 原生界面样式 import MultiState

from .mcgs_variables import PARSE_ERRORS, read_variables
from .models import NAME, Control, Page, Project
from .native_compat import page_resolution, panel_resolution

LINE, RECTANGLE, ROUND, ELLIPSE, LABEL, PICTURE = 0x5002, 0x5004, 0x5005, 0x5006, 0x5008, 0x5009
INPUT, BUTTON, STATE_BUTTON, STATE_DISPLAY, RECORDS, GROUP = 0x5025, 0x5027, 0x5028, 0x502a, 0x5033, 0x503a
KINDS = {LINE: 'line', RECTANGLE: 'rectangle', ROUND: 'rectangle', ELLIPSE: 'rectangle', LABEL: 'label',
         INPUT: 'numeric-display', BUTTON: 'button'}
SHAPES = {ROUND: 'round', ELLIPSE: 'ellipse'}
HINTS = {PICTURE: '图片', RECORDS: '存盘数据浏览'}
GEOMETRY = ['x', 'y', 'w', 'h']
ALIGNS = {0: 'left', 1: 'center', 2: 'right'}
CONTROLS_PER_PAGE = 2000
PAGES = 200
# The project store accepts 1.9 MB; pages past this budget are reported as skipped instead of failing the import.
PROJECT_BYTES = 1_750_000


def rgb(value):
    return '#' + (value & 0xffffff).to_bytes(3, 'little').hex()


def variables(engine, data):
    """Views, native rows and whether the table was readable. A bound name may use any visible character."""
    try:
        return *read_variables(engine, data, lambda name: 1 <= len(name) <= 128 and name == name.strip() and name.isprintable())[:2], True
    except PARSE_ERRORS:
        return {}, {}, False


def placed(rect, dimensions, thickness=2):
    """The visible part of a native rectangle, and whether it equals the native one (only then can it be moved)."""
    width, height = dimensions
    left, right = sorted((rect[0], rect[2]))
    top, bottom = sorted((rect[1], rect[3]))
    if right < 0 or bottom < 0 or left >= width or top >= height:
        return None
    x, y = min(max(0, left), width - 2), min(max(0, top), height - 2)
    w = min(width - x, max(thickness, right - x))
    h = min(height - y, max(thickness, bottom - y))
    return (x, y, w, h), (x, y, x + w, y + h) == tuple(rect)


def fonts(result):
    height = abs(struct.unpack_from('<i', result, 9)[0]) if len(result) >= 13 else 22
    return min(96, max(10, height))


def placeholder(values, kind, name):
    """A native object without a view of its own: an outline that never covers what lies under it."""
    text = HINTS.get(kind) or (name if values['w'] >= 60 and values['h'] >= 20 else '')
    return Control(**{**values, 'kind': 'label'}, text=text, noFill=True, border='#9aa5b1', textColor='#6b7785', fontSize=12)


def has_picture(raw):
    """Whether a control shows a picture: mode 0x80 names one of the library, 2 embeds one, 3 is an empty legacy slot."""
    mode = struct.unpack_from('<I', raw)[0] if len(raw) >= 4 else 0
    return mode == 2 or mode == 0x80 and raw[4:] not in (b'\0', b'\xff\xfe\xff\0')


def behind(colour):
    """A neutral ground for text whose real ground is a picture that is not drawn, so the text stays readable."""
    red, green, blue = (int(colour[i:i + 2], 16) for i in (1, 3, 5))
    return '#6b7785' if 299 * red + 587 * green + 114 * blue > 140_000 else '#dfe4ea'


def state_control(values, cm):
    """First state of a multi-state button or lamp. Its picture is stored by reference and is not drawn."""
    state = MultiState.parse(cm.to_record())
    texts = state.texts[0] if state.texts else []
    pictures = any(state.images)
    solid = bool(state.fills) and state.fills[0][0] == 0 and not pictures
    caption = next((child for child in texts if child.caption.value), None)
    look = {'fill': rgb(state.fills[0][1])} if solid else {'noFill': True}
    if caption:
        look.update(text=caption.caption.value[:500], textColor=rgb(struct.unpack_from('<I', caption.tail)[0]),
                    fontSize=fonts(caption.font))
        if pictures:
            look.pop('noFill')
            look['fill'] = behind(look['textColor'])
    return Control(**{**values, 'kind': 'label'}, border='#9aa5b1', **look)


def project_control(control_id, kind, cm, view_vars, identities, dimensions, rect=None):
    pen_width = struct.unpack_from('<I', cm.prefix, cm.pen_offset + 6)[0]
    spot = placed(rect or cm.rect, dimensions, max(2, min(pen_width, 32)) if kind == LINE else 2)
    if spot is None:
        return None, []
    (x, y, w, h), exact = spot
    name = cm.name.value[:48] or '原生控件'
    values = dict(id=control_id, kind=KINDS.get(kind, 'label'), name=name, x=x, y=y, w=w, h=h)
    if kind in (STATE_BUTTON, STATE_DISPLAY):
        return state_control(values, cm), []
    if kind not in KINDS:
        return placeholder(values, kind, name), []

    fields = GEOMETRY.copy() if exact else []
    projected = cm.project_without_animations()
    # A leading WORD of 0 means the object has no pen or brush; its colour is then leftover memory.
    border = struct.unpack_from('<H', cm.prefix, cm.pen_offset)[0] != 0
    fill = struct.unpack_from('<H', cm.prefix, cm.brush_offset)[0] != 0
    pen = struct.unpack_from('<I', cm.prefix, cm.pen_offset + 14)[0]
    brush = struct.unpack_from('<I', cm.prefix, cm.brush_offset + 6)[0]
    if kind == LINE:
        colour = rgb(pen)
        return Control(**values, fill=colour, border=colour), fields + ['border']
    drawn = {**({'fill': rgb(brush)} if fill else {'noFill': True}), **({'border': rgb(pen)} if border else {'noBorder': True})}
    editable = [key for key in ('fill', 'border') if key in drawn]
    if kind in (ROUND, ELLIPSE):
        return Control(**values, **drawn, shape=SHAPES[kind]), []
    if kind == RECTANGLE:
        return Control(**values, **drawn), fields + editable
    parser = {LABEL: LabelRecord, INPUT: InputRecord, BUTTON: ButtonArchive}[kind]
    result = parser.parse(projected)
    if result.to_bytes() != projected.payload:
        raise ValueError('Native control projection failed to round-trip')
    values.update(drawn, fontSize=fonts(result.font))
    fields = fields + ['textColor', 'fontSize']
    if kind == LABEL:
        values.update(text=result.caption[:500], textColor=rgb(result.colour), align=ALIGNS.get(result.style, 'center'))
        fields += ['text', 'align']
    elif kind == BUTTON:
        words = result.metadata.properties.words
        values.update(text=result.caption.value[:500], textColor=rgb(result.caption_words[1]))
        for key in ('fill', 'border', 'noFill', 'noBorder'):
            values.pop(key, None)
        # Words 8 and 9 switch the released state's background and edge on.
        for key, off, colour, enabled in (('fill', 'noFill', words[1], words[8]), ('border', 'noBorder', words[2], words[9])):
            if enabled:
                values[key] = rgb(colour)
                fields.append(key)
            else:
                values[off] = True
        if 'noFill' in values and has_picture(result.picture):
            del values['noFill']
            values['fill'] = behind(values['textColor'])
        fields.append('text')
    else:
        row = identities.get(result.variable.casefold())
        if (result.variable not in view_vars or view_vars[result.variable].type == 'string' or not row or
                (result.variable_id, result.variable_type) != (row['id'], row['kind'])):
            raise ValueError('Input is not bound to a supported scalar variable')
        unit, offset, visible = unit_slot(result.appearance, 20)
        values.pop('noFill', None)
        values.update(binding=result.variable, textColor=rgb(result.properties[0]),
                      fill=rgb(result.properties[1]), align=ALIGNS.get(result.properties[3], 'center'),
                      unit=unit[:24] if visible else '', decimals=min(6, struct.unpack_from('<I', result.appearance, offset+12)[0]))
        # Preview native input and display controls as read-only values. Original
        # input behavior, limit expressions and bindings stay in the .mcp file.
        fields += ['align']
    return Control(**values), fields


def group_children(value, rect):
    """Children of a group with their rectangles on the page. They are stored in ten-thousandths of the group."""
    left, top, right, bottom = rect
    for child in GroupArchive.parse(value).children:
        cm = _common(record(child.type_id, child.payload))
        a, b, c, d = cm.rect
        yield child, cm, (round(left + (right - left) * a / 10000), round(top + (bottom - top) * b / 10000),
                          round(left + (right - left) * c / 10000), round(top + (bottom - top) * d / 10000))


def views(control_id, kind, payload, cm, view_vars, identities, dimensions, rect=None, depth=0):
    """(view, editable fields, kind, payload, name) of one native object, with a group opened into its parts."""
    if kind == GROUP and depth < 8:
        try:
            parts = list(group_children(record(kind, payload), rect or cm.rect))
        except PARSE_ERRORS:
            parts = []
        if parts:
            found = []
            for index, (child, child_cm, child_rect) in enumerate(parts):
                found += views(f'{control_id}-{index+1}', child.type_id, child.payload, child_cm, view_vars, identities,
                               dimensions, child_rect, depth + 1)
            # Parts are shown for reference; only objects placed directly on the page can be written back.
            return [(view, [], *rest) for view, _, *rest in found]
    try:
        view, fields = project_control(control_id, kind, cm, view_vars, identities, dimensions, rect)
    except PARSE_ERRORS:
        view, fields = project_control(control_id, 0, cm, view_vars, identities, dimensions, rect)
    return [(view, fields, kind, payload, cm.name.value)]


def background(trailer):
    try:
        return {'background': rgb(WindowSettings.parse(trailer).field('background').value)}
    except PARSE_ERRORS:
        return {}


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
            candidates.append((row, records, page_resolution(trailer), background(trailer)))
        except PARSE_ERRORS:
            skipped_pages.append(row['strName'])
    if not candidates:
        raise ValueError('工程中没有可读取的 MCGS Pro 用户画面')

    try:
        dimensions = panel_resolution(data, engine)
    except PARSE_ERRORS:
        dimensions = None
    sizes = Counter(size for _, _, size, _ in candidates)
    if dimensions is None or dimensions not in sizes:
        # No window matches the panel: take the size most windows share, and of equals the largest.
        dimensions = max(sizes, key=lambda size: (sizes[size], size[0] * size[1]))
    width, height = dimensions
    used = sum(len(v.model_dump_json().encode('utf-8')) for v in view_vars.values())

    for row, records, size, look in candidates:
        native_id, native_name = row['iID'], row['strName']
        if len(pages) >= PAGES:
            skipped_pages.append(native_name)
            continue
        name = re.sub(r'[^A-Za-z0-9_\u4e00-\u9fff]', '_', native_name)[:32]
        if not NAME.fullmatch(name) or name.casefold() in used_names:
            name = f'画面{len(pages)+1}'
            while name.casefold() in used_names:
                name += '_'
        page_id = f'p{len(pages)+1}'
        parsed = []
        for kind, payload in records:
            try:
                parsed.append(_common(record(kind, payload)))
            except PARSE_ERRORS:
                parsed.append(None)
        names = Counter(cm.name.value for cm in parsed if cm is not None)
        duplicate_names = any(n > 1 for n in names.values())
        page_controls, found, missing, moving = [], {}, 0, 0
        for index, ((kind, payload), cm) in enumerate(zip(records, parsed)):
            if cm is None:
                missing += 1
                continue
            moving += bool(cm.animations)
            for view, fields, view_kind, source, label in views(f'{page_id}-c{index+1}', kind, payload, cm, view_vars, identities, size):
                if view is None or len(page_controls) >= CONTROLS_PER_PAGE:
                    missing += 1
                    continue
                page_controls.append(view)
                found[view.id] = {'kind': hex(view_kind), 'name': label, 'sha256': hashlib.sha256(source).hexdigest(),
                                  'fields': [] if duplicate_names else fields}
        page = Page(id=page_id, name=name, controls=page_controls, **look,
                    **({} if size == dimensions else {'screen': {'width': size[0], 'height': size[1]}}))
        weight = len(page.model_dump_json().encode('utf-8'))
        if pages and used + weight > PROJECT_BYTES:
            skipped_pages.append(native_name)
            continue
        used += weight
        used_names.add(name.casefold())
        page_map[page_id] = native_id
        controls.update(found)
        hidden += missing
        conditional += moving
        pages.append(page)
    project = Project(name='MCGS 工程', nativeSource='mcgs-pro', screen={'width': width, 'height': height},
                      variables=list(view_vars.values()), pages=pages)
    info = {'pages': page_map, 'controls': controls, 'hidden_controls': hidden,
            'animated_controls': conditional, 'skipped_pages': skipped_pages,
            'variables_read': variables_read, 'variables_linked': sum(bool(v.address) for v in view_vars.values()),
            'editable_controls': sum(bool(item['fields']) for item in controls.values()),
            'native_controls': len(controls)+hidden}
    return {'project': project.model_dump(), 'info': info}

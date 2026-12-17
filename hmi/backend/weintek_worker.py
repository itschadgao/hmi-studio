"""Isolated EasyBuilder Pro parser and writer. Accepts only the verified component."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.storage import atomic_json
from backend.weintek import WHEEL_SHA256, sha256

GEOMETRY = ['x', 'y', 'w', 'h']
ALIGNMENTS = {'left': 0, 'center': 1, 'right': 2}


def from_color(value):
    return '#' + bytes((value & 255, (value >> 8) & 255, (value >> 16) & 255)).hex()


def to_color(value):
    return int.from_bytes(bytes.fromhex(value[1:]), 'little')


def load_verified(path, sdk):
    before = path.read_bytes()
    document = sdk.EmtpDocument.load(path)
    if document.save() != before:
        raise ValueError('该工程无法通过完整字节回环，请保留原件并使用原厂软件处理')
    return document, before


def classify(obj, types):
    if isinstance(obj, types.CDrawObject) and obj.shape_type == types.DRAW_RECT and not obj.dyn_flags:
        if obj.base.shape_params != (0, 0, 0, 0) or not obj.base.fill_lock_flags & 1:
            return None
        color_fields = []
        if len(set(obj.base.state_colors)) == 1 and all(pattern[0] == 0 for pattern in obj.base.patterns):
            color_fields = ['fill', 'border']
        return 'rectangle', GEOMETRY + color_fields
    if (isinstance(obj, types.CPartObject) and obj.part_type == types.PART_TEXT
            and obj._raw_payload is None and not obj.is_wtk_object and not obj.use_label_lib
            and obj.base.state_count == 1 and len(obj.base.state_labels) == 1
            and not obj.fsize_overrides and not obj.align_overrides
            and len(obj.text) <= 500 and '\x00' not in obj.text):
        return 'label', GEOMETRY + ['text', 'textColor']
    return None


def inspect_project(document, mode, types):
    width, height = document.screen_resolution
    if not (2 <= width <= 4096 and 2 <= height <= 4096):
        raise ValueError(f'暂不支持 {width}×{height} 的威纶通工程')
    screen = {'width': width, 'height': height}
    windows = document.list_windows()
    if mode == 'template':
        if (len(document.ports) != 1 or document.ports[0].driver_id != 255
                or document.macros or document.eventlogs or document.datalogs
                or any(10 <= w.slot_index < 40 and (
                    w.slot_index != 10 or any(getattr(obj, 'part_type', None) != types.PART_WINDOW_BG
                                               for obj in w.all_objects)) for w in windows)):
            raise ValueError('请选择 EasyBuilder Pro 安装目录 project 中的官方空白模板')
        return {'project': {'screen': screen, 'pages': [{'id': 'w10', 'name': '主画面'}]},
                'info': {'controls': {}, 'editable_controls': 0, 'hidden_controls': 0,
                         'skipped_pages': [], 'native_controls': 0, 'variables_read': False}}

    pages, controls, skipped = [], {}, []
    native_count = hidden_count = 0
    for window in windows:
        slot = window.slot_index
        if slot < 10 or not window.has_body:
            continue
        if (window.width, window.height) != (width, height) or len(pages) >= 30:
            skipped.append(str(slot))
            continue
        title = re.sub(r'[^a-zA-Z0-9_\u4e00-\u9fff]', '_', window.title).strip('_')
        name = f'W{slot}_{title}'[:32] if title else f'W{slot}'
        page = {'id': f'w{slot}', 'name': name, 'background': '#edf2f7', 'controls': []}
        for layer_index, layer in enumerate(window.layers):
            for position, obj in enumerate(layer.objects):
                if getattr(obj, 'part_type', None) == types.PART_WINDOW_BG:
                    if obj.sub_modes[0] and obj.base.state_colors:
                        page['background'] = from_color(obj.base.state_colors[0][0])
                    continue
                native_count += 1
                classified = classify(obj, types)
                if not classified or len(page['controls']) >= 300:
                    hidden_count += 1
                    continue
                kind, fields = classified
                x, y, right, bottom = obj.rect
                if not (0 <= x <= right - 2 < right <= width and 0 <= y <= bottom - 2 < bottom <= height):
                    hidden_count += 1
                    continue
                ident = f'w{slot}-l{layer_index}-o{position}'
                control = {'id': ident, 'kind': kind, 'x': x, 'y': y, 'w': right - x, 'h': bottom - y}
                if kind == 'label':
                    label = obj.base.state_labels[0]
                    control.update(name='文字 ' + str(position + 1), text=label.text,
                                   textColor=from_color(label.text_color),
                                   fontSize=min(96, max(10, label.font_size)),
                                   align={0: 'left', 2: 'right'}.get(label.align, 'center'))
                else:
                    fill, border = obj.base.state_colors[0]
                    control.update(name='矩形 ' + str(position + 1), fill=from_color(fill), border=from_color(border))
                controls[ident] = {'kind': kind, 'name': control['name'], 'fields': fields,
                                   'window': slot, 'layer': layer_index, 'position': position}
                page['controls'].append(control)
        pages.append(page)
    if not pages:
        raise ValueError('该工程没有可显示的全尺寸威纶通窗口')
    return {'project': {'screen': screen, 'pages': pages},
            'info': {'controls': controls, 'editable_controls': len(controls),
                     'native_controls': native_count, 'hidden_controls': hidden_count,
                     'skipped_pages': skipped, 'variables_read': False}}


def object_list(document, target):
    return document.windows[target['window']].layers[target['layer']].objects


def edit_object(obj, target, values, types):
    classified = classify(obj, types)
    if not classified or classified[0] != target['kind']:
        raise ValueError('原工程控件与导入记录不符')
    if values.keys() - {'rect'} - set(classified[1]):
        raise ValueError('控件属性不在威纶通修改范围内')
    if 'rect' in values:
        obj.rect = tuple(values['rect'])
    if 'text' in values:
        obj.text = values['text']
    if 'textColor' in values:
        obj.base.state_labels[0].text_color = to_color(values['textColor'])
    if 'fill' in values or 'border' in values:
        fill, border = obj.base.state_colors[0]
        if 'fill' in values:
            fill = to_color(values['fill'])
        if 'border' in values:
            border = to_color(values['border'])
        obj.base.state_colors = [(fill, border)] * len(obj.base.state_colors)


def check_edits(reopened, original, edits):
    for edit in edits:
        target, values = edit['target'], edit['values']
        objects = object_list(reopened, target)
        obj = objects[target['position']]
        actual = {'rect': list(obj.rect)}
        if target['kind'] == 'label':
            actual.update(text=obj.text, textColor=from_color(obj.base.state_labels[0].text_color))
        else:
            fill, border = obj.base.state_colors[0]
            actual.update(fill=from_color(fill), border=from_color(border))
        if any(actual[key] != values[key] for key in actual.keys() & values.keys()):
            raise ValueError('威纶通控件回读与请求不一致')
        objects[target['position']] = object_list(original, target)[target['position']]
    if reopened.to_archive_stream() != original.to_archive_stream():
        raise ValueError('工程包含预期之外的变化，已停止导出')


# EBPro numeric data formats and address-tag data types (emtp_toolkit 1.0.6 codes).
NUMERIC_FORMAT = {'int16': 7, 'float': 10}
TAG_TYPE = {'bit': 0, 'int16': 3, 'float': 6}
STATUS_TEXT = ('● 已停止', '● 运行中')
STATUS_COLORS = ('#75839a', '#16855b')


def digits(c):
    """Integer digits wide enough for the control's range, as EBPro needs a fixed width."""
    widest = max(abs(int(c.get('minimum', 0))), abs(int(c.get('maximum', 100))), 1)
    return min(10, max(1, len(str(widest))))


def build_template(doc, project, sdk, addresses):
    builder = sdk.ProjectBuilder(doc)
    slots = {page['id']: 10 + i for i, page in enumerate(project['pages'])}
    builder.set_startup_window(10)
    for name, entry in addresses.items():
        builder.add_tag(name, entry['address'], data_type=TAG_TYPE[entry['format']], comment=entry.get('note', ''))
    for page in project['pages']:
        window = builder.window(slots[page['id']], page['name'], window_type='base',
                                bg_color=page['background'], reset=True)
        for c in page['controls']:
            x, y = c['x'], c['y']
            box = (x, y, x + c['w'], y + c['h'])
            kind = c['kind']
            text = dict(font_size=c['fontSize'], align=ALIGNMENTS[c['align']])
            if kind == 'rectangle':
                window.add_rect(box, fill_color=c['fill'], border_color=c['border'])
            elif kind == 'label':
                window.add_text(c['text'], box, text_color=c['textColor'], **text)
            elif kind == 'line':
                window.add_line(x, y, x + c['w'], y, color=c['border'], width=c['h'])
            elif kind in ('numeric-display', 'numeric-input'):
                entry = addresses[c['binding']]
                number = dict(data_format=NUMERIC_FORMAT[entry['format']], int_digits=digits(c),
                              frac_digits=c['decimals'] if entry['format'] == 'float' else 0,
                              font_size=c['fontSize'], text_color=c['textColor'], bg_color=c['fill'],
                              align=ALIGNMENTS[c['align']])
                if kind == 'numeric-input':
                    window.add_numeric_input(entry['address'], box, low_limit=c['minimum'],
                                             high_limit=c['maximum'], **number)
                else:
                    window.add_numeric_display(entry['address'], box, **number)
            elif kind == 'status':
                window.add_bit_lamp(addresses[c['binding']]['address'], box,
                                    off_text=STATUS_TEXT[0], on_text=STATUS_TEXT[1],
                                    off_color=c['fill'], on_color=c['fill'],
                                    state_text_colors=list(STATUS_COLORS), **text)
            elif kind == 'button' and c['action']['kind'] == 'navigate':
                window.add_function_key(box, target_window=slots[c['action']['pageId']], label=c['text'],
                                        text_color=c['textColor'], bg_color=c['fill'], **text)
                button = window.slot.all_objects[-1]
                button.set_colors(to_color(c['fill']), to_color(c['border']))
            elif kind == 'button' and c['action']['kind'] == 'set':
                entry = addresses[c['action']['variable']]
                value = c['action']['value']
                if entry['format'] == 'bit':
                    # Style 1 = Set ON, 2 = Set OFF: a one-shot assignment, like the canvas button.
                    window.add_bit_switch(entry['address'], box, style=1 if value else 2,
                                          off_text=c['text'], on_text=c['text'],
                                          off_color=c['fill'], on_color=c['fill'],
                                          text_color=c['textColor'], **text)
                else:
                    window.add_word_set(entry['address'], box, value=float(value), mode=1, label=c['text'],
                                        bg_color=c['fill'], text_color=c['textColor'], **text)
            else:
                raise ValueError('威纶通模板不支持该控件')
    return slots


def export_project(source, request, output, sdk, types):
    spec = json.loads(request.read_text(encoding='utf-8'))
    if sha256(source) != spec['source_sha256']:
        raise ValueError('威纶通原工程备份校验失败')
    original, source_bytes = load_verified(source, sdk)
    document = sdk.EmtpDocument.load(source)
    importing = spec['mode'] == 'import'
    if importing:
        for edit in spec['edits']:
            target = edit['target']
            obj = object_list(document, target)[target['position']]
            edit_object(obj, target, edit['values'], types)
    else:
        inspect_project(document, 'template', types)
        addresses = spec.get('addresses', {})
        slots = build_template(document, spec['project'], sdk, addresses)
    written = document.save()
    if output.exists():
        raise ValueError('导出目标已存在，请新建导出任务')
    pending = output.with_name('verify' + output.suffix)
    try:
        with pending.open('xb') as stream:
            stream.write(written)
        reopened, _ = load_verified(pending, sdk)
        if importing:
            check_edits(reopened, original, spec['edits'])
        else:
            for page in spec['project']['pages']:
                win = reopened.get_window(slots[page['id']])
                if not win or win.title != page['name'] or len(win.all_objects) != 1 + len(page['controls']):
                    raise ValueError('威纶通生成窗口和控件数回读不一致')
            tags = {tag.tag_name: tag for tag in reopened.tags}
            if any(name not in tags for name in addresses):
                raise ValueError('威纶通地址标签回读不一致')
        if source_bytes != source.read_bytes():
            raise ValueError('导出期间原工程备份发生变化')
        pending.rename(output)
    finally:
        pending.unlink(missing_ok=True)
    return {'byte_roundtrip': True, 'source_unchanged': True, 'verified_changes': True,
            'extension': output.suffix, 'platform': 'weintek', 'host_validation': 'pending',
            'pages': len(spec['project']['pages']) if not importing else spec['projected_pages'],
            'native_controls': sum(len(page['controls']) for page in spec['project']['pages']) if not importing else None,
            'import_mode': importing, 'changed_controls': len(spec.get('edits', [])),
            'addresses': {} if importing else {name: entry['address'] for name, entry in addresses.items()},
            'sha256': hashlib.sha256(written).hexdigest()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('wheel', type=Path)
    parser.add_argument('operation', choices=['inspect', 'export'])
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('extra')
    args = parser.parse_args()
    try:
        if sha256(args.wheel) != WHEEL_SHA256:
            raise ValueError('威纶通离线组件 SHA-256 校验失败')
        sys.path.insert(0, str(args.wheel))
        import emtp_toolkit as sdk
        from emtp_toolkit import objects as types
        if args.operation == 'inspect':
            document, _ = load_verified(args.source, sdk)
            atomic_json(args.destination, inspect_project(document, args.extra, types))
            receipt = {'ok': True}
        else:
            receipt = export_project(args.source, args.destination, Path(args.extra), sdk, types)
        print(json.dumps(receipt, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'error': f'EasyBuilder Pro：{exc}'}, ensure_ascii=False))
        raise SystemExit(1) from exc


if __name__ == '__main__':
    main()

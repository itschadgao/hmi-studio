"""Optional, version-pinned EasyBuilder Pro integration. The wheel lives in user data."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen
from uuid import uuid4

from .adapters import FLAGS
from .mcgs_import import sha256
from .models import Project
from .runtime import worker_command, worker_environment
from .storage import atomic_json, valid_id

SUFFIXES = {'.emtp', '.cmtp'}
WHEEL = 'emtp_toolkit-1.0.6-py3-none-any.whl'
WHEEL_SHA256 = 'fbfb22cefa0c49605a050135a7da828710041d1bcc7717b30ea822aa5dff9436'
WHEEL_URL = 'https://github.com/taozhejun/ebpro-hmi-toolkit/releases/download/v1.0.6/' + WHEEL
MAX_PROJECT_BYTES = 128 * 1024**2
GENERATED_TYPES = {'label', 'rectangle', 'line', 'button', 'numeric-display', 'numeric-input', 'status'}
# Local HMI registers for generated projects. System registers start at LB-9000 / LW-9000.
WORD_BASE, BIT_BASE, REGISTER_LIMIT = 100, 100, 9000


def wheel_path(root):
    return root / 'components' / WHEEL


def component_status(root):
    path = wheel_path(root)
    ready = path.is_file() and sha256(path) == WHEEL_SHA256
    return {'available': ready, 'version': '1.0.6',
            'reason': '' if ready else '请先下载威纶通离线组件 1.0.6。首次使用或组件升级后需要联网下载一次。'}


def install_component(root):
    path = wheel_path(root)
    if component_status(root)['available']:
        return component_status(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='weintek-', dir=path.parent) as temporary:
        staged = Path(temporary) / WHEEL
        try:
            with urlopen(WHEEL_URL, timeout=30) as response:
                data = response.read(4 * 1024**2)
        except OSError as exc:
            raise ValueError('下载威纶通离线组件失败，请检查与 GitHub 的连接后重试') from exc
        if hashlib.sha256(data).hexdigest() != WHEEL_SHA256:
            raise ValueError('威纶通组件 SHA-256 校验失败，下载文件未启用')
        staged.write_bytes(data)
        staged.replace(path)
    return component_status(root)


def run_worker(root, operation, *args):
    status = component_status(root)
    if not status['available']:
        raise ValueError(status['reason'])
    try:
        result = subprocess.run(worker_command('weintek', wheel_path(root), operation, *args),
                                stdin=subprocess.DEVNULL, capture_output=True, encoding='utf-8',
                                errors='replace', timeout=90, env=worker_environment(), **FLAGS)
    except subprocess.TimeoutExpired as exc:
        raise ValueError('EasyBuilder Pro 工程处理超时') from exc
    try:
        receipt = json.loads(result.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError) as exc:
        raise ValueError('威纶通离线组件运行失败：' + result.stderr[-500:]) from exc
    if result.returncode:
        raise ValueError(receipt.get('error', 'EasyBuilder Pro 工程处理失败'))
    return receipt


def import_folder(root, ident):
    return root / 'weintek-imports' / valid_id(ident)


def read_info(folder):
    try:
        return json.loads((folder / 'info.json').read_text(encoding='utf-8'))
    except FileNotFoundError as exc:
        raise ValueError('找不到威纶通工程关联，请重新导入原工程或模板') from exc


def inspect_template(source, component_root):
    source = Path(source)
    if not source.is_absolute() or source.suffix.lower() not in SUFFIXES or not source.is_file():
        raise ValueError('请选择官方空白 .emtp 或 .cmtp 模板')
    if source.stat().st_size > MAX_PROJECT_BYTES:
        raise ValueError('威纶通工程超过 128 MB')
    with tempfile.TemporaryDirectory(prefix='weintek-template-') as temporary:
        output = Path(temporary) / 'projection.json'
        run_worker(component_root, 'inspect', source, output, 'template')
        return json.loads(output.read_text(encoding='utf-8'))['project']['screen']


def local_addresses(project):
    """Assign every project variable a Local HMI register, in project order.

    Numbers take two words so a value shown with decimals can be a 32-bit float;
    the rest are 16-bit signed integers. Switches are LB bits.
    """
    floats = set()
    for page in project.pages:
        for c in page.controls:
            if c.kind in ('numeric-display', 'numeric-input') and c.decimals:
                floats.add(c.binding)
            if c.kind == 'button' and c.action.kind == 'set' and c.action.value != int(c.action.value):
                floats.add(c.action.variable)
    table, words, bits = {}, 0, 0
    for v in project.variables:
        # Keep the PLC address in the tag comment so the tag can be re-pointed to the PLC in EasyBuilder Pro.
        note = f'{v.note} [PLC {v.address}]'.strip() if v.address else v.note
        if v.type == 'switch':
            table[v.name] = {'address': f'LB-{BIT_BASE + bits}', 'format': 'bit', 'note': note}
            bits += 1
        elif v.type == 'number':
            table[v.name] = {'address': f'LW-{WORD_BASE + 2 * words}',
                             'format': 'float' if v.name in floats else 'int16', 'note': note}
            words += 1
    if BIT_BASE + bits > REGISTER_LIMIT or WORD_BASE + 2 * words > REGISTER_LIMIT:
        raise ValueError('变量数量超出威纶通本地寄存器的分配范围')
    return table


def validate_template_pages(project):
    variables = {v.name: v for v in project.variables}
    for v in project.variables:
        if v.type == 'string':
            raise ValueError(f'变量「{v.name}」：威纶通生成工程暂不支持字符串变量')
        if float(v.initial) != 0:
            raise ValueError(f'变量「{v.name}」：威纶通本地寄存器开机为 0，初始值请设为 0，'
                             '或在 EasyBuilder Pro 中用开机宏赋值')
    for page in project.pages:
        for control in page.controls:
            where = f'{page.name} / {control.name}'
            if control.kind not in GENERATED_TYPES:
                raise ValueError(f'{where} 暂不支持生成该类威纶通控件')
            if '\x00' in control.text:
                raise ValueError('控件文字中不能包含 NUL 字符')
            if control.kind == 'line' and control.h > 20:
                raise ValueError('威纶通直线的线宽须在 2–20 像素之间')
            if control.kind == 'button':
                action = control.action
                if action.kind == 'none':
                    raise ValueError(f'{where} 需要配置页面跳转或赋值动作')
                if action.kind == 'set':
                    target = variables.get(action.variable)
                    if target is None:
                        raise ValueError(f'{where}：变量「{action.variable}」不存在')
                    if target.type == 'switch' and action.value not in (0, 1):
                        raise ValueError(f'{where}：开关变量只能赋值 0 或 1')
            if control.kind in ('numeric-display', 'numeric-input'):
                target = variables.get(control.binding)
                if target is None or target.type != 'number':
                    raise ValueError(f'{where} 需要绑定数值变量')
                if control.unit:
                    raise ValueError(f'{where}：威纶通数值控件不带单位，请删除单位并用文字控件标注')
            if control.kind == 'status':
                target = variables.get(control.binding)
                if target is None or target.type != 'switch':
                    raise ValueError(f'{where} 需要绑定开关变量')
    local_addresses(project)


def import_project(source, store, mode='import', *, component_root=None, settings=None):
    source = Path(source)
    extension = source.suffix.lower()
    if mode not in {'import', 'template'}:
        raise ValueError('无效的威纶通导入方式')
    if not source.is_absolute() or extension not in SUFFIXES or not source.is_file():
        raise ValueError('请选择 EasyBuilder Pro 的 .emtp 或 .cmtp 文件')
    if source.stat().st_size > MAX_PROJECT_BYTES:
        raise ValueError('威纶通工程超过 128 MB')
    parent = store.root / 'weintek-imports'
    parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='import-', dir=parent) as temporary:
        bundle = Path(temporary) / 'bundle'
        bundle.mkdir()
        backup = bundle / ('original' + extension)
        digest = sha256(source)
        shutil.copyfile(source, backup)
        if sha256(backup) != digest or sha256(source) != digest:
            raise ValueError('源工程在读取期间发生变化，请保存后重新导入')
        projection_path = bundle / 'projection.json'
        run_worker(component_root or store.root, 'inspect', backup, projection_path, mode)
        projection = json.loads(projection_path.read_text(encoding='utf-8'))
        name = source.stem[:80] if mode == 'import' else '新建威纶通工程'
        if mode == 'template' and settings:
            if settings.get('screen') != projection['project']['screen']:
                raise ValueError('模板分辨率已变更，请重新选择模板')
            if 'variables' in settings:
                projection['project']['variables'] = settings['variables']
            if 'pages' in settings:
                projection['project']['pages'] = settings['pages']
            else:
                projection['project']['pages'][0]['background'] = settings['background']
            projection['project']['design'] = settings['design']
            name = settings['name']
        project = Project.model_validate({**projection['project'], 'name': name,
                                          'id': uuid4().hex, 'revision': 1, 'nativeSource': 'weintek-ebpro'})
        if mode == 'template':
            validate_template_pages(project)
        if len(project.model_dump_json().encode('utf-8')) > 1_900_000:
            raise ValueError('可编辑画面数据超出 HMI Studio 的工程大小限制')
        info = {**projection['info'], 'filename': source.name, 'extension': extension,
                'source_sha256': digest, 'mode': mode}
        atomic_json(bundle / 'info.json', info)
        atomic_json(bundle / 'baseline.json', project.model_dump())
        projection_path.unlink()
        destination = import_folder(store.root, project.id)
        with store.lock:
            bundle.rename(destination)
            try:
                atomic_json(store.path_for(project.id, project.nativeSource), project.model_dump())
            except Exception:
                destination.rename(bundle)
                raise
    return {'project': project.model_dump(), 'info': info}


def change_spec(folder, project):
    info = read_info(folder)
    baseline = Project.model_validate_json((folder / 'baseline.json').read_text(encoding='utf-8'))
    if project.screen != baseline.screen:
        raise ValueError('当前威纶通工程保留原分辨率')
    original = folder / ('original' + info['extension'])
    if not original.is_file():
        raise ValueError('找不到原工程备份，请重新导入原工程或模板')
    spec = {'source_sha256': info['source_sha256'], 'mode': info['mode']}
    if info['mode'] == 'template':
        validate_template_pages(project)
        return {**spec, 'project': project.model_dump(), 'addresses': local_addresses(project)}
    if project.variables != baseline.variables:
        raise ValueError('已导入的威纶通工程保留原变量配置')
    if [p.id for p in project.pages] != [p.id for p in baseline.pages]:
        raise ValueError('已有威纶通工程暂不支持增删或重排页面')
    edits = []
    for before, after in zip(baseline.pages, project.pages):
        if before.name != after.name or before.background != after.background:
            raise ValueError('已有威纶通工程保留窗口名称和背景')
        if [c.id for c in before.controls] != [c.id for c in after.controls]:
            raise ValueError('已有威纶通工程暂不支持增删或重排已有控件')
        for old, new in zip(before.controls, after.controls):
            values = new.model_dump()
            changed = {key: values[key] for key, value in old.model_dump().items() if value != values[key]}
            if not changed:
                continue
            target = info['controls'][old.id]
            if not changed.keys() <= set(target['fields']):
                raise ValueError(f'{before.name} / {old.name} 包含暂不支持的改动')
            if '\x00' in new.text:
                raise ValueError('控件文字中不能包含 NUL 字符')
            if changed.keys() & {'x', 'y', 'w', 'h'}:
                changed['rect'] = [new.x, new.y, new.x + new.w, new.y + new.h]
            edits.append({'target': target, 'values': changed})
    return {**spec, 'edits': edits, 'projected_pages': len(project.pages)}


def export_project(root, project, directory, *, component_root=None):
    folder = import_folder(root, project.id)
    info = read_info(folder)
    spec = change_spec(folder, project)
    directory.mkdir(parents=True, exist_ok=False)
    request = directory / 'native-edits.json'
    atomic_json(request, spec)
    atomic_json(directory / 'source.hmi.json', project.model_dump())
    extension = info['extension']
    result = run_worker(component_root or root, 'export', folder / ('original' + extension),
                        request, directory / ('project' + extension))
    if not all(result.get(key) for key in ('byte_roundtrip', 'source_unchanged', 'verified_changes')):
        raise ValueError('威纶通副本校验失败')
    atomic_json(directory / 'validation.json', result)
    return result

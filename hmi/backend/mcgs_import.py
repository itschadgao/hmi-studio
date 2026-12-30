"""Persist an editable view together with the untouched Pro engineering file."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from uuid import uuid4

from .adapters import FLAGS, OfflineAdapter
from .compiler import color
from .models import Project
from .runtime import worker_command, worker_environment
from .storage import atomic_json, valid_id


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def worker(*args):
    environment = OfflineAdapter().probe()
    if not environment['available']:
        raise ValueError(environment['reason'])
    try:
        result = subprocess.run(worker_command('native', *args), stdin=subprocess.DEVNULL,
                                capture_output=True, encoding='utf-8', errors='replace', timeout=120,
                                env=worker_environment(MCGS_PWSH=environment['pwsh']), **FLAGS)
    except subprocess.TimeoutExpired as exc:
        raise ValueError('MCGS 工程处理超时，请检查工程大小或文件占用情况') from exc
    try:
        receipt = json.loads(result.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError) as exc:
        raise ValueError('MCGS 工程处理失败：' + result.stderr[-700:]) from exc
    if result.returncode:
        raise ValueError(receipt.get('error', 'MCGS 工程处理失败'))
    return receipt


def import_project(source, store):
    source = Path(source)
    if source.suffix.lower() != '.mcp' or not source.is_file():
        raise ValueError('请选择 MCGS Pro 的 .mcp 工程文件')
    if source.stat().st_size > 128 * 1024**2:
        raise ValueError('MCGS 工程超过 128 MB')
    folder = store.root / 'mcgs-imports'
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='import-', dir=folder) as temporary:
        stage = Path(temporary)
        bundle = stage / 'bundle'
        bundle.mkdir()
        copy = bundle / 'original.mcp'
        digest = sha256(source)
        shutil.copyfile(source, copy)
        if sha256(copy) != digest or sha256(source) != digest:
            raise ValueError('工程在读取期间发生变化，请保存并关闭 MCGS 工程后再导入')
        worker('--inspect-project', copy, bundle / 'projection.json')
        projected = json.loads((bundle / 'projection.json').read_text(encoding='utf-8'))
        project = Project.model_validate({**projected['project'], 'name': source.stem[:80],
                                          'id': uuid4().hex, 'revision': 1, 'nativeSource': 'mcgs-pro'})
        if len(project.model_dump_json().encode('utf-8')) > 1_900_000:
            raise ValueError('可编辑画面数据超出 HMI Studio 的工程大小限制')
        info = {**projected['info'], 'filename': source.name, 'source_sha256': digest}
        atomic_json(bundle / 'info.json', info)
        atomic_json(bundle / 'baseline.json', project.model_dump())
        (bundle / 'projection.json').unlink()
        with store.lock:
            bundle.rename(folder / project.id)
            atomic_json(store.projects / (project.id + '.json'), project.model_dump())
    return {'project': project.model_dump(), 'info': info}


def read_variables(source):
    """The variable table of a project file, with the device channel of each variable. Creates nothing."""
    source = Path(source)
    if source.suffix.lower() != '.mcp' or not source.is_file():
        raise ValueError('请选择 MCGS Pro 的 .mcp 工程文件')
    if source.stat().st_size > 128 * 1024**2:
        raise ValueError('MCGS 工程超过 128 MB')
    with tempfile.TemporaryDirectory(prefix='hmi-mcgs-variables-') as temporary:
        copy, output = Path(temporary) / 'original.mcp', Path(temporary) / 'variables.json'
        shutil.copyfile(source, copy)
        worker('--inspect-variables', copy, output)
        return {'filename': source.name, **json.loads(output.read_text(encoding='utf-8'))}


def import_folder(root, ident):
    return root / 'mcgs-imports' / valid_id(ident)


def read_info(folder):
    try:
        return json.loads((folder / 'info.json').read_text(encoding='utf-8'))
    except FileNotFoundError as exc:
        raise ValueError('找不到原工程导入记录，请从原 .mcp 文件重新导入') from exc


def change_spec(folder, project):
    info = read_info(folder)
    if not (folder / 'original.mcp').is_file():
        raise ValueError('找不到原工程备份，请从原 .mcp 文件重新导入')
    baseline = Project.model_validate_json((folder / 'baseline.json').read_text(encoding='utf-8'))
    reference = baseline.model_dump(exclude={'name', 'revision', 'pages'})
    if project.model_dump(exclude={'name', 'revision', 'pages'}) != reference:
        raise ValueError('导入工程只支持修改已有控件的指定属性，变量和原始工程关联须保留')
    if [page.id for page in project.pages] != [page.id for page in baseline.pages]:
        raise ValueError('导入工程暂不支持增删或重排页面')
    result = {'source_sha256': info['source_sha256'], 'pages': []}
    for before, after in zip(baseline.pages, project.pages):
        if before.name != after.name or before.background != after.background or before.screen != after.screen:
            raise ValueError('导入工程暂不支持修改窗口名称或背景属性')
        if [c.id for c in before.controls] != [c.id for c in after.controls]:
            raise ValueError('导入工程暂不支持增删或重排控件')
        changes = []
        for old, new in zip(before.controls, after.controls):
            new_values = new.model_dump()
            old_values = old.model_dump()
            # Optional drawing flags are left out when unset, so either side can hold a key the other lacks.
            changeset = {key for key in old_values.keys() | new_values.keys() if old_values.get(key) != new_values.get(key)}
            if not changeset:
                continue
            target = info['controls'][old.id]
            if not changeset <= set(target['fields']):
                raise ValueError(f'{before.name} / {old.name} 包含暂不支持的改动')
            edits = {}
            if changeset & {'x', 'y', 'w', 'h'}:
                edits['bounds'] = [new.x, new.y, new.x + new.w, new.y + new.h]
            for key, native in [('fill', 'fill'), ('border', 'border'), ('textColor', 'text_color')]:
                if key in changeset:
                    edits[native] = color(getattr(new, key))
            if 'text' in changeset:
                if '\0' in new.text:
                    raise ValueError('控件文字中不能包含 NUL 字符')
                edits['text'] = new.text
            if 'fontSize' in changeset:
                edits['font'] = {'height': new.fontSize}
            if 'align' in changeset:
                edits['alignment'] = new.align
            changes.append({'name': target['name'], 'sha256': target['sha256'], 'edits': edits})
        if changes:
            result['pages'].append({'id': info['pages'][before.id], 'controls': changes})
    return result


def export_project(root, project, directory):
    bundle = import_folder(root, project.id)
    changes = change_spec(bundle, project)
    directory.mkdir(parents=True, exist_ok=False)
    spec = directory / 'native-edits.json'
    atomic_json(spec, changes)
    atomic_json(directory / 'source.hmi.json', project.model_dump())
    result = worker('--edit-project', bundle / 'original.mcp', spec, directory / 'project.mcp')
    if result.get('status') != 'file_readback_passed' or not result.get('source_unchanged') or not result.get('byte_roundtrip'):
        raise ValueError('原工程副本校验失败')
    atomic_json(directory / 'validation.json', result)
    return result

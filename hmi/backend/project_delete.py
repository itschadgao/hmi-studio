"""Scoped project disposal. The recycle operation is injectable and receives one batch."""
import ctypes
import json
import os
from pathlib import Path
from .storage import valid_id
from .runtime import RESOURCE_ROOT


def recycle_paths(paths):
    if os.name != 'nt':
        raise OSError('仅支持 Windows 回收站')
    for path in paths:
        volume = Path(path).resolve().anchor
        if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(volume)) != 3:
            raise OSError('该磁盘不支持安全回收，请将工程移到本机固定磁盘')
    class Operation(ctypes.Structure):
        _fields_ = [('hwnd', ctypes.c_void_p), ('wFunc', ctypes.c_uint),
                    ('pFrom', ctypes.c_wchar_p), ('pTo', ctypes.c_wchar_p),
                    ('fFlags', ctypes.c_ushort), ('fAnyOperationsAborted', ctypes.c_int),
                    ('hNameMappings', ctypes.c_void_p), ('lpszProgressTitle', ctypes.c_wchar_p)]
    batch = '\0'.join(str(Path(path).resolve()) for path in paths) + '\0\0'
    operation = Operation(None, 3, batch, None, 0x40 | 0x10 | 0x04 | 0x400, 0, None, None)
    result = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(operation))
    if result or operation.fAnyOperationsAborted or any(Path(path).exists() for path in paths):
        raise OSError(f'回收站操作失败（{result}），文件可能正在使用')


def preflight(paths):
    """Open every descendant for delete access before invoking the shell."""
    if os.name != 'nt':
        return
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p, ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p]
    kernel.CreateFileW.restype = ctypes.c_void_p
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    handles = []
    try:
        for path in paths:
            for entry in [path, *(path.rglob('*') if path.is_dir() else [])]:
                handle = kernel.CreateFileW(str(entry), 0x10000, 7, None, 3, 0x02000000, None)
                if handle == ctypes.c_void_p(-1).value:
                    raise OSError(f'文件正在使用或无权删除：{entry.name}')
                handles.append(handle)
    finally:
        for handle in handles:
            kernel.CloseHandle(handle)


def project_paths(store, ident):
    valid_id(ident)
    root = store.root.resolve()
    vendor = (RESOURCE_ROOT / 'vendor').resolve()
    paths = [store.root / folder / (ident + '.json') for folder in ('projects', 'weintek-projects', 'ai-edits', 'live', 'intents')]
    paths += [store.root / folder / ident for folder in ('mcgs-imports', 'weintek-imports')]
    for meta in (store.root / 'jobs').glob('*.json'):
        item = json.loads(meta.read_text(encoding='utf-8'))
        if item.get('projectId') == ident:
            if item.get('status') in ('queued', 'running'):
                raise ValueError('工程正在导出，请等待完成后再删除')
            job = valid_id(item['id'])
            if meta.stem != job:
                raise ValueError('导出任务记录路径不匹配')
            paths.extend([meta, store.root / 'exports' / job])
    result = []
    for path in paths:
        resolved = path.resolve()
        if not resolved.is_relative_to(root) or resolved == root or resolved.is_relative_to(vendor):
            raise ValueError('工程文件路径越界，无法删除')
        if path.exists():
            for child in [path, *(path.rglob('*') if path.is_dir() else [])]:
                if child.is_symlink() or not child.resolve().is_relative_to(root):
                    raise ValueError('工程文件含越界链接，无法删除')
            result.append(path)
    return result


def dispose_project(store, ident, recycler=None, check=None):
    """Stage reversible same-volume renames, then recycle one recovery directory."""
    from uuid import uuid4
    from .storage import atomic_json
    paths = project_paths(store, ident)
    (check or preflight)(paths)
    recovery = store.root / ('已删除工程-' + ident + '-' + uuid4().hex)
    recovery.mkdir()
    moved = []
    try:
        atomic_json(recovery / '恢复路径.json', {
            '说明': '从回收站还原此文件夹后，将 contents 内文件按相同相对路径移回原文件夹。',
            '原文件夹': str(store.root.resolve()),
            '路径': [str(path.relative_to(store.root)) for path in paths]})
        for path in paths:
            destination = recovery / 'contents' / path.relative_to(store.root)
            destination.parent.mkdir(parents=True, exist_ok=True)
            path.rename(destination)
            moved.append((path, destination))
        (recycler or recycle_paths)([recovery])
    except Exception:
        failures = []
        for original, destination in reversed(moved):
            try:
                if destination.exists():
                    destination.rename(original)
                elif not original.exists():
                    failures.append(str(original))
            except OSError:
                failures.append(str(original))
        if failures:
            raise OSError('恢复未完成，请保留恢复目录并检查回收站：' + str(recovery))
        raise
    finally:
        if recovery.exists() and all(original.exists() for original, _ in moved):
            import shutil
            shutil.rmtree(recovery)


def clone_project(store, project):
    import hashlib
    import shutil
    from uuid import uuid4
    from . import mcgs_import, weintek
    from .models import Project
    from .storage import atomic_json
    if not project.nativeSource:
        return store.save(project.model_copy(update={'name': project.name + ' 副本'}, deep=True), create=True)
    adapter = weintek if project.nativeSource == 'weintek-ebpro' else mcgs_import
    source = adapter.import_folder(store.root, project.id)
    root = store.root.resolve()
    info = adapter.read_info(source)
    extension = info.get('extension', '.mcp')
    if extension not in ('.mcp', '.emtp', '.cmtp'):
        raise ValueError('原工程格式无法复制')
    names = ['original' + extension, 'info.json', 'baseline.json']
    for name in names:
        path = source / name
        if path.is_symlink() or not path.resolve().is_relative_to(root):
            raise ValueError('原工程文件路径越界')
    if hashlib.sha256((source / names[0]).read_bytes()).hexdigest() != info['source_sha256']:
        raise ValueError('原工程备份哈希校验失败')
    adapter.change_spec(source, project)
    clone = project.model_copy(update={'id': uuid4().hex, 'name': project.name + ' 副本', 'revision': 1}, deep=True)
    destination = adapter.import_folder(store.root, clone.id)
    staging = destination.with_name('.copy-' + clone.id)
    staging.mkdir()
    try:
        for name in names[:2]:
            shutil.copyfile(source / name, staging / name)
        baseline = Project.model_validate_json((source / 'baseline.json').read_text(encoding='utf-8'))
        baseline.id = clone.id
        atomic_json(staging / 'baseline.json', baseline.model_dump())
        adapter.change_spec(staging, clone)
        staging.rename(destination)
        atomic_json(store.path_for(clone.id, clone.nativeSource), clone.model_dump())
        return clone
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        shutil.rmtree(destination, ignore_errors=True)
        raise

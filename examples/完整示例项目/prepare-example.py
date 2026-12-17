"""Create a working copy of the complete packaging line sample.

Without arguments the copy gets its own data folder, so daily data is never touched.
With --workspace DIR only the workspace is copied, ready to be opened from the daily application.
"""

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

EXAMPLE = Path(__file__).resolve().parent
SOURCE = EXAMPLE.parent.parent
TEMPLATES = EXAMPLE / 'templates'
NAME = '智能包装线'
SUPPORT = '包装线售后示例'


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def replace(value, marks):
    """Fill the placeholders that stand for machine-dependent folders."""
    if isinstance(value, dict):
        return {key: replace(item, marks) for key, item in value.items()}
    if isinstance(value, list):
        return [replace(item, marks) for item in value]
    if isinstance(value, str):
        for mark, folder in marks.items():
            if value.startswith(mark):
                return str(Path(folder) / value[len(mark):].lstrip('/'))
    return value


def copy_workspace(destination, final, rules):
    shutil.copytree(TEMPLATES / 'workspace', destination)
    owned = destination / '.hmi-studio'
    marks = {'{{WORKSPACE}}': final, '{{RULES}}': rules}
    for file in (*owned.glob('plc-projects/*/project.json'), *owned.glob('plc-projects/*/work/*.points.json')):
        write_json(file, replace(read_json(file), marks))
    # The GLB's mtime is the scene revision. Copying or unpacking can change it without changing the model.
    line_file = owned / 'plc' / 'line.json'
    line = read_json(line_file)
    for station in line['plan']['stations']:
        scene = owned / 'plc' / 'vsims' / station['vsimId'] / 'scene.glb'
        station['sceneRevision'] = str(scene.stat().st_mtime_ns)
    write_json(line_file, line)
    return read_json(owned / 'workspace.json')


def pack_folder():
    """Return the local resource pack folder, or None where it is not available, as on installed copies."""
    config = SOURCE / 'scripts' / 'library-paths.json'
    if not config.is_file():
        return None
    folder = Path(read_json(config)['packs'])
    return folder if folder.is_dir() else None


def copy_support(data, final_data, workspace_id):
    project = read_json(TEMPLATES / 'support' / 'HMIStudio.support.json')
    folder = Path('support-projects') / SUPPORT
    write_json(data / folder / 'HMIStudio.support.json', project)
    target = data / 'support' / project['id']
    write_json(target / 'project.json', {**project, 'path': str(final_data / folder), 'registered': True})
    write_json(data / 'support-links' / f'{workspace_id}.json', {'workspaceId': workspace_id, 'supportId': project['id']})
    shutil.copyfile(TEMPLATES / 'support' / 'tickets.db', target / 'userdata.db')
    with closing(sqlite3.connect(target / 'userdata.db')) as store:
        packs = pack_folder()
        for key in ('pack.slots', 'pack.recent'):
            if packs is None:
                # Installers carry no manuals. Leave the slots empty instead of pointing at missing files.
                store.execute('DELETE FROM settings WHERE key = ?', (key,))
                continue
            row = store.execute('SELECT value FROM settings WHERE key = ?', (key,)).fetchone()
            if row:
                value = replace(json.loads(row[0]), {'{{PACKS}}': packs})
                store.execute('UPDATE settings SET value = ? WHERE key = ?', (json.dumps(value, ensure_ascii=False), key))
        store.commit()


def prepare():
    checkout_key = hashlib.sha256(os.path.normcase(str(SOURCE)).encode()).hexdigest()[:12]
    parent = SOURCE / 'tmp' / 'complete-example'
    if (SOURCE / 'hmi' / 'app-libs').is_dir():
        parent = Path(os.environ['LOCALAPPDATA']) / 'HMIStudio-Examples' / 'complete-example'
    runtime = parent / checkout_key
    if parent.resolve() != parent or runtime.resolve() != runtime:
        raise ValueError(f'示例运行目录不能指向其他位置。{parent}')
    if not runtime.exists():
        parent.mkdir(parents=True, exist_ok=True)
        # Publish the whole runtime together so a partial copy never becomes visible.
        with tempfile.TemporaryDirectory(prefix='.preparing-', dir=parent) as directory:
            staging = Path(directory)
            for name in ('data', 'local', 'scratch'):
                (staging / name).mkdir()
            final = runtime / 'workspaces' / NAME
            manifest = copy_workspace(staging / 'workspaces' / NAME, final, runtime / 'data' / 'plc' / 'rules')
            write_json(staging / 'data' / 'workspaces.json', {manifest['id']: {'name': manifest['name'], 'path': str(final)}})
            copy_support(staging / 'data', runtime / 'data', manifest['id'])
            try:
                staging.rename(runtime)
            except FileExistsError:
                pass  # Another launcher prepared this checkout while this one copied.
    if not (runtime / 'data' / 'workspaces.json').is_file():
        raise ValueError(f'示例运行目录不完整，请删除后重试。{runtime}')
    return runtime


def copy_to(folder):
    folder = Path(folder).resolve()
    target = folder / NAME
    if target.exists():
        raise ValueError(f'目标位置已有同名文件夹，没有改动。{target}')
    folder.mkdir(parents=True, exist_ok=True)
    data = Path(os.environ.get('HMI_STUDIO_DATA') or Path(os.environ['LOCALAPPDATA']) / 'HMIStudio')
    copy_workspace(target, target, data / 'plc' / 'rules')
    return target


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', metavar='DIR')
    options = parser.parse_args()
    try:
        result = {'workspace': str(copy_to(options.workspace))} if options.workspace else {'runRoot': str(prepare())}
    except ValueError as error:
        raise SystemExit(str(error)) from None
    print(json.dumps(result))

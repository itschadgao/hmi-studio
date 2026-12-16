"""Create a portable copy of the line simulation workspaces."""

import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path


EXAMPLE = Path(__file__).resolve().parent
SOURCE = EXAMPLE.parent.parent
TEMPLATES = EXAMPLE / 'templates'
WORKSPACES = ('包装生产线', '刚体夹取线')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def copy_workspace(name, staging, runtime):
    workspace = staging / 'workspaces' / name
    shutil.copytree(TEMPLATES / name, workspace)
    owned = workspace / '.hmi-studio'
    manifest = read_json(owned / 'workspace.json')
    plc = owned / 'plc'
    line_file = plc / 'line.json'
    line = read_json(line_file)
    # HMI Studio uses the GLB's mtime as its scene revision. An archive or a
    # different filesystem can change that timestamp without changing the GLB.
    for station in line['plan']['stations']:
        scene = plc / 'vsims' / station['vsimId'] / 'scene.glb'
        station['sceneRevision'] = str(scene.stat().st_mtime_ns)
    write_json(line_file, line)
    return manifest['id'], {'name': manifest['name'], 'path': str(runtime / 'workspaces' / name)}


def prepare():
    # If the checkout moves with tmp, create new workspaces at the new path.
    checkout_key = hashlib.sha256(os.path.normcase(str(SOURCE)).encode()).hexdigest()[:12]
    parent = SOURCE / 'tmp' / 'line-simulation-example'
    if (SOURCE / 'hmi' / 'app-libs').is_dir():
        parent = Path(os.environ['LOCALAPPDATA']) / 'HMIStudio-Examples' / 'line-simulation-example'
    runtime = parent / checkout_key
    if parent.resolve() != parent:
        raise ValueError(f'示例运行目录不能指向其他位置。{parent}')
    if not runtime.exists():
        parent.mkdir(parents=True, exist_ok=True)
        # Publish the whole runtime together so a partial copy never becomes
        # visible as an existing workspace.
        with tempfile.TemporaryDirectory(prefix='.preparing-', dir=parent) as directory:
            staging = Path(directory)
            for name in ('data', 'local', 'scratch'):
                (staging / name).mkdir()
            registrations = dict(copy_workspace(name, staging, runtime) for name in WORKSPACES)
            write_json(staging / 'data' / 'workspaces.json', registrations)
            try:
                staging.rename(runtime)
            except FileExistsError:
                # Another launcher prepared this checkout while this one copied.
                pass
    for directory in (runtime, *(runtime / name for name in ('data', 'local', 'scratch', 'workspaces'))):
        if directory.resolve() != directory or not directory.is_dir():
            raise ValueError(f'示例运行目录不可用。{directory}')
    index = runtime / 'data' / 'workspaces.json'
    if not index.is_file() or index.resolve() != index:
        raise ValueError(f'示例工作区登记不可用。{index}')
    return runtime


if __name__ == '__main__':
    print(json.dumps({'runRoot': str(prepare())}))

"""Select the libraries for the Windows installer, shared by the desktop and MCP."""
import os
from pathlib import Path
import sys


SCRIPT = Path(__file__).resolve()
HMI_HOME = SCRIPT.parents[1]
BUNDLED = HMI_HOME / 'app-libs'
REQUIREMENTS = BUNDLED / 'requirements.txt'
ABI = f'cp{sys.version_info.major}{sys.version_info.minor}'


def _plain_directory(path):
    import stat

    try:
        info = path.lstat()
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) and not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT


def _cache_root():
    local = os.environ.get('LOCALAPPDATA')
    if not local:
        return None
    local = Path(local)
    if local.is_absolute() and len(local.drive) == 2 and '..' not in local.parts and _plain_directory(local):
        return local / 'HMIStudio-Libraries'
    return None


def _requirements_id():
    from hashlib import sha256

    return sha256(REQUIREMENTS.read_bytes()).hexdigest()[:16]


def _children(path):
    try:
        return list(path.iterdir()) if _plain_directory(path) else []
    except OSError:
        return []


def _cached_libraries():
    import re

    root = _cache_root()
    if root is None or not _plain_directory(root):
        return
    prefix = _requirements_id() + '-'
    packages = sorted(_children(root / ABI), key=lambda path: (not path.name.startswith(prefix), path.name))
    for package in packages:
        if re.fullmatch(r'[0-9a-f]{16}-[0-9a-f]{16}', package.name) and _plain_directory(package):
            yield package
    # Up to 0.4.5 the installer kept one cache per release. Leave it in place for rollback.
    legacy = [path for path in _children(root) if re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', path.name)]
    for version in sorted(legacy, key=lambda path: tuple(map(int, path.name.split('.'))), reverse=True):
        candidate = version / ABI
        if _plain_directory(version) and _plain_directory(candidate):
            yield candidate


def _activate(libraries):
    sys.path.insert(0, str(libraries))
    if libraries == BUNDLED / ABI:
        # The bundled libraries are distributed with the application and include pywin32's bootstrap.
        import site

        site.addsitedir(str(libraries))
        return
    # MCP uses pywin32. Load its known layout without executing arbitrary cache .pth files.
    win32 = libraries / 'win32'
    for directory in (win32, win32 / 'lib', libraries / 'pythonwin'):
        if _plain_directory(directory):
            sys.path.insert(1, str(directory))
    dlls = libraries / 'pywin32_system32'
    if _plain_directory(dlls):
        sys._hmi_pywin32_dlls = os.add_dll_directory(str(dlls))


def _requirements_match(libraries):
    import re
    from importlib.metadata import distributions

    def normalize(name):
        return re.sub(r'[-_.]+', '-', name).lower()

    packages = distributions(path=[str(libraries)]) if libraries else distributions()
    versions = {}
    for package in packages:
        name = package.metadata.get('Name')
        if name:
            versions.setdefault(normalize(name), package.version)
    # The installer manifest contains direct requirements with numeric release versions.
    for line in REQUIREMENTS.read_text(encoding='utf-8-sig').splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        requirement = re.fullmatch(r'([a-zA-Z0-9_.-]+)(==|>=)([0-9]+(?:\.[0-9]+)*)', line)
        if not requirement:
            raise ValueError(f'Unsupported application requirement {line}')
        name, operator, required = requirement.groups()
        current = re.fullmatch(r'([0-9]+(?:\.[0-9]+)*)(\.post[0-9]+)?(?:\+[a-zA-Z0-9.]+)?', versions.get(normalize(name)) or '')
        if not current:
            return False
        actual = tuple(map(int, current[1].split('.')))
        minimum = tuple(map(int, required.split('.')))
        width = max(len(actual), len(minimum))
        actual += (0,) * (width - len(actual))
        minimum += (0,) * (width - len(minimum))
        if actual < minimum or operator == '==' and (actual != minimum or current[2]):
            return False
    return True


def _probe(libraries):
    import subprocess

    command = [sys.executable, '-E', '-B', str(SCRIPT), '--probe']
    if libraries is not None:
        command.append(str(libraries))
    try:
        result = subprocess.run(command, capture_output=True, timeout=12, creationflags=subprocess.CREATE_NO_WINDOW)
        return result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _compatible_python():
    import sysconfig

    return (sys.implementation.name == 'cpython' and sys.version_info.major == 3 and sys.version_info.minor >= 11
            and sysconfig.get_platform() == 'win-amd64' and not sysconfig.get_config_var('Py_GIL_DISABLED'))


def load_desktop_libraries():
    if not BUNDLED.is_dir() or not _compatible_python():
        return
    if hasattr(sys, '_hmi_library_probe'):
        if sys._hmi_library_probe is not None:
            _activate(sys._hmi_library_probe)
        return
    bundled = BUNDLED / ABI
    if bundled.is_dir():
        _activate(bundled)
        return
    for libraries in _cached_libraries():
        if _probe(libraries):
            _activate(libraries)
            return


def _check_imports(libraries):
    # Isolate a failed native load or incompatible dependency from the next candidate.
    sys._hmi_library_probe = libraries
    sys.path.insert(0, str(HMI_HOME))
    if not _requirements_match(libraries):
        return False
    from backend import entry, mcp_server
    import capstone
    import fastapi
    import httpx
    import openpyxl
    import pefile
    import uvicorn
    import xlrd
    from Crypto.Cipher import AES
    from pydantic import BaseModel, validate_call

    AES.new(bytes(16), AES.MODE_ECB).encrypt(bytes(16))
    return True


def _cache_target():
    from uuid import uuid4

    root = _cache_root()
    if root is None:
        raise OSError('Local application data is unavailable')
    parent = root / ABI
    for path in (root, parent):
        try:
            path.lstat()
        except FileNotFoundError:
            continue
        if not _plain_directory(path):
            raise OSError('Application library cache is not a plain directory')
    return parent / f'{_requirements_id()}-{uuid4().hex[:16]}'


def _main():
    import json

    if not _compatible_python():
        return 1
    action = sys.argv[1]
    if action == '--check':
        bundled = BUNDLED / ABI
        if bundled.is_dir():
            return 0 if _probe(bundled) else 1
        for libraries in _cached_libraries():
            if _probe(libraries):
                return 0
        return 0 if _probe(None) else 1
    if action == '--probe':
        libraries = Path(sys.argv[2]) if len(sys.argv) == 3 else None
        return 0 if _check_imports(libraries) else 1
    if action == '--cache-target':
        print(json.dumps(str(_cache_target())))
        return 0
    return 1


if __name__ == '__main__':
    raise SystemExit(_main())

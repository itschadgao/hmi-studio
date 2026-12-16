"""Copy only verified application dependencies from the build environment, never the interpreter."""
import base64
import hashlib
import sys
import sysconfig
import tomllib
from importlib.metadata import distribution
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = (ROOT / 'hmi' / '.venv' / 'Lib' / 'site-packages').resolve()
# Keep this list explicit. Do not include unrelated packages present on the developer's machine.
LIBRARIES = """
annotated-doc annotated-types anyio attrs capstone certifi cffi click colorama cryptography
et-xmlfile fastapi h11 httpcore httpcore2 httpx httpx2 idna jsonschema jsonschema-specifications
mcp mcp-types openpyxl opentelemetry-api pefile pycparser pycryptodome pydantic pydantic-core
pyjwt python-multipart pywin32 referencing rpds-py sse-starlette starlette truststore
typing-extensions typing-inspection uvicorn xlrd
""".split()


def stage(target):
    if sys.version_info[:2] != (3, 14) or sysconfig.get_platform() != 'win-amd64' or sysconfig.get_config_var('Py_GIL_DISABLED'):
        raise RuntimeError('Build the offline libraries with regular x64 CPython 3.14')
    if not target.is_relative_to((ROOT / 'tmp').resolve()) or target.name != 'app-libs':
        raise ValueError('Expected a new application library directory in tmp')
    dest = target / 'cp314'
    dest.mkdir(parents=True)
    project = tomllib.loads((ROOT / 'hmi' / 'pyproject.toml').read_text(encoding='utf-8-sig'))['project']
    requirements = project['dependencies'] + project['optional-dependencies']['native'] + ['pycryptodome==3.23.0', 'httpx>=0.28']
    (target / 'requirements.txt').write_text('\n'.join(requirements) + '\n', encoding='utf-8')
    versions = []
    for name in LIBRARIES:
        package = distribution(name)
        if Path(package.locate_file('')).resolve() != SOURCE or not package.files:
            raise ValueError(f'Unexpected package source for {name}')
        versions.append(f'{name}=={package.version}')
        for entry in package.files:
            if (entry.is_absolute() or '..' in entry.parts or entry.suffix.lower() in {'.pyc', '.exe', '.chm'}
                    or entry.name in {'direct_url.json', 'INSTALLER', 'REQUESTED', 'RECORD'}
                    or {'__pycache__', 'test', 'tests', 'demos', 'Demos', 'SelfTest'}.intersection(entry.parts)):
                continue
            source = Path(entry.locate()).resolve(strict=True)
            if not source.is_relative_to(SOURCE) or not entry.hash or entry.hash.mode != 'sha256':
                raise ValueError(f'Unverifiable library file {entry}')
            data = source.read_bytes()
            if base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b'=').decode() != entry.hash.value:
                raise ValueError(f'Library checksum mismatch for {entry}')
            path = dest / entry
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as output:
                output.write(data)
    (target / 'libraries.txt').write_text('\n'.join(versions) + '\n', encoding='utf-8')
    print(f'Staged {len(versions)} verified application libraries for CPython 3.14 x64')


if __name__ == '__main__':
    stage(Path(sys.argv[1]).resolve())

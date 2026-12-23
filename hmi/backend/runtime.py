"""Resource/data separation and one executable for every frozen worker mode."""
from pathlib import Path
import os,sys
VERSION='0.4.17'
FROZEN=bool(getattr(sys,'frozen',False))
RESOURCE_ROOT=Path(os.environ.get('HMI_STUDIO_RESOURCES',getattr(sys,'_MEIPASS',Path(__file__).resolve().parents[1]))).resolve()
DATA_ROOT=Path(os.environ.get('HMI_STUDIO_DATA',Path(os.environ.get('LOCALAPPDATA',Path.home()))/'HMIStudio' if FROZEN else RESOURCE_ROOT/'data')).resolve()
PORT=int(os.environ.get('HMI_STUDIO_PORT','8767'))

def worker_command(kind,*arguments):
    if kind not in {'native','bridge','weintek'}:raise ValueError('Unknown worker kind')
    if FROZEN:return [sys.executable,'--worker',kind,*map(str,arguments)]
    return [sys.executable,str(RESOURCE_ROOT/'backend'/f'{kind}_worker.py'),*map(str,arguments)]

def configure_output():
    for stream in (sys.stdin,sys.stdout,sys.stderr):
        if stream and hasattr(stream,'reconfigure'):stream.reconfigure(encoding='utf-8')

def worker_environment(**overrides):
    environment={**os.environ,'PYTHONUTF8':'1',**overrides}
    if FROZEN:environment['PYINSTALLER_RESET_ENVIRONMENT']='1'
    return environment

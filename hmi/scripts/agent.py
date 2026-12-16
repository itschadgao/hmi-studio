"""Source entry; installed users run HMIStudio-Agent.cmd."""
from pathlib import Path
import json,sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from backend.runtime import configure_output
from backend.agent_cli import main
if __name__=='__main__':
    configure_output()
    try:main()
    except Exception as e:print(json.dumps({'ok':False,'error':str(e)},ensure_ascii=False));raise SystemExit(1)

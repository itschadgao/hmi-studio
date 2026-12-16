"""Disable only completed exports containing the confirmed invalid one-arg call.

Run with the local backend stopped. Retain original projects, MCP files and a
copy of each old receipt. The original file readback result remains recorded.
"""
from pathlib import Path
import json
import re
import sys
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from backend.storage import atomic_json

if __name__=="__main__":
    count=0
    for path in (ROOT/"data/jobs").glob("*.json"):
        job=json.loads(path.read_text(encoding="utf-8"))
        if job.get("status")!="succeeded":continue
        spec_path=ROOT/"data/exports"/job["id"]/"native-spec.json"
        spec=json.loads(spec_path.read_text(encoding="utf-8"))
        sources=[c.get("release_source","") for p in spec.get("pages",[]) for c in p.get("controls",[])]
        if not any(re.search(r"!OpenSubWnd\([^,()]+\)",s) for s in sources):continue
        backup=ROOT/"data/native-open-debug/recalled-job-receipts"/path.name
        if not backup.exists():atomic_json(backup,job)
        job["status"]="failed"
        job["error"]="此旧版工程已停用：0.1.0 页面跳转脚本参数错误。请点击“生成新工程”，使用0.1.1重新导出。"
        job["recalled"]=True
        job["validation"]["host_validation"]="failed_known_navigation_call"
        atomic_json(path,job);count+=1
    print(f"Recalled {count} old exports; project data and original MCP files retained.")

"""Restore the pinned upstream bridge source; this does not attach to Pro."""
from concurrent.futures import ThreadPoolExecutor,as_completed
from pathlib import Path
import hashlib,json,urllib.request,urllib.parse

ROOT=Path(__file__).resolve().parents[1]
MANIFEST=ROOT/"native-vendor-manifest.json"
DEST=ROOT/"vendor/mcgs-engineering"

def digest(data):return hashlib.sha1(f"blob {len(data)}\0".encode()+data).hexdigest()

def restore(row,commit):
    rel=row["path"];target=DEST/rel
    candidates=[target]
    raw=None
    for path in candidates:
        if path.is_file():
            contents=path.read_bytes()
            for variant in (contents,contents.replace(b"\r\n",b"\n")):
                if digest(variant)==row["sha"]:raw=variant;break
        if raw is not None:break
    if raw is None:
        errors=[]
        for ref in (commit,"main"):
            try:
                url=f"https://raw.githubusercontent.com/SuperWater925/mcgs-engineering-skill/{ref}/"+urllib.parse.quote(rel)
                with urllib.request.urlopen(url,timeout=35) as response:raw=response.read()
                if digest(raw)!=row["sha"]:raise ValueError("Pinned source mismatch")
                break
            except Exception as e:errors.append(str(e));raw=None
        if raw is None:raise RuntimeError(f"{rel}: {errors}")
    target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(raw)
    return rel

if __name__=="__main__":
    manifest=json.loads(MANIFEST.read_text(encoding="utf-8"));failed=[]
    with ThreadPoolExecutor(max_workers=8) as pool:
        jobs={pool.submit(restore,row,manifest["commit"]):row["path"] for row in manifest["files"]}
        for i,future in enumerate(as_completed(jobs),1):
            try:future.result()
            except Exception as e:failed.append(str(e));print(str(e),flush=True)
            if i%50==0:print(f"{i}/{len(jobs)} verified",flush=True)
    if failed:raise SystemExit(1)
    print(f"Native bridge source ready: {len(jobs)} pinned files. No process attached.")

"""Restore the exact, MIT-licensed upstream offline engine recorded in the manifest."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import hashlib
import json
import shutil
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / "vendor-manifest.json").read_text(encoding="utf-8"))
TARGET = ROOT / "vendor/mcgs-engineering"

def blob_hash(data):
    return hashlib.sha1(f"blob {len(data)}\0".encode()+data).hexdigest()

def restore(row):
    path = row["path"]
    dest = TARGET / path
    data = None
    for candidate in (dest,):
        if candidate.is_file() and blob_hash(candidate.read_bytes()) == row["sha"]:
            data = candidate.read_bytes()
            break
    if data is None:
        errors = []
        for ref in (manifest["commit"], "main"):
            try:
                url = f"https://raw.githubusercontent.com/SuperWater925/mcgs-engineering-skill/{ref}/"+urllib.parse.quote(path)
                with urllib.request.urlopen(url,timeout=25) as response:
                    data = response.read()
                if blob_hash(data) != row["sha"]:
                    raise ValueError("Upstream content differs from pinned source")
                break
            except Exception as error:
                errors.append(str(error)); data = None
        if data is None:
            raise RuntimeError(f"Cannot restore {path}: {errors}")
    dest.parent.mkdir(parents=True,exist_ok=True)
    dest.write_bytes(data)
    return path

if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=6) as pool:
        for name in pool.map(restore,manifest["files"]):
            print(name,flush=True)
    print("Pinned upstream offline engine ready.")

"""One immutable native request per isolated upstream client process."""
from pathlib import Path
import hashlib,json,sys,uuid
if not __package__:sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from backend.runtime import RESOURCE_ROOT,configure_output
configure_output()

ROOT=RESOURCE_ROOT
CLIENT=ROOT/"vendor/mcgs-engineering/assets/pro-native-bridge/client"
sys.path.insert(0,str(CLIENT))

def main():
    connection=json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))
    value=json.loads(sys.stdin.buffer.read().decode("utf-8"))
    from native_delivery_config import configure
    scope=Path(connection["scope_file"])
    layout=configure(str(scope),connection["scope_sha256"])
    import edit_batch_client as batch
    request_id=value["request_id"]
    spec_path=layout.working_root/"hmi-live"/(request_id+".json")
    batch.write_new(spec_path,value["specification"])
    key="inspection" if value["mode"]=="inspect" else "specification"
    request={"op":"engineering-edit-inspect" if value["mode"]=="inspect" else "engineering-edit-batch","expected_project":connection["project"],key+"_file":str(spec_path),key+"_sha256":hashlib.sha256(spec_path.read_bytes()).hexdigest()}
    result=batch.submit(request,request_id,float(value.get("timeout",30)))
    print(json.dumps(result,ensure_ascii=False))

if __name__=="__main__":
    try:main()
    except Exception as e:
        unknown=type(e).__name__ in {"QueueTimeout","SubmissionError","TimeoutError"}
        print(json.dumps({"ok":False,"error":str(e),"hmi_result_unknown":unknown,"automatic_retry":False},ensure_ascii=False));raise SystemExit(1)

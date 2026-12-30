"""Isolated upstream execution; stdout is a single JSON receipt."""
from pathlib import Path
import json
import sys

if not __package__:sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from backend.runtime import RESOURCE_ROOT,VERSION,configure_output
configure_output()
ROOT=RESOURCE_ROOT
SCRIPTS=ROOT/"vendor/mcgs-engineering/assets/pro-3.5-cli/scripts"
sys.path.insert(0,str(SCRIPTS))
import mcgs_file as upstream
from backend.models import Screen
from backend.native_compat import normalize_created_buttons, page_resolution, panel_resolution, set_created_resolution

def inspect_import(source, output):
    from backend.mcgs_projection import inspect_project
    projection = inspect_project(upstream, upstream.read(source))
    output.write_text(json.dumps(projection, ensure_ascii=False), encoding='utf-8')
    return {'status': 'project_inspected'}


def inspect_variables(source, output):
    from backend.mcgs_variables import read_table
    output.write_text(json.dumps(read_table(upstream, upstream.read(source)), ensure_ascii=False), encoding='utf-8')
    return {'status': 'variables_inspected'}


def edit_import(source, spec_path, output):
    spec = json.loads(spec_path.read_text(encoding='utf-8'))
    receipt = upstream.write_project(output, spec, source)
    edited = {page['id'] for page in spec['pages']}
    observed = upstream.read(output)
    for row in observed['WndUser']['rows']:
        if row['iID'] in edited:
            raw = upstream.f.archive(row['lbObjects'])
            header, records, trailer = upstream.f.window(raw)
            if upstream.f.pack_window(header, records, trailer) != raw:
                raise ValueError('修改后的原生窗口未通过字节回环')
    receipt.update(byte_roundtrip=True, edited_pages=len(edited),
                   changed_controls=sum(len(page['controls']) for page in spec['pages']),
                   generator_version=VERSION, import_mode=True)
    return receipt


def main():
    mode = sys.argv[1]
    handler = {'--inspect-project': inspect_import, '--inspect-variables': inspect_variables, '--edit-project': edit_import}.get(mode)
    if handler:
        print(json.dumps(handler(*map(Path, sys.argv[2:])), ensure_ascii=False))
        return
    def stage(name):print('[native-worker] '+name,file=sys.stderr,flush=True)
    stage('input')
    spec_path,output=map(Path,sys.argv[1:3])
    spec=json.loads(spec_path.read_text(encoding="utf-8"))
    screen = Screen.model_validate(spec.pop("screen", {}))
    dimensions = (screen.width, screen.height)
    output=upstream.ensure_output(output)
    planned=upstream.create_data(spec)
    set_created_resolution(planned, upstream, *dimensions)
    stage('native-data-created')
    normalized=normalize_created_buttons(planned,upstream)
    upstream.db({"action":"create","path":str(output),"seed":planned})
    stage('database-created')
    actual=upstream.read(output)
    stage('database-readback')
    if upstream.canonical(actual)!=upstream.canonical(planned):
        raise ValueError("Output full-table readback mismatch; candidate is not accepted")
    if panel_resolution(actual, upstream) != dimensions:
        raise ValueError("导出的设备分辨率回读不一致")
    result={"status":"file_readback_passed","output":str(output),"sha256":upstream.sha(output),"source_unchanged":None,"tables_checked":len(actual),"physically_tested":False,"normalized_new_buttons":normalized,"generator_version":VERSION}
    observed=upstream.inspect_data(actual)
    for row in actual["WndUser"]["rows"]:
        raw=upstream.f.archive(row["lbObjects"])
        header,records,trailer=upstream.f.window(raw)
        if upstream.f.pack_window(header,records,trailer)!=raw:raise ValueError("Native window byte round-trip failed")
        if page_resolution(trailer) != dimensions:
            raise ValueError("导出的窗口分辨率回读不一致")
    result["screen"] = screen.model_dump()
    result.update(native_controls=sum(len(p["controls"]) for p in observed["pages"]),business_variables=len(spec["variables"]),pages=len(observed["pages"]),byte_roundtrip=True,provider="ACE",upstream_commit="f37d646bd3ed14dda8a0863162cbb452d2ea944a",host_validation="pending")
    print(json.dumps(result,ensure_ascii=False))

if __name__=="__main__":
    try:main()
    except Exception as e:
        print(json.dumps({"status":"failed","error":str(e)},ensure_ascii=False))
        raise SystemExit(1)

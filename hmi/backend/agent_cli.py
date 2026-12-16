"""Agent commands shared by source and the distributable executable."""
from pathlib import Path
import argparse,json,os,urllib.request,urllib.error
from .models import Project
from .compiler import compile_project
from .adapters import OfflineAdapter

def main(argv=None):
    parser=argparse.ArgumentParser(description='HMI Studio Agent')
    parser.add_argument('--server',default=os.environ.get('HMI_STUDIO_SERVER','http://127.0.0.1:'+os.environ.get('HMI_STUDIO_PORT','8767')))
    sub=parser.add_subparsers(dest='command',required=True);sub.add_parser('schema')
    pull=sub.add_parser('pull');pull.add_argument('project_id');pull.add_argument('--out',required=True,type=Path)
    push=sub.add_parser('push');push.add_argument('project',type=Path)
    state=sub.add_parser('status');state.add_argument('project_id')
    validate=sub.add_parser('validate');validate.add_argument('project',type=Path)
    export=sub.add_parser('export');export.add_argument('project',type=Path);export.add_argument('--out',required=True,type=Path)
    args=parser.parse_args(argv);base=args.server.rstrip('/')+'/api'
    if args.command=='schema':result=Project.model_json_schema()
    elif args.command in ('pull','status'):
        from .storage import valid_id
        ident=valid_id(args.project_id);url=base+'/projects/'+ident+('/live' if args.command=='status' else '')
        result=json.loads(urllib.request.urlopen(url,timeout=15).read())
        if args.command=='pull':args.out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    else:
        project=Project.model_validate_json(args.project.read_text(encoding='utf-8-sig'))
        if args.command=='push':
            from .storage import valid_id
            req=urllib.request.Request(base+'/projects/'+valid_id(project.id),data=project.model_dump_json().encode(),method='PUT',headers={'Content-Type':'application/json'})
            result=json.loads(urllib.request.urlopen(req,timeout=15).read())
        elif args.command=='validate':
            spec=compile_project(project);result={'ok':True,'pages':len(project.pages),'variables':len(project.variables),'native_controls':sum(len(p['controls']) for p in spec['pages'])}
        else:result=OfflineAdapter().export(project,args.out.resolve())
    print(json.dumps(result,ensure_ascii=False,indent=2))

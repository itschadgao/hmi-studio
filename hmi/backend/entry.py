"""Frozen executable dispatch; never treat the bootloader as a Python parser."""
import json,multiprocessing,os,socket,sys,threading
from pathlib import Path
from backend.desktop_lock import lock_data_directory

def main():
    for stream in (sys.stdin,sys.stdout,sys.stderr):
        if stream and hasattr(stream,'reconfigure'):stream.reconfigure(encoding='utf-8')
    args=sys.argv[1:]
    if args[:1]==['--mcp']:
        from backend.mcp_server import main as run
        run(args[1:]);return
    if args[:1]==['--worker']:
        print('[worker-dispatch] '+str(args[1:2]),file=sys.stderr,flush=True)
        if len(args)<2:raise ValueError('Worker kind required')
        kind=args[1];sys.argv=[sys.argv[0],*args[2:]]
        if kind=='native':
            from backend.native_worker import main as run
        elif kind=='weintek':
            from backend.weintek_worker import main as run
        elif kind=='bridge':
            from backend.bridge_worker import main as run
        else:raise ValueError('Unknown worker kind')
        run();return
    if args[:1]==['--agent']:
        from backend.agent_cli import main as run
        run(args[1:]);return
    if not args or args[0]!='--serve':raise ValueError('Use --serve, --worker, --agent or --mcp')
    import argparse
    parser=argparse.ArgumentParser();parser.add_argument('--serve',action='store_true');parser.add_argument('--port',type=int,default=int(os.environ.get('HMI_STUDIO_PORT','8767')));parser.add_argument('--data-dir',required=True);parser.add_argument('--instance',required=True);parser.add_argument('--control-file')
    options=parser.parse_args(args)
    private_desktop = bool(os.environ.get('HMI_STUDIO_PROXY_TOKEN'))
    if not (1024 <= options.port <= 65535 or options.port == 0 and private_desktop):
        raise ValueError('Invalid local port')
    data_dir = Path(options.data_dir).resolve()
    with lock_data_directory(data_dir):
        serve(options, data_dir, private_desktop)


def serve(options, data_dir, private_desktop):
    listener=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    if hasattr(socket,'SO_EXCLUSIVEADDRUSE'):listener.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
    try:listener.bind(('127.0.0.1',options.port));listener.listen(128)
    except OSError:
        print(json.dumps({'type':'startup-error','message':f'本地端口 {options.port} 已被占用，请关闭旧服务或更换端口。'},ensure_ascii=False),flush=True);listener.close();raise SystemExit(2)
    options.port = listener.getsockname()[1]
    os.environ.update(HMI_STUDIO_DATA=str(data_dir), HMI_STUDIO_PORT=str(options.port),
                      HMI_STUDIO_INSTANCE=options.instance, HMI_STUDIO_DESKTOP='0' if options.control_file else '1')
    import uvicorn
    from backend.app import app,store,stopping,get_store,workspaces
    from backend.starter_project import seed_once
    seed_once(workspaces)
    if private_desktop:
        print(json.dumps({'type': 'backend-listening', 'port': options.port}), flush=True)
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=options.port,log_level='warning',timeout_graceful_shutdown=5,ws='none'))
    def control():
        for line in sys.stdin:
            ident=None
            try:
                message=json.loads(line);ident=message.get('id')
                if message['type']=='shutdown':stopping.set();server.should_exit=True;return
                target = get_store(message.get('workspaceId', 'local'))
                if message['type']=='import':
                    from backend.migration import import_projects
                    result=import_projects(message['source'],target)
                elif message['type']=='import-mcgs':
                    from backend.mcgs_import import import_project
                    result=import_project(message['source'],target)
                elif message['type']=='import-weintek':
                    from backend.weintek import import_project
                    result=import_project(message['source'],target,message['mode'],component_root=store.root,settings=message.get('settings'))
                elif message['type']=='inspect-weintek-template':
                    from backend.weintek import inspect_template
                    result=inspect_template(message['source'],store.root)
                elif message['type']=='enable-weintek':
                    from backend.weintek import install_component
                    result=install_component(store.root)
                elif message['type']=='install-flexem-template':
                    from backend.flexem_export import install_template
                    result=install_template(message['source'],store.root)
                else:raise ValueError('Unknown application control command')
                print(json.dumps({'type':'control-result','id':ident,'ok':True,'result':result},ensure_ascii=False),flush=True)
            except Exception as e:print(json.dumps({'type':'control-result','id':ident,'ok':False,'error':str(e)},ensure_ascii=False),flush=True)
        stopping.set();server.should_exit=True
    def file_control():
        import time
        marker=Path(options.control_file)
        while not server.should_exit:
            try:
                message=json.loads(marker.read_text(encoding='utf-8-sig'))
                if message.get('instance')==options.instance:
                    stopping.set();server.should_exit=True;return
            except (FileNotFoundError,ValueError,OSError):pass
            time.sleep(.25)
    threading.Thread(target=file_control if options.control_file else control,daemon=True).start()
    try:server.run(sockets=[listener])
    finally:listener.close()

if __name__=='__main__':
    multiprocessing.freeze_support()
    try:main()
    except Exception as e:print(json.dumps({'ok':False,'error':str(e)},ensure_ascii=False),file=sys.stderr if sys.argv[1:2]==['--mcp'] else sys.stdout,flush=True);raise SystemExit(1)

"""SSE stream sends authoritative revisions and independent native sync status."""
import asyncio,json,time

async def project_events(request,store,ident,since,status,stopping=None):
    last_revision=since;last_status=None;heartbeat=0.0
    while not (stopping and stopping.is_set()) and not await request.is_disconnected():
        try:
            project=store.load(ident)
            if project.revision>last_revision:
                payload=json.dumps(project.model_dump(),ensure_ascii=False,separators=(",",":"))
                yield f"event: project\nid: {project.revision}\ndata: {payload}\n\n"
                last_revision=project.revision
            current=status(ident)
            encoded=json.dumps(current,ensure_ascii=False,sort_keys=True,separators=(",",":"))
            if encoded!=last_status:
                yield f"event: native\ndata: {encoded}\n\n";last_status=encoded
            if time.monotonic()-heartbeat>12:
                yield ": keepalive\n\n";heartbeat=time.monotonic()
        except (FileNotFoundError,ValueError) as e:
            yield 'event: unavailable\ndata: '+json.dumps({"error":str(e)},ensure_ascii=False)+'\n\n'
            return
        await asyncio.sleep(.4)

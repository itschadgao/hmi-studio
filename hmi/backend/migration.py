"""Copy valid projects only. Never import machine-bound native sessions."""
from pathlib import Path
from .models import Project
from .storage import atomic_json

def import_projects(source,store):
    source=Path(source).resolve();folder=source/'projects' if (source/'projects').is_dir() else source
    if folder==store.projects.resolve():raise ValueError('该目录已是当前工程目录')
    if not folder.is_dir():raise ValueError('工程目录不存在')
    files=list(folder.glob('*.json'));report={'imported':0,'skipped':0,'copies':0,'errors':[]}
    with store.lock:
        for file in files:
            try:
                p=Project.model_validate_json(file.read_text(encoding='utf-8-sig'))
                if p.nativeSource:
                    raise ValueError('原生工程需要原工程副本，请使用对应的原生工程导入入口')
                from .storage import valid_id
                valid_id(p.id);target=store.projects/(p.id+'.json')
                if target.exists():
                    if store.load(p.id).model_dump()==p.model_dump():report['skipped']+=1;continue
                    p.name+=' 导入副本';store.save(p,create=True);report['copies']+=1
                else:atomic_json(target,p.model_dump());report['imported']+=1
            except Exception as e:report['errors'].append({'file':file.name,'error':str(e)})
    return report

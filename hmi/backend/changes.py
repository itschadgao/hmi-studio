"""Revision differences with stable scene IDs; unsupported changes never become writes."""
from .models import Project

VISUAL_FIELDS={"x","y","w","h","text","fill","border","textColor"}
META_FIELDS={"name"}
VISUAL_BY_KIND={"label":{"text","textColor"},"rectangle":{"fill","border"},"line":{"border"},"numeric-display":{"fill","textColor"},"numeric-input":{"fill","textColor"},"button":set(),"status":set()}
CLASSES={"label":"CDrawLabel","rectangle":"CDrawRect","line":"CDrawLine","button":"CDrawButton","numeric-display":"CDrawEdit","numeric-input":"CDrawEdit","status":"CDrawLabel"}

def native_targets(project:Project):
    targets={}
    for page_id,page in enumerate(project.pages,1):
        position=1
        for index,c in enumerate(page.controls):
            names=[f"元件{index:03d}0",f"元件{index:03d}1"] if c.kind=="status" else [f"元件{index:03d}"]
            targets[(page.id,c.id)]=[{"page_id":page_id,"page_name":page.name,"control_path":[position+i],"control_name":name,"class":CLASSES[c.kind]} for i,name in enumerate(names)]
            position+=len(names)
    return targets

def scene_diff(before:Project,after:Project):
    unsupported=[];changes=[]
    if before.id!=after.id:unsupported.append("工程身份发生变化")
    if before.screen!=after.screen:unsupported.append("分辨率变化需要离线重新导出")
    if before.variables!=after.variables:unsupported.append("变量定义变化需要离线重新导出")
    if [p.id for p in before.pages]!=[p.id for p in after.pages]:unsupported.append("页面增删或排序暂不支持在线更新")
    old_pages={p.id:p for p in before.pages};mapping=native_targets(before)
    for page in after.pages:
        old=old_pages.get(page.id)
        if not old:continue
        if old.name!=page.name:unsupported.append(f"{old.name}：页面改名需要离线重新导出")
        if old.background!=page.background:
            changes.append({"page":page.id,"control":"__background__","fields":{"fill":page.background,"border":page.background},"before":{"fill":old.background,"border":old.background},"targets":[{"page_id":before.pages.index(old)+1,"page_name":old.name,"control_path":[0],"control_name":"页面底色","class":"CDrawRect"}]})
        if [c.id for c in old.controls]!=[c.id for c in page.controls]:unsupported.append(f"{page.name}：控件增删或图层排序暂不支持在线更新")
        old_controls={c.id:c for c in old.controls}
        for c in page.controls:
            previous=old_controls.get(c.id)
            if not previous:continue
            a,b=previous.model_dump(),c.model_dump();fields={k:v for k,v in b.items() if a[k]!=v and k not in META_FIELDS}
            invalid=set(fields)-VISUAL_FIELDS
            if invalid:unsupported.append(f"{page.name}/{c.name}：暂不支持在线修改 {', '.join(sorted(invalid))}")
            unused=(set(fields)&VISUAL_FIELDS)-{"x","y","w","h"}-VISUAL_BY_KIND[c.kind]
            if unused and c.kind not in ("button","status"):unsupported.append(f"{c.name}：此类型不支持在线修改 {', '.join(sorted(unused))}")
            if c.kind=="button" and set(fields)-{"x","y","w","h"}:unsupported.append(f"{c.name}：标准按钮两态样式暂不支持热更新，可同步位置和尺寸")
            if c.kind=="status" and set(fields)-{"x","y","w","h"}:unsupported.append(f"{c.name}：条件状态样式暂不支持热更新，可同步位置和尺寸")
            if c.kind not in ("label","button") and "text" in fields:unsupported.append(f"{c.name}：此类型没有可在线编辑的文字")
            if fields:changes.append({"page":page.id,"control":c.id,"fields":fields,"before":{k:a[k] for k in fields},"targets":mapping[(page.id,c.id)]})
    return {"from_revision":before.revision,"to_revision":after.revision,"supported":not unsupported,"unsupported":unsupported,"changes":changes}

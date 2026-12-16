"""Our stable scene model -> upstream native factory spec. No database writes here."""
from .models import Project

def color(value: str) -> int:
    r,g,b=bytes.fromhex(value[1:])
    return r | g<<8 | b<<16

def compile_project(project: Project) -> dict:
    page_names={p.id:p.name for p in project.pages}
    result={"variables":[{"name":v.name,"type":{"number":"number","switch":"boolean","string":"string"}[v.type],"initial":str(v.initial),"note":v.note} for v in project.variables],"pages":[]}
    for p in project.pages:
        controls=[{"type":"rectangle","name":"页面底色","bounds":[0,0,project.screen.width,project.screen.height],"fill":color(p.background),"border":color(p.background)}]
        for i,c in enumerate(p.controls):
            base={"type":c.kind,"name":f"元件{i:03d}","bounds":[c.x,c.y,c.x+c.w,c.y+c.h]}
            if c.kind in ("rectangle","line"):
                base.update(fill=color(c.fill),border=color(c.border))
            else:
                base.update(text_color=color(c.textColor),font={"family":"宋体","height":c.fontSize})
            if c.kind=="label":base.update(text=c.text,alignment=c.align)
            if c.kind in ("numeric-display","numeric-input"):
                base.update(binding=c.binding,unit=c.unit,decimals=c.decimals,alignment=c.align,fill=color(c.fill),minimum=c.minimum,maximum=c.maximum)
            if c.kind=="button":
                base.update(caption=c.text,fill=color(c.fill),border=color(c.border),press_source="",release_source="")
                if c.action.kind=="set":base["release_source"]=f"{c.action.variable}={c.action.value:g}"
                if c.action.kind=="navigate" and c.action.pageId!=p.id:
                    # These are standard pages, not modal/menu subwindows.
                    base["release_source"]=f"!SetWindow({page_names[c.action.pageId]},1)\r\n!SetWindow({p.name},3)"
            if c.kind=="status":
                for state,text,ink in [(0,"● 已停止","#75839a"),(1,"● 运行中","#16855b")]:
                    controls.append({**base,"type":"label","name":base["name"]+str(state),"text":text,"text_color":color(ink),"alignment":c.align,"visible_when":f"{c.binding}={state}"})
            else:controls.append(base)
        result["pages"].append({"name":p.name,"controls":controls})
    return result

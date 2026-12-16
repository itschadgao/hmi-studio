from .models import Project

def pump_project() -> Project:
    counter=0
    def c(kind,x,y,w,h,text="",**props):
        nonlocal counter
        counter+=1
        return dict(id=f"c{counter}",kind=kind,name=text or {"numeric-display":"数值显示","numeric-input":"数值输入","status":"水泵状态","rectangle":"背景卡片"}.get(kind,"元件"),x=x,y=y,w=w,h=h,text=text,**props)
    # Labels draw their own fill in the editor and on some targets, so each label matches the surface it sits on.
    page_bg="#edf2f7"; card=dict(fill="#ffffff",border="#ffffff")
    def header(text):
        return [c("rectangle",0,0,800,74,fill="#173f3b",border="#173f3b"),c("label",28,16,600,44,text,fill="#173f3b",border="#173f3b",textColor="#ffffff",fontSize=30,align="left")]
    home=header("恒压供水监控")+[
        c("rectangle",28,100,356,160),c("rectangle",416,100,356,160),
        c("label",48,116,300,36,"管网压力",align="left",**card),c("label",436,116,300,36,"运行频率",align="left",**card),
        c("numeric-display",48,168,310,66,binding="管网压力",unit="MPa",decimals=2,fontSize=42,textColor="#168b80",align="left"),
        c("numeric-display",436,168,310,66,binding="运行频率",unit="Hz",fontSize=42,textColor="#168b80",align="left"),
        c("label",30,285,150,40,"1# 水泵",align="left",fill=page_bg,border=page_bg),c("status",190,285,200,40,binding="水泵运行",align="left"),
        c("button",30,350,220,62,"启动",fill="#16855b",border="#16855b",textColor="#ffffff",action={"kind":"set","variable":"水泵运行","value":1}),
        c("button",290,350,220,62,"停止",fill="#c44a4a",border="#c44a4a",textColor="#ffffff",action={"kind":"set","variable":"水泵运行","value":0}),
        c("button",550,350,220,62,"参数设置",fill="#dcece8",border="#abcac1",action={"kind":"navigate","pageId":"settings"}),
        c("label",30,440,740,24,"供水系统  /  内部变量演示",fontSize=16,textColor="#607d78",align="left",fill=page_bg,border=page_bg)]
    settings=header("供水参数设置")
    for y,title,binding,unit,decimals,maximum in [(116,"目标压力","压力设定","MPa",2,2),(212,"模拟压力","管网压力","MPa",2,2),(308,"模拟频率","运行频率","Hz",1,60)]:
        settings += [c("label",40,y,210,58,title,align="left",fill=page_bg,border=page_bg),c("numeric-input",280,y,240,58,binding=binding,unit=unit,decimals=decimals,maximum=maximum)]
    settings += [c("button",568,308,200,58,"返回监控",action={"kind":"navigate","pageId":"home"})]
    return Project.model_validate({"name":"恒压供水控制系统","variables":[{"id":"v1","name":"管网压力","type":"number","initial":0.35,"note":"管网压力 MPa"},{"id":"v2","name":"运行频率","type":"number","initial":38.5,"note":"变频器运行频率 Hz"},{"id":"v3","name":"水泵运行","type":"switch","initial":0,"note":"0停止 / 1运行"},{"id":"v4","name":"压力设定","type":"number","initial":0.4,"note":"目标压力 MPa"}],"pages":[{"id":"home","name":"监控页","controls":home},{"id":"settings","name":"参数页","controls":settings}]})

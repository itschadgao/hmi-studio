# Isolated test fixture. Dimensions in metres, Z up in Blender.
import bpy, math
from pathlib import Path
out = Path(__file__).parent
bpy.ops.wm.read_factory_settings(use_empty=True)
def material(name, color, metallic=.25):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*color,1)
    m.metallic = metallic
    m.roughness = .35
    m.use_nodes=True
    bsdf=next(n for n in m.node_tree.nodes if n.type=="BSDF_PRINCIPLED")
    bsdf.inputs['Base Color'].default_value=(*color,1)
    bsdf.inputs['Metallic'].default_value=metallic
    bsdf.inputs['Roughness'].default_value=.33
    return m
steel=material("Brushed alloy",(.45,.53,.64),.68)
blue=material("Blue",(.025,.23,.75))
orange=material("Amber",(.94,.27,.025))
dark=material("Graphite",(.045,.062,.09))
yellow=material("End cap",(.95,.62,.06))
def make(name, pos, size, mat, parent=None, cylinder=False, bevel=.001):
    if cylinder: bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=1,depth=2)
    else: bpy.ops.mesh.primitive_cube_add(size=2)
    o=bpy.context.object
    o.name=name
    o.dimensions=size
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    o.parent=parent
    o.location=pos
    o.data.materials.append(mat)
    if bevel:
        edge=o.modifiers.new('Edges','BEVEL')
        edge.width=bevel
        edge.segments=3
    return o
def roundpart(n,p,d,h,m,parent=None): return make(n,p,(d,d,h),m,parent,True)
make("Base",(.14,.14,-.013),(.56,.56,.026),dark,bevel=.006)
for i in range(4):
    x,y=[(-.11,-.11),(.39,-.11),(.39,.39),(-.11,.39)][i]
    roundpart('Mount'+str(i),(x,y,.002),.023,.004,steel)
for i in range(19):
    a=i*math.pi/36
    o=make('Index%02d'%i,(.30*math.cos(a),.30*math.sin(a),.00065),(.022 if not i%3 else .010,.003,.001),yellow if not i%3 else steel,bevel=0)
    o.rotation_euler.z=a
roundpart("Motor",(0,0,.041),.112,.082,steel)
roundpart("Flange",(0,0,.085),.125,.012,dark)
pivot=roundpart('SwingPivot',(0,0,.114),.087,.041,blue)
for k,v in dict(hmi_device="Swing",hmi_role="rod",hmi_motion="rotate",hmi_axis="Y",hmi_stroke=90.).items():pivot[k]=v
make('Bar',(.15,0,0),(.30,.037,.026),blue,pivot,bevel=.003)
make('Rail',(.153,0,.014),(.222,.023,.003),steel,pivot)
roundpart("Hub",(0,0,.022),.055,.008,steel,pivot)
for i in range(6):
    a=i*math.pi/3
    roundpart('Bolt'+str(i),(.019*math.cos(a),.019*math.sin(a),.027),.006,.003,dark,pivot)
make("ToolEnd",(.30,0,0),(.038,.038,.044),yellow,pivot,bevel=.003)
zone=make("TipZone",(.30,0,0),(.038,.038,.044),yellow,pivot,bevel=0)
zone["hmi_role"]="zone"
zone["hmi_hidden"]=True
post=make("Post",(0,0,.071),(.026,.026,.142),orange,bevel=.002)
roundpart('Foot',(0,0,-.068),.065,.006,steel,post)
zone=make("PostZone",(0,0,0),(.026,.026,.142),orange,post,bevel=0)
zone["hmi_role"]="zone"
zone["hmi_hidden"]=True
for r in (300,450):
    post.location.x=post.location.y=r/1000/math.sqrt(2)
    bpy.context.view_layer.update()
    bpy.ops.export_scene.gltf(filepath=str(out/f'arm-{r}.glb'),export_format='GLB',export_apply=True,export_yup=True,export_extras=True,export_animations=False)

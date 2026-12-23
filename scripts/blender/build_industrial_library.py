"""Generate original metric GLBs and catalog thumbnails with Blender 5.x.
blender --background --factory-startup --python build_industrial_library.py -- --out DIR
"""
import argparse
from math import cos, sin, pi, radians
from pathlib import Path
import sys

import bpy
from mathutils import Vector

palette = {
    'alloy': ('aebdca', .65), 'steel': ('73879c', .66), 'black': ('1c2735', .34),
    'iron': ('384658', .63), 'rubber': ('121a24', .06), 'body': ('e2e8ea', .12),
    'blue': ('1767a8', .38), 'teal': ('078784', .12), 'orange': ('fa8021', .13),
    'amber': ('ffbd39', .1), 'red': ('d23f47', .08), 'green': ('21b775', .08),
    'lens': ('a9ffe3', .09), 'screen': ('102b33', .14), 'belt': ('317b76', .02),
    'graphite': ('566574', .28), 'brass': ('c8a266', .67), 'white': ('f7f9ff', .03)
}
mm = .001
materials = {}
roots = {}


def v(coords):
    return Vector([x * mm for x in coords])


def group(name, position=(0, 0, 0)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = v(position)
    roots[name] = obj
    return obj


def finish(obj, at, paint, edge, parent):
    obj.parent = roots[parent]
    obj.location = v(at) - roots[parent].location
    obj.data.materials.append(materials[paint])
    if edge:
        bevel = obj.modifiers.new('Machined edges', 'BEVEL')
        bevel.width, bevel.segments = edge * mm, 2
        bevel.harden_normals = True
        obj.modifiers.new('Normals', 'WEIGHTED_NORMAL')
    return obj


def box(at, dims, color, bevel=.6, parent='Frame'):
    bpy.ops.mesh.primitive_cube_add(size=2)
    obj = bpy.context.object
    obj.dimensions = v(dims)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(obj, at, color, bevel, parent)


def disc(at, dia, length, color, axis='Z', parent='Frame', n=32, edge=.45):
    bpy.ops.mesh.primitive_cylinder_add(vertices=n, radius=dia*mm/2, depth=length*mm)
    obj = bpy.context.object
    for poly in obj.data.polygons:
        poly.use_smooth = len(poly.vertices) == 4 and n >= 16
    obj.rotation_euler = {'X': (0, pi/2, 0), 'Y': (pi/2, 0, 0), 'Z': (0, 0, 0)}[axis]
    return finish(obj, at, color, min(edge, length/4, dia/6), parent)


def bolt(at, dia=5, axis='Z', parent='Frame'):
    x, y, z = at
    off = {'Z': (x, y, z+.7), 'Y': (x, y-.7, z), 'X': (x+.7, y, z)}[axis]
    disc(at, dia, 1.2, 'steel', axis, parent, 12, .18)
    disc(off, dia*.5, .35, 'black', axis, parent, 6, 0)


def print_label(text, at, size, paint, parent='Frame'):
    bpy.ops.object.text_add()
    obj = bpy.context.object
    obj.data.body = text
    obj.data.align_x = 'CENTER'
    obj.data.align_y = 'CENTER'
    obj.data.size = size * mm
    obj.data.resolution_u = 3
    obj.rotation_euler.x = pi/2
    return finish(obj, at, paint, 0, parent)


def servo():
    group('Drive', (60, 0, 44))
    box((-6, 0, 44), (114, 70, 70), 'black', 7)
    box((-69, 0, 44), (18, 68, 68), 'iron', 6)
    box((-60, 0, 44), (3, 70, 70), 'blue', 1)
    for i in range(-2, 3):
        for s in (-1, 1):
            box((-5, 35*s, 44+10*i), (105, 3, 4), 'iron', .6)
    box((53, 0, 44), (11, 80, 80), 'alloy', 3)
    disc((60, 0, 44), 63, 4, 'steel', 'X')
    disc((62, 0, 44), 37, 4, 'black', 'X')
    disc((81, 0, 44), 19, 40, 'alloy', 'X', 'Drive')
    box((85, 0, 53), (25, 5, 4), 'steel', .6, 'Drive')
    disc((101, 0, 44), 6, 1, 'iron', 'X', 'Drive')
    for y in (-32, 32):
        for z in (12, 76):
            bolt((58.8, y, z), 7, 'X')
    for x, y, d, col in [(-32, -14, 22, 'orange'), (-27, 14, 17, 'teal')]:
        box((x, y, 79), (26, 26, 5), 'steel', 2)
        for z, h, dia, ink in [(85, 8, d, 'alloy'), (91, 5, d+2, col), (96, 6, d, 'iron'), (99, 1, d*.7, 'black')]:
            disc((x, y, z), dia, h, ink)
        for i in range(5):
            disc((x+4*cos(i*pi*.4), y+4*sin(i*pi*.4), 99.8), 1.7, 1.6, 'brass', n=8)
    box((7, -37, 43), (53, 1, 22), 'alloy', .1)
    print_label('AC SERVO', (7, -37.7, 47), 6, 'black')
    print_label('750 W    /    S-08', (7, -37.7, 39), 4.3, 'black')


def inverter():
    box((0, 16, 108), (118, 85, 202), 'iron', 4)
    box((0, 60, 108), (126, 5, 216), 'steel', 3)
    for x in (-51, 51):
        for z in (5, 210):
            bolt((x, 57, z), 7, 'Y')
    for s in (-1, 1):
        for i in range(12):
            box((61*s, 1+i*4.7, 112), (9, 2.5, 172), 'graphite', .5)
    box((0, -29, 112), (121, 72, 190), 'body', 5)
    box((0, -65, 115), (119, 5, 5), 'steel', .5)
    box((0, -66, 158), (102, 10, 93), 'black', 4)
    box((0, -72, 176), (83, 4, 29), 'screen', 1)
    print_label('50.00', (-5, -74.4, 176), 18, 'lens')
    print_label('Hz', (29, -74.4, 174), 6, 'white')
    for x, col in [(-38, 'green'), (-26, 'amber'), (-14, 'red')]:
        disc((x, -71, 196), 4, 1, col, 'Y')
    for i, label in enumerate(['RUN','STOP','SET','MODE']):
        x, z = -32 + (i%2)*22, 129 + (i//2)*18
        box((x, -73, z), (19, 5, 14), ['green','red','graphite','graphite'][i], 1.5)
        print_label(label, (x, -75.7, z), 4.4, 'white')
    disc((25, -74, 138), 32, 9, 'steel', 'Y')
    disc((25, -80, 138), 26, 7, 'graphite', 'Y')
    box((25, -84, 145), (2, 1, 8), 'body', .2)
    box((0, -65, 94), (117, 2, 13), 'blue', .5)
    print_label('VFD     /     VECTOR   DRIVE', (0, -66.3, 94), 6.8, 'white')
    for i in range(11):
        box((-45+i*9, -65, 63), (4.4, 1.6, 30), 'black', .5)
        box((-45+i*9, -25, 207), (5, 44, 1.6), 'graphite', .5)
    box((0, -64, 29), (106, 12, 20), 'iron', 1)
    for i in range(7):
        x=-43.5+i*14.5
        box((x, -70, 29), (13, 6, 15), 'black', 1)
        bolt((x, -74, 30), 7, 'Y')
    for z in (35,185):
        bolt((55, -65, z), 5, 'Y')


def cylinder():
    group('Drive',(82,0,28))
    box((-4,0,28),(129,43,43),'alloy',5)
    for s in (-1,1):
        for j in (-1,1):
            disc((-4,17*s,28+17*j),5,134,'steel','X')
        for z in (19,36):
            box((-4,s*21.4,z),(128,1.5,3.2),'iron',.25)
        box((-4,9*s,49.4),(128,3.2,1.5),'iron',.25)
    for x in (-76,68):
        box((x,0,28),(16,51,51),'graphite',4)
        for y in (-18,18):
            for z in (10,46):
                bolt((x+8,y,z),6,'X')
        disc((x,-10,55),11,6,'brass',n=6)
        disc((x,-10,60),10,7,'iron')
        disc((x,-10,64),12,3,'blue')
        disc((x,-10,65.6),6,1,'rubber')
    disc((80,0,28),32,11,'steel','X')
    disc((85,0,28),23,3,'rubber','X')
    disc((39,0,28),16,108,'alloy','X','Drive')
    disc((99,0,28),23,12,'steel','X','Drive',6)
    disc((111,0,28),10,15,'alloy','X','Drive')
    for i in range(6):
        disc((106+i*2,0,28),10.4,.7,'steel','X','Drive',16,.1)
    box((-25,-22.5,28),(36,1.2,11),'blue',.2)
    print_label('P 32-100',(-25,-23.3,28),5,'white')


def motor():
    group('Drive',(106,0,90))
    disc((0,0,90),141,178,'blue','X')
    for i in range(28):
        a=i*2*pi/28
        rib=box((0,74*cos(a),90+74*sin(a)),(152,16,3.8),'blue',.8)
        rib.rotation_euler.x=a
    for x in (-86,86):
        disc((x,0,90),155,11,'blue','X')
    disc((-110,0,90),148,42,'iron','X')
    for i in range(18):
        a=i*2*pi/18
        rib=box((-110,74*cos(a),90+74*sin(a)),(29,1,7),'black',.1)
        rib.rotation_euler.x=a
    disc((97,0,90),125,19,'blue','X')
    disc((110,0,90),67,16,'steel','X')
    disc((140,0,90),28,57,'alloy','X','Drive')
    box((146,0,104),(36,7,5),'steel',.7,'Drive')
    for s in (-1,1):
        box((0,s*59,9),(186,39,18),'blue',3)
        for x in (-73,73):
            bolt((x,s*66,18),11)
    box((5,0,171),(91,85,47),'blue',5)
    box((5,0,197),(100,92,8),'graphite',2)
    for s in (-1,1):
        disc((25*s,-48,175),18,17,'black','Y',n=8)
        disc((25*s,-58,175),14,5,'steel','Y')


def slide():
    group('Drive',(-148,0,47))
    box((0,0,15),(436,89,30),'alloy',3)
    for s in (-1,1):
        for h in (9,21):
            box((0,s*44.3,h),(430,2,5),'iron',.2)
        box((0,s*28,34),(404,14,10),'steel',1)
        for i in range(-5,6):
            bolt((35*i,s*28,39),4)
        box((s*207,0,27),(25,93,54),'black',3)
    disc((0,0,41),14,400,'alloy','X')
    disc((235,0,41),15,32,'steel','X')
    box((-148,0,46),(88,90,17),'blue',2,'Drive')
    box((-148,0,58),(100,98,11),'steel',2,'Drive')
    for s in (-1,1):
        for j in (-1,1):
            bolt((-148+35*s,36*j,64),6,'Z','Drive')


def gripper():
    group('Drive',(21,0,38))
    group('Opposite',(-21,0,38))
    box((0,0,64),(86,54,55),'graphite',4)
    box((0,0,94),(83,52,8),'alloy',2)
    box((0,0,39),(89,44,11),'steel',1.5)
    for s, name in [(1,'Drive'),(-1,'Opposite')]:
        box((s*23,0,32),(26,40,11),'black',1,name)
        box((s*30,0,16),(10,32,32),'iron',1,name)
        box((s*24,0,10),(4,28,19),'rubber',.5,name)
        for j in (-1,1):
            bolt((s*29,-27,64+j*14),6,'Y')
        disc((s*14,0,99),8,2,'iron')
    box((0,-27,65),(35,1,15),'blue',.1)
    print_label('GRIP',(0,-27.6,65),7,'white')

def turntable():
    group('Drive',(0,0,72))
    box((0,0,12),(262,262,22),'iron',7)
    disc((0,0,46),218,58,'blue',n=64)
    disc((0,0,70),235,10,'black',n=64)
    disc((0,0,84),310,21,'alloy','Z','Drive',80)
    disc((0,0,95),98,5,'steel','Z','Drive',48)
    disc((0,0,98),54,3,'iron','Z','Drive')
    for i in range(12):
        a=i*pi/6
        for r in (127,69):
            bolt((r*cos(a),r*sin(a),95),9,'Z','Drive')
        box((146*cos(a),146*sin(a),95),(15,4,1),'orange' if not i else 'blue',.2,'Drive').rotation_euler.z=a
    for x in (-116,116):
        for y in (-116,116):
            bolt((x,y,23),12)


def conveyor():
    group('Drive',(264,0,151))
    for x in (-218,218):
        box((x,0,85),(28,206,24),'steel',2)
        for s in (-1,1):
            y=90*s
            box((x,y,74),(30,30,123),'alloy',2)
            box((x,y*1.17,74),(6,2,120),'iron',.25)
            disc((x,y,16),12,25,'steel')
            disc((x,y,4),38,8,'rubber')
    box((0,0,154),(527,169,39),'belt',3)
    for s in (-1,1):
        x=s*264
        disc((x,0,151),45,169,'belt','Y')
        y=95*s
        box((0,y,145),(575,19,43),'alloy',3)
        for z in (134,154):
            box((0,1.10*y,z),(538,2.5,5),'iron',.3)
        for j in (-1,1):
            box((x,95*j,149),(49,26,51),'graphite',5)
            disc((x,110*j,151),25,6,'steel','Y')
        for k in range(-2,3):
            bolt((100*k,-106,145),6,'Y')
    disc((264,-119,151),20,11,'orange','Y','Drive')
    box((264,-125,151),(16,2,3),'black',.3,'Drive')
    box((264,138,141),(65,61,70),'blue',4)
    disc((214,138,141),54,81,'black','X')
    for i in range(5):
        disc((183+i*9,138,141),58,3,'iron','X')


def sensor():
    box((0,0,4),(47,43,7),'steel',1.5)
    box((-17,0,32),(4,43,58),'alloy',1)
    box((0,0,43),(34,27,47),'black',2)
    box((17,0,43),(3,25,43),'orange',1)
    for z in (34,52):
        disc((19,0,z),15,4,'iron','X')
        disc((21,0,z),11,2,'red','X')
        bolt((-9,-14,z),4,'Y')
    box((0,0,67),(16,9,3),'green',1)
    disc((-24,0,37),10,14,'steel','X')
    disc((-32,0,37),9,6,'black','X')


def laser():
    # The optical axis exits the front window at (22, 0, 52) mm, like the original probe.
    box((-12,0,3),(66,46,6),'steel',1.5)
    for y in (-19,19):
        for x in (-38,13):
            bolt((x,y,6),4)
    box((-11,0,9),(50,28,6),'black',1)
    box((-12,0,41),(60,32,62),'amber',3)
    box((-41,0,41),(7,32.4,58),'iron',1.8)
    box((18,0,41),(5,32,58),'black',1.6)
    # Separate transmit aperture and rectangular receiving optics.
    disc((20.4,0,52),16,1.8,'graphite','X')
    disc((21.2,0,52),12,1.1,'rubber','X')
    disc((21.8,0,52),8,.4,'red','X')
    disc((22,0,52),3,.2,'orange','X')
    box((20.6,0,29),(2,24,20),'steel',1)
    box((21.5,0,29),(1,21,17),'screen',.45)
    box((22,0,30),(.3,17,3),'teal',.12)
    box((22,0,34),(.3,17,1),'lens',.1)
    for y in (-11,11):
        for z in (17,64):
            bolt((20.5,y,z),3,'X')
    # Top control panel, display bezel, teach keys and serial connector.
    box((-12,0,72),(46,26,3),'black',1.2)
    box((-19,0,73.5),(24,19,1),'screen',.45)
    for i in range(4):
        box((-26+i*4.6,0,74.1),(2.4,10,.35),'lens',.1)
    for y,paint in [(-6,'red'),(6,'alloy')]:
        disc((2,y,74),7,2,paint)
    for s in (-1,1):
        box((-12,s*16,45),(43,1.4,19),'black',.65)
        box((-12,s*16.8,37),(43,.4,2),'red',.15)
        for x in (-30,7):
            disc((x,s*16.5,21),6,2,'steel','Y')
            disc((x,s*17.5,21),3,.4,'rubber','Y')
    print_label('LASER',(-12,-16.85,46),8,'white')
    print_label('LASER',(-12,16.85,46),8,'white').rotation_euler.z=pi
    for x,d,l,paint in [(-46,16,5,'black'),(-50,14,5,'alloy'),(-55,12,6,'iron'),(-59,10,3,'rubber')]:
        disc((x,0,27),d,l,paint,'X')
    for k in range(3):
        disc((-53-k*1.8,0,27),13,.7,'steel','X')


def encoder():
    # Flange mounted rotary encoder. Keep the shaft tip on the same local reference as the optics.
    box((-25,0,3),(62,62,6),'steel',1.5)
    box((-11,0,18),(8,54,29),'alloy',1.4)
    for side in (-1,1):
        box((-26,side*20,12),(32,6,14),'graphite',1.1)
        for x in (-47,-2):
            bolt((x,side*24,6),5)
    # Stepped housing, gasket, flange, pilot and keyed shaft along +X.
    for x,d,l,paint in [
        (-54,49,9,'black'),(-48,54,5,'steel'),(-30,54,34,'blue'),
        (-38,55,2,'alloy'),(-16,55,3,'iron'),(-12,57,6,'alloy'),
        (-8,58,2,'rubber'),(-4,66,7,'alloy'),(.5,40,2,'steel'),
        (2,32,3,'iron'),(4,24,4,'alloy'),(6,16,2,'black'),(14,10,16,'alloy'),
    ]:
        disc((x,0,52),d,l,paint,'X',n=48)
    box((15,0,57),(11,3,2),'steel',.35)
    disc((22,0,52),4,.3,'graphite','X')
    for i in range(6):
        a=i*pi/3
        bolt((0,26*cos(a),52+26*sin(a)),5,'X')
    # Radial M12-style connector with a locking nut and exposed contacts.
    box((-47,-22,52),(19,13,20),'black',2)
    disc((-47,-30,52),18,5,'alloy','Y',n=6)
    disc((-47,-36,52),13,9,'iron','Y')
    for j in range(4):
        disc((-47,-33-j*2,52),14,1,'steel','Y')
    disc((-47,-40.5,52),11,1,'rubber','Y')
    for i in range(4):
        a=i*pi/2
        disc((-47+3*cos(a),-41.5,52+3*sin(a)),1.3,2,'brass','Y',n=10)
    box((-27,-26.5,52),(17,2,12),'body',.7)
    print_label('ENC',(-27,-27.6,52),5,'black')
    disc((-49,0,78),6,3,'green')


def plc():
    box((0,0,62),(143,80,122),'graphite',3)
    box((0,-42,68),(141,7,69),'iron',1.5)
    box((0,-46,92),(139,2,7),'teal',.25)
    print_label('PLC   /   CPU 24',(24,-47,72),8,'white')
    for i in range(3):
        disc((-58,-47,76-i*10),4,2,['green','amber','red'][i],'Y')
    for k in range(16):
        x=-61+k*8.1
        for z in (42,106):
            box((x,-46,z),(4,2,3),'green' if k in (0,2,3,8) else 'rubber',.4)
        box((x,0,123),(3,56,1.5),'black',.1)
        for z in (18,116):
            box((x,-42,z),(7,8,10),'black',.4)
            bolt((x,-47,z),4,'Y')
    for i in range(2):
        box((36+i*20,-49,23),(17,8,15),'alloy',.5)
        box((36+i*20,-53,23),(14,2,11),'black',.3)


def build(name, make, dest):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    roots.clear()
    materials.clear()
    for key,(hexcolor,metal) in palette.items():
        mat=bpy.data.materials.new(key)
        mat.use_nodes=True
        shader=next(n for n in mat.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
        shader.inputs['Base Color'].default_value=(*[(int(hexcolor[i:i+2],16)/255)**2.2 for i in (0,2,4)],1)
        shader.inputs['Metallic'].default_value=metal
        shader.inputs['Roughness'].default_value=.32 if metal > .2 else .43
        materials[key]=mat
    group('Frame')
    make()
    # Bake bevels and consolidate every rigid group. Do not merge across joints.
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.convert(target='MESH')
    for key,root in roots.items():
        pieces=[obj for obj in root.children if obj.type=='MESH']
        if not pieces:
            raise RuntimeError('Missing '+key)
        bpy.ops.object.select_all(action='DESELECT')
        for piece in pieces:
            piece.select_set(True)
        bpy.context.view_layer.objects.active=pieces[0]
        bpy.ops.object.join()
        pieces[0].name=key+'Shell'
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.update()
    meshes=[obj for obj in bpy.context.scene.objects if obj.type=='MESH']
    print(name,'triangles',sum(len(face.vertices)-2 for obj in meshes for face in obj.data.polygons))
    bpy.ops.export_scene.gltf(filepath=str(dest/(name+'.glb')),export_format='GLB',export_yup=True,export_animations=False,
        export_tangents=False,export_materials='EXPORT',export_cameras=False,export_lights=False)
    render_thumbnail(dest/(name+'.png'))


def render_thumbnail(target):
    scene=bpy.context.scene
    scene.world=bpy.data.worlds.new('Studio')
    scene.world.use_nodes=True
    scene.world.node_tree.nodes.get('Background').inputs['Strength'].default_value=.75
    scene.world.node_tree.nodes.get('Background').inputs['Color'].default_value=(.56,.62,.72,1)
    scene.render.engine='CYCLES'
    scene.cycles.samples=6
    scene.cycles.use_denoising=True
    scene.render.resolution_x=216
    scene.render.resolution_y=168
    scene.render.resolution_percentage=100
    scene.render.film_transparent=True
    scene.render.image_settings.file_format='PNG'
    scene.render.image_settings.color_mode='RGBA'
    bpy.ops.object.camera_add()
    cam=scene.camera=bpy.context.object
    cam.data.type='ORTHO'
    corners=[obj.matrix_world @ Vector(corner) for obj in scene.objects if obj.type=='MESH' for corner in obj.bound_box]
    # Large machines move the camera and lights outward. Small parts keep the original studio.
    reach=max(1,max(abs(value) for corner in corners for value in corner)/1.21)
    cam.location=(1.28*reach,-1.98*reach,1.12*reach)
    cam.data.clip_end=100*reach
    cam.rotation_euler=(-cam.location).to_track_quat('-Z','Y').to_euler()
    bpy.context.view_layer.update()
    points=[cam.matrix_world.inverted() @ obj.matrix_world @ vertex.co for obj in scene.objects if obj.type=='MESH' for vertex in obj.data.vertices]
    minima=[min(p[i] for p in points) for i in range(2)]
    maxima=[max(p[i] for p in points) for i in range(2)]
    cam.data.ortho_scale=1.12*max(maxima[0]-minima[0], (maxima[1]-minima[1])*216/168)
    cam.location+=cam.rotation_euler.to_matrix() @ Vector([(maxima[0]+minima[0])/2,(maxima[1]+minima[1])/2,0])
    for loc,power,size in [((1,-1,2),85,2),((-1,-.5,.7),28,1),((0,1,1.3),100,1.8)]:
        bpy.ops.object.light_add(type='AREA',location=[value*reach for value in loc])
        light=bpy.context.object
        light.rotation_euler=(-light.location).to_track_quat('-Z','Y').to_euler()
        light.data.energy=power*reach**2
        light.data.shape='DISK'
        light.data.size=size*reach
    scene.view_settings.view_transform='AgX'
    scene.render.filepath=str(target)
    bpy.ops.render.render(write_still=True)


def build_models(models):
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('models', nargs='*')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    dest = args.out.resolve()
    dest.mkdir(exist_ok=True, parents=True)
    catalog = {model.__name__: model for model in models}
    unknown = set(args.models).difference(catalog)
    if unknown:
        parser.error("Unknown models: " + ", ".join(sorted(unknown)))
    for name in dict.fromkeys(args.models or catalog):
        existing = [suffix for suffix in (".glb", ".png") if (dest / (name + suffix)).exists()]
        if len(existing) == 2:
            print(f"Already generated: {name}")
            continue
        if existing:
            parser.error(f"Incomplete pair for {name}. Choose a separate output directory.")
        build(name, catalog[name], dest)


if __name__ == '__main__':
    build_models((servo, inverter, cylinder, motor, slide, gripper, turntable, conveyor, sensor, laser, encoder, plc))

"""Generate the metric line mechanism GLBs and transparent catalog thumbnails.

blender --background --factory-startup --python build_line_mechanisms.py -- --out DIR

All dimensions below use millimeters in Blender's Z-up coordinates. The
shared exporter maps (x, y, z) to the viewer's (x, z, -y).
"""

from math import cos, pi, sin
from pathlib import Path
import sys

import bpy
from mathutils import Vector


sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_industrial_library import (box, disc, bolt, group, finish, print_label as label, mm as MM,
                                      palette, build_models)

palette.update({"kraft": ("b78351", .04), "safety": ("e6bb38", .22), "paint": ("285c70", .27),
                "paper": ("d7aa72", .03), "fold": ("7d5132", .04), "tape": ("e7c086", .11)})


def mesh(at, vertices, faces, color, parent="Frame", bevel=.5):
    data = bpy.data.meshes.new("Fabricated part")
    data.from_pydata([tuple(p * MM for p in point) for point in vertices], [], faces)
    data.update()
    obj = bpy.data.objects.new("Fabricated part", data)
    bpy.context.scene.collection.objects.link(obj)
    return finish(obj, at, color, bevel, parent)


def lathe(at, profile, color, axis="Z", parent="Frame", segments=40):
    """Make a hollow turned piece from a closed radius/height section."""
    vertices = [(r*cos(2*pi*i/segments), r*sin(2*pi*i/segments), z)
                for r, z in profile for i in range(segments)]
    faces = []
    for row in range(len(profile)):
        nxt = (row + 1) % len(profile)
        for i in range(segments):
            j = (i + 1) % segments
            faces.append((row*segments+i, row*segments+j, nxt*segments+j, nxt*segments+i))
    obj = mesh(at, vertices, faces, color, parent, bevel=0)
    obj.rotation_euler = {"X": (0, pi/2, 0), "Y": (pi/2, 0, 0), "Z": (0, 0, 0)}[axis]
    for polygon in obj.data.polygons:
        a = polygon.index // segments
        polygon.use_smooth = profile[a][1] != profile[(a+1) % len(profile)][1]
    return obj


def ring(at, diameter, opening, length, color, axis="Z", parent="Frame"):
    r, inner, h = diameter/2, opening/2, length/2
    edge = min(.8, (r-inner)/4, h/2)
    section = [(r-edge,-h), (r,-h+edge), (r,h-edge), (r-edge,h), (inner,h), (inner,-h)]
    return lathe(at, section, color, axis, parent)


def pipe(points, diameter, color, parent="Frame"):
    curve = bpy.data.curves.new("Line routing", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = diameter * MM / 2
    curve.bevel_resolution = 2
    curve.resolution_u = 8
    curve.use_fill_caps = True
    route = curve.splines.new("BEZIER")
    route.bezier_points.add(len(points) - 1)
    for control, point in zip(route.bezier_points, points):
        control.co = tuple(component * MM for component in point)
        control.handle_left_type = control.handle_right_type = "AUTO"
    obj = bpy.data.objects.new("Line routing", curve)
    bpy.context.scene.collection.objects.link(obj)
    return finish(obj, (0, 0, 0), color, 0, parent)


def brace(start, end, width, color, parent="Frame"):
    line = Vector(end) - Vector(start)
    mid = (Vector(start) + Vector(end)) * .5
    obj = box(mid, (width, width, line.length), color, min(1.5, width/8), parent)
    obj.rotation_euler = line.to_track_quat("Z", "Y").to_euler()
    return obj


def foot(x, y, span=48, height=23):
    disc((x,y,4), span, 8, "rubber")
    disc((x,y,9), span*.87, 3, "steel")
    disc((x,y,height*.53), 10, height, "alloy", n=16)
    disc((x,y,height*.74), 21, 6, "iron", n=6)


def air_port(x, y, z, color="blue", parent="Frame"):
    disc((x,y,z+2.5), 13, 5, "brass", parent=parent, n=6)
    disc((x,y,z+7), 11, 6, "graphite", parent=parent)
    ring((x,y,z+11.5), 13, 5, 3, color, parent=parent)


def motor_side(x, y, height, radius, color="paint"):
    disc((x,y,height), radius*2, 77, color, "X", n=48)
    for i in range(12):
        angle = i*pi/6
        fin = box((x,y+radius*cos(angle),height+radius*sin(angle)), (60,10,3.5), color, .6)
        fin.rotation_euler.x = angle
    disc((x+34,y,height), radius*2+6, 10, "steel", "X")
    disc((x-39,y,height), radius*2+4, 8, "graphite", "X")
    for z in (-14,-7,0,7,14):
        box((x-43,y,height+z), (1.5,23,2), "rubber", .25)
    box((x-4,y,height+radius+7), (32,38,21), color, 2)


def roller():
    """Powered roller bed with independently rotating discharge roller."""
    group("Drive", (252,0,154))
    for x in (-225,225):
        box((x,0,54), (34,223,22), "graphite", 2)
        for side in (-1,1):
            y = side*111
            foot(x,y)
            box((x,y,80), (33,35,116), "alloy", 2)
            box((x,y+side*18,80), (6,1.8,98), "iron", .35)
            box((x,y,132), (76,44,13), "paint", 2)
            brace((x,y,80), (x+(-52 if x>0 else 52),y,131), 13, "paint")
    for side in (-1,1):
        y = side*111
        box((0,y,152), (570,19,54), "paint", 3)
        box((0,y+side*10,151), (550,2,8), "alloy", .45)
        for x in range(-252,253,63):
            disc((x,y+side*8,154), 25, 7, "graphite", "Y", n=24)
            if side == -1:
                bolt((x,y-13,138), 5, "Y")
        for x in (-279,279):
            box((x,y,150), (14,21,54), "black", 2)
    for x in range(-252,253,63):
        parent = "Drive" if x == 252 else "Frame"
        disc((x,0,154), 56, 197, "alloy", "Y", parent, n=40)
        for side in (-1,1):
            disc((x,side*95,154), 54, 7, "steel", "Y", parent, n=32)
            disc((x,side*101,154), 17, 13, "iron", "Y", parent, n=24)
        if x == 252:
            ring((x,-83,154), 57, 51, 7, "orange", "Y", parent)
            box((x,-76,181.8), (19,10,1), "orange", .25, parent)
    box((234,-124,125), (83,25,82), "safety", 5)
    box((241,-137,122), (60,2,49), "graphite", 2)
    for x in (217,265):
        for z in (104,141):
            bolt((x,-138,z), 5, "Y")
    motor_side(166,-103,102,33)
    label("ROLLER BED", (14,-121,156), 12, "white")


def lift():
    """Low-profile pneumatic lift with twin fork rails in the lowered position."""
    group("Drive", (0,0,156))
    for side in (-1,1):
        y = side*120
        box((0,y,18), (430,52,34), "paint", 3)
        for x in (-173,173):
            box((x,y,109), (49,46,135), "paint", 4)
            ring((x,y,174), 43, 23, 7, "graphite")
            disc((x,y,88), 21, 153, "alloy", parent="Drive", n=32)
            for dx in (-26,26):
                bolt((x+dx,y,36), 7)
        for x in (-211,211):
            box((x,y,31), (10,46,9), "safety", .6)
    for x in (-170,170):
        box((x,0,39), (48,290,24), "steel", 2)
    disc((0,0,87), 86, 142, "graphite")
    disc((0,0,157), 98, 9, "alloy")
    disc((0,0,88), 38, 151, "alloy", parent="Drive")
    air_port(33,-33,156)
    pipe([(34,-33,171),(33,-58,160),(13,-75,97),(46,-73,47)], 7, "blue")
    box((0,0,166), (330,264,17), "alloy", 2, "Drive")
    for side in (-1,1):
        y = side*103
        box((0,y,180), (442,77,18), "steel", 2, "Drive")
        box((0,y,190), (422,54,2), "rubber", .4, "Drive")
        for x in (-192,-80,80,192):
            bolt((x,y+side*29,189), 6, parent="Drive")
        box((189,y,181), (45,78,21), "safety", 1.2, "Drive")
    label("LIFT TABLE", (0,-147,21), 9, "white")


def stopper():
    """Conveyor stop cylinder with guided impact head and service ports."""
    group("Drive", (0,0,76))
    box((0,0,6), (142,108,12), "iron", 3)
    for x in (-56,56):
        for y in (-40,40):
            disc((x,y,12), 15, 1.5, "black", n=20)
            bolt((x,y,13), 8)
    box((-12,0,41), (68,72,63), "paint", 5)
    for x in (-38,18):
        for y in (-27,27):
            disc((x,y,46), 7, 59, "steel", n=16)
            bolt((x,y,75), 6)
    box((-12,0,73), (77,81,12), "alloy", 3)
    for y in (-25,25):
        disc((0,y,58), 14, 49, "alloy", parent="Drive", n=24)
        ring((0,y,78), 21, 14, 4, "black")
    box((5,0,83), (54,69,15), "safety", 2, "Drive")
    box((15,0,95), (39,67,13), "graphite", 2.5, "Drive")
    disc((30,0,93), 19, 51, "alloy", "Y", "Drive", n=32)
    for sign in (-1,1):
        bolt((20,sign*33,93), 7, "Y", "Drive")
    air_port(44,-31,32)
    air_port(44,-8,32,"teal")
    box((-8,-37,53), (29,1.2,14), "black", .45)
    label("STOP", (-8,-38,54), 7, "white")


def rodless():
    """Slotted pneumatic cylinder with external saddle and guide straps."""
    group("Drive", (-154,0,56))
    box((0,0,29), (462,78,49), "alloy", 5)
    for side in (-1,1):
        y = side*38
        for z in (15,28,41):
            box((0,y,z), (459,2.2,4), "graphite", .45)
        box((0,side*24,53), (445,12,7), "steel", 1)
    box((0,0,54), (433,22,2), "rubber", .35)
    box((0,0,55.5), (424,11,1), "steel", .2)
    for x in (-236,236):
        box((x,0,31), (31,91,62), "paint", 4)
        box((x,0,7), (34,122,13), "iron", 3)
        air_port(x,-19,63,"teal")
        for y in (-48,48):
            bolt((x,y,14), 7)
        for y in (-28,28):
            bolt((x+15,y,44), 6, "X")
    box((-154,0,61), (80,94,16), "paint", 3, "Drive")
    box((-154,0,75), (101,111,19), "steel", 2.6, "Drive")
    for x in (-187,-122):
        for y in (-40,40):
            ring((x,y,85), 16, 8, 2, "iron", parent="Drive")
    for y in (-43,43):
        box((-154,y,54), (70,9,15), "black", 1.25, "Drive")
    box((114,-41,34), (66,3,14), "paint", .65)
    label("RODLESS  /  300", (114,-43,34), 7, "white")


def rotary():
    """Rack-and-pinion rotary actuator with a keyed output lever."""
    group("Drive", (0,0,88))
    box((-8,0,8), (164,151,16), "iron", 4)
    box((-14,0,50), (137,114,69), "paint", 7)
    for y in (-55,55):
        box((-14,y,48), (116,13,60), "alloy", 4)
        for x in (-65,35):
            bolt((x,y-6,48), 8, "Y")
    for x in (-68,55):
        for y in (-61,61):
            bolt((x,y,16), 9)
    for x in (-63,35):
        air_port(x,-37,86,"orange")
    disc((0,0,84), 97, 13, "graphite", n=52)
    ring((0,0,92), 95, 48, 7, "steel")
    disc((0,0,99), 63, 15, "alloy", parent="Drive", n=48)
    disc((0,0,109), 35, 10, "iron", parent="Drive")
    box((59,0,105), (101,36,18), "safety", 3.5, "Drive")
    ring((105,0,105), 45, 23, 18, "safety", parent="Drive")
    ring((105,0,115), 33, 23, 2.5, "steel", parent="Drive")
    bolt((0,0,115), 12, parent="Drive")
    for x in (31,59,86):
        bolt((x,0,115), 7, parent="Drive")
    for i in range(9):
        angle = i*pi/16
        box((49*cos(angle),49*sin(angle),93), (4,2,1), "white", .12).rotation_euler.z = angle
    box((-28,-64,41), (53,1.4,16), "paint", .5)
    label("ROTARY 90", (-28,-65,41), 7.5, "white")


def vacuum():
    """Vacuum pick head with telescopic Z stage and four hollow bellows cups."""
    group("Drive", (0,0,136))
    box((0,0,251), (164,134,24), "steel", 3)
    box((0,0,223), (91,79,48), "paint", 6)
    for x in (-60,60):
        for y in (-50,50):
            bolt((x,y,263), 9)
    for x in (-36,36):
        box((x,0,204), (30,51,78), "graphite", 2)
        ring((x,0,167), 27, 15, 8, "steel")
        disc((x,0,156), 15, 125, "alloy", parent="Drive")
    disc((0,0,179), 44, 75, "steel")
    disc((0,0,151), 22, 115, "alloy", parent="Drive")
    air_port(31,-25,242,"teal")
    pipe([(31,-25,255),(56,-35,247),(58,-39,236),(33,-43,223)], 6, "blue")
    box((0,0,129), (205,144,15), "alloy", 3, "Drive")
    box((0,0,140), (161,49,13), "paint", 2, "Drive")
    box((0,-44,111), (61,21,22), "graphite", 2, "Drive")
    disc((0,-52,125), 10, 4, "green", parent="Drive")
    for x in (-69,69):
        for y in (-45,45):
            disc((x,y,116), 14, 21, "steel", parent="Drive", n=24)
            disc((x,y,105), 22, 9, "brass", parent="Drive", n=12)
            section = [(26,-14),(24,-11),(17,-6),(23,-3),(14,1),(17,5),(11,9),
                       (6,9),(7,1),(13,-5),(21,-12),(21,-14)]
            lathe((x,y,94), section, "rubber", parent="Drive")
            ring((x,y,79), 53, 42, 3.2, "teal", parent="Drive")
            pipe([(x*.62,0,145),(x*.86,y*.52,151),(x,y,140),(x,y,132)], 5, "teal", "Drive")


def gantry():
    """Bridge axis on welded columns with a rail-guided drive carriage."""
    group("Drive", (-270,0,360))
    for side in (-1,1):
        x = side*372
        box((x,0,8), (91,291,16), "graphite", 4)
        box((x,0,216), (69,83,412), "paint", 5)
        for y in (-29,29):
            brace((x,y*3,19),(x,y,148),25,"paint")
            for near_x in (-27,27):
                bolt((x+near_x,y*4,17), 10)
        box((x,0,404), (81,118,22), "steel", 2.4)
        box((x,-43,279), (67,5,134), "safety", 2)
        for z in (223,248,273,298,323):
            box((x,-46,z), (39,1.8,7), "graphite", .35).rotation_euler.y = -.37
    box((0,10,404), (805,82,68), "alloy", 4)
    for z in (382,409,431):
        box((0,-32,z), (674,4,6), "iron", .55)
    for z in (388,422):
        box((0,-38,z), (674,16,11), "steel", 1.2)
        for x in range(-312,313,39):
            bolt((x,-47,z), 4, "Y")
    disc((0,-40,403), 13, 672, "rubber", "X", n=24)
    for x in (-331,331):
        box((x,-39,401), (20,28,64), "graphite", 2)
    box((364,-3,400), (51,92,70), "black", 6)
    disc((399,-3,400), 63, 30, "iron", "X")
    for z in (378,391,404,417):
        box((391,-33,z), (37,3,4), "graphite", .45)
    box((-270,-44,400), (81,34,85), "paint", 4, "Drive")
    box((-270,-69,357), (92,32,94), "steel", 2.3, "Drive")
    box((-270,-71,314), (109,85,13), "graphite", 2, "Drive")
    for dx in (-34,34):
        for z in (325,351,389):
            bolt((-270+dx,-86,z), 6, "Y", "Drive")
    for i in range(15):
        box((-179+i*18,24,440), (16,32,12), "black", 1.1)
        disc((-179+i*18,6,440), 7, 2, "steel", "Y", n=12)
    label("X AXIS  /  550", (108,-32.9,394), 11, "graphite")


def hopper():
    """Open sheet-metal feed hopper and separately translating knife gate."""
    group("Drive", (0,0,83))
    rings = [(48,39,119), (161,136,386), (154,129,389), (42,33,121)]
    corners = [(-1,-1),(1,-1),(1,1),(-1,1)]
    vertices = [(x*w, y*d, z) for w,d,z in rings for x,y in corners]
    faces = [(4*j+i,4*j+(i+1)%4,4*((j+1)%4)+(i+1)%4,4*((j+1)%4)+i)
             for j in range(4) for i in range(4)]
    mesh((0,0,0), vertices, faces, "alloy", bevel=1.2)
    for sign in (-1,1):
        box((0,sign*137,388), (332,13,14), "steel", 1.4)
        box((sign*162,0,388), (13,284,14), "steel", 1.4)
        for x in (-115,115):
            bolt((x,sign*138,396), 8)
        for x in (-119,119):
            y = sign*109
            box((x,y,7), (56,44,14), "iron", 2.5)
            for dx in (-20,20):
                bolt((x+dx,y,14), 7)
            brace((x,y,13),(x*.58,y*.56,181),31,"paint")
        box((0,sign*50,116), (113,15,38), "iron", 2)
        box((17,sign*48,89), (171,12,16), "alloy", 2)
    box((-52,0,115), (12,84,34), "steel", 2)
    box((51,0,115), (12,84,34), "steel", 2)
    box((-20,0,84), (116,84,7), "alloy", 1.1, "Drive")
    box((-69,0,82), (22,90,17), "safety", 2.3, "Drive")
    box((120,-3,89), (82,58,47), "paint", 5)
    air_port(144,-13,113)
    disc((65,-3,89), 16, 104, "steel", "X", "Drive")
    ring((80,-3,89), 30, 15, 7, "black", "X")
    box((0,-94,241), (70,3,26), "paint", .75).rotation_euler.x = -.36
    label("FEED HOPPER", (0,-96,243), 8.5, "white").rotation_euler.x = pi/2-.36


def nozzle():
    """Stainless filling head with a vertical nozzle carriage and manifold."""
    group("Drive", (0,0,164))
    box((0,38,9), (247,119,18), "steel", 3)
    box((0,51,166), (143,44,311), "paint", 4)
    for x in (-105,105):
        for y in (-9,79):
            ring((x,y,19), 19, 10, 2, "graphite")
        brace((x,73,18),(x*.55,63,92),16,"paint")
    for x in (-48,48):
        box((x,22,181), (20,19,254), "steel", 2)
        for z in (68,122,176,230,285):
            bolt((x,11,z), 5, "Y")
    box((0,26,314), (161,65,19), "iron", 3)
    disc((0,3,276), 51, 72, "alloy")
    air_port(20,11,310)
    pipe([(18,11,324),(73,1,320),(93,10,285),(88,39,242)], 6, "blue")
    disc((0,0,213), 15, 134, "steel", parent="Drive")
    box((0,4,204), (125,49,58), "alloy", 4, "Drive")
    for x in (-48,48):
        for z in (185,221):
            bolt((x,-23,z), 8, "Y", "Drive")
    box((0,-31,171), (81,55,14), "graphite", 2, "Drive")
    for z, diameter, length, color in [(163,57,12,"steel"),(151,42,15,"alloy"),(137,48,13,"steel"),
                                       (124,30,14,"iron"),(109,18,25,"alloy"),(95,23,7,"steel")]:
        disc((0,-36,z), diameter, length, color, parent="Drive", n=40)
    ring((0,-36,91), 17, 9, 7, "alloy", parent="Drive")
    disc((24,-36,148), 22, 20, "brass", "X", "Drive", n=12)
    pipe([(35,-36,148),(55,-36,157),(61,-23,182),(58,-2,209)], 12, "graphite", "Drive")
    box((-48,-21,220), (29,3,15), "paint", .5, "Drive")
    label("FILL", (-48,-23,220), 7, "white", "Drive")


def reel():
    """Web unwind stand with a keyed, flanged roll and spindle brake."""
    group("Drive", (0,0,232))
    for x in (-132,132):
        box((x,0,8), (54,385,16), "paint", 3)
        for y in (-161,161):
            box((x,y,8), (70,56,12), "steel", 2)
            for dx in (-21,21):
                bolt((x+dx,y,15), 8)
            brace((x,y,15),(x,0,229),39,"paint")
        box((x,0,232), (47,92,59), "iron", 4)
        disc((x,0,232), 73, 34, "steel", "X", n=44)
        ring((x+17,0,232), 64, 25, 7, "graphite", "X")
        for y in (-34,34):
            bolt((x+21,y,246), 8, "X")
    for y in (-113,113):
        box((0,y,31), (264,32,25), "graphite", 3)
    disc((0,0,232), 24, 302, "alloy", "X", "Drive", n=40)
    disc((0,0,232), 289, 166, "kraft", "X", "Drive", n=80, edge=1.6)
    for x in (-87,87):
        ring((x,0,232), 340, 279, 8, "steel", "X", "Drive")
        ring((x*1.06,0,232), 123, 30, 10, "iron", "X", "Drive")
        for index in range(6):
            angle = pi*index/3
            link = box((x,106*cos(angle),232+106*sin(angle)), (8,135,20), "alloy", 2, "Drive")
            link.rotation_euler.x = angle
            bolt((x+5,51*cos(angle),232+51*sin(angle)), 7, "X", "Drive")
    for radius in (111,118,125,133,140):
        ring((83.8,0,232), 2*radius, 2*radius-1.2, 1.7, "alloy", "X", "Drive")
    ring((152,0,232), 75, 30, 11, "orange", "X", "Drive")
    box((158,2,260), (2,9,13), "black", .45, "Drive")
    box((-126,-48,191), (52,35,42), "black", 3)
    air_port(-127,-54,211,"orange")
    pipe([(-127,-54,222),(-135,-71,212),(-151,-90,163),(-150,-109,65)], 6, "black")


def labelhead():
    """Label web, peel plate and an independently driven application roller."""
    group("Drive", (91,0,101))
    box((-25,37,8), (248,92,16), "iron", 3)
    for x in (-120,72):
        for y in (9,64):
            bolt((x,y,16), 8)
    box((-28,42,136), (206,24,239), "paint", 4)
    box((46,6,132), (45,103,127), "paint", 5)
    box((82,46,106), (81,25,43), "iron", 2.8)
    box((-102,38,63), (58,50,102), "graphite", 4)
    for z in (34,43,52,61,70,79,88):
        box((-109,11,z), (33,2,3), "black", .35)
    disc((-66,0,196), 25, 109, "steel", "Y")
    disc((-66,0,196), 121, 70, "tape", "Y", n=64)
    for side in (-1,1):
        ring((-66,side*38,196), 129, 43, 5, "alloy", "Y")
        disc((-66,side*43,196), 40, 10, "graphite", "Y", n=32)
    disc((-64,0,117), 34, 85, "graphite", "Y", n=36)
    disc((1,0,145), 26, 83, "steel", "Y", n=36)
    disc((91,0,101), 37, 70, "rubber", "Y", "Drive", n=48)
    for side in (-1,1):
        disc((91,side*37,101), 38, 7, "teal", "Y", "Drive", n=40)
        disc((91,side*46,101), 17, 19, "alloy", "Y", "Drive", n=24)
        for x,z in ((46,147),(54,175),(104,111)):
            bolt((x,side*48,z), 6, "Y")
    box((91,-39,119.5), (18,4,1.6), "white", .2, "Drive")
    # Guide the web over the idler and around the narrow peel edge.
    trail = [(-109,163),(-81,126),(-47,115),(-8,152),(19,150),(65,124),(73,117),(33,109),(-33,104)]
    backing = [(x,y,z) for x,z in trail for y in (-29,29)]
    mesh((0,0,0), backing, [(2*i,2*i+1,2*i+3,2*i+2) for i in range(len(trail)-1)], "tape", bevel=0)
    peel = box((46,0,121), (61,69,3), "alloy", .75)
    peel.rotation_euler.y = .39
    box((63,5,224), (67,48,63), "black", 4)
    box((63,-20,235), (46,3,20), "screen", 1)
    disc((45,-22,220), 5, 2, "green", "Y")
    disc((55,-22,220), 5, 2, "amber", "Y")
    label("LABEL", (66,-22,209), 7, "white")


def pusher():
    """Guided side-reject station with a cushioned translating pusher plate."""
    group("Drive", (38,0,63))
    box((-45,0,8), (241,173,16), "iron", 3.3)
    for x in (-147,55):
        for y in (-68,68):
            ring((x,y,17), 18, 8, 2, "graphite")
            bolt((x,y,19), 7)
    box((-54,0,61), (163,73,70), "paint", 6)
    box((-141,0,61), (24,86,81), "graphite", 5)
    box((30,0,62), (24,91,89), "alloy", 4)
    for y in (-30,30):
        for z in (34,87):
            bolt((42,y,z), 7, "X")
    air_port(-125,-24,101,"teal")
    air_port(23,-24,106,"blue")
    disc((6,0,63), 25, 137, "steel", "X", "Drive", n=40)
    ring((43,0,63), 42, 26, 9, "black", "X")
    for y in (-40,40):
        box((-29,y,47), (135,22,35), "graphite", 2)
        ring((39,y,48), 32, 16, 8, "steel", "X")
        disc((-14,y,48), 15, 165, "alloy", "X", "Drive", n=28)
    box((75,0,61), (22,86,73), "steel", 2.5, "Drive")
    box((93,0,69), (16,146,88), "safety", 5, "Drive")
    box((104,0,69), (7,140,78), "rubber", 3, "Drive")
    for y in (-49,-24,0,24,49):
        box((108,y,69), (3,5,68), "graphite", .85, "Drive")
    for y in (-60,60):
        for z in (38,100):
            bolt((91,y,z), 7, "X", "Drive")
    label("SIDE REJECT", (-63,-38,72), 8, "white")


def wrapper():
    """Low-deck wrapping turntable with film carriage on a side mast."""
    group("Drive", (42,0,76))
    box((-36,0,13), (564,427,25), "paint", 7)
    for x in (-292,218):
        for y in (-171,171):
            foot(x,y,45,24)
    disc((42,0,44), 418, 52, "iron", n=64)
    disc((42,0,73), 432, 9, "black", n=72)
    disc((42,0,82), 433, 15, "steel", parent="Drive", n=80)
    ring((42,0,90), 431, 411, 2, "safety", parent="Drive")
    ring((42,0,90.5), 367, 357, 2, "graphite", parent="Drive")
    for i in range(8):
        angle = pi*i/4
        x,y = 42+164*cos(angle),164*sin(angle)
        box((x,y,91), (20,62,2.4), "rubber", .6, "Drive").rotation_euler.z = angle
        bolt((42+196*cos(angle),196*sin(angle),90), 7, parent="Drive")
    box((-255,0,263), (76,117,486), "paint", 5)
    box((-251,0,510), (86,124,16), "iron", 2.7)
    for y in (-42,42):
        brace((-286,y,27),(-286,y,148),20,"paint")
        box((-215,y,272), (17,11,394), "steel", 1.15)
    box((-210,-4,267), (43,108,206), "alloy", 3)
    box((-174,-7,351), (68,96,17), "graphite", 2.2)
    box((-174,-7,177), (68,96,17), "graphite", 2.2)
    disc((-161,-12,267), 28, 169, "steel", n=28)
    disc((-161,-12,266), 72, 133, "white", n=60)
    for z in (198,336):
        ring((-161,-12,z), 76, 29, 4, "steel")
    for y in (38,53):
        disc((-202,y,266), 22, 138, "rubber", n=30)
    box((-264,-68,443), (86,31,78), "graphite", 4)
    box((-264,-85,459), (57,3,25), "screen", 1)
    for x, color in ((-285,"green"),(-264,"amber"),(-243,"red")):
        disc((x,-85,428), 8, 5, color, "Y", n=24)
    box((-255,-60,493), (75,2,13), "safety", .7)
    label("FILM WRAP", (-253,-62,494), 9, "black")


def carton():
    """Closed corrugated box with flap seams and printed handling marks."""
    box((0,0,134), (408,298,267), "kraft", 2.3)
    for y in (-149,149):
        box((0,y,134), (404,1.8,265), "paper", .45)
    for x in (-204,204):
        box((x,0,134), (1.8,291,265), "kraft", .45)
    for side in (-1,1):
        box((0,side*74.5,267.5), (407,147,3), "paper", .6)
        box((0,side*148.5,253), (402,1.1,1.5), "fold", .2)
        box((0,side*148.5,7), (402,1.1,1.5), "fold", .2)
        # The exposed tuck seam keeps the silhouette square for stacking.
        for z in range(15,252,9):
            box((198,side*150,z), (3,1,3), "fold", .25)
    box((0,0,269.3), (410,50,1.3), "tape", .37)
    for x in (-204,204):
        box((x,0,228), (2.2,50,79), "tape", .7)
    box((-103,-151,159), (115,1,48), "tape", .5)
    label("HANDLE WITH CARE", (-103,-152,163), 8, "fold")
    label("KEEP DRY", (-103,-152,149), 7, "fold")
    for x in (99,131):
        box((x,-151,159), (4,1,26), "fold", .15)
        vertices = [(-10,0,-4),(0,0,10),(10,0,-4)]
        mesh((x,-151.3,174), vertices, [(0,1,2)], "fold", bevel=0)
    box((115,-151,144), (53,1,2), "fold", .18)
    box((122,-151,57), (110,1,38), "white", .5)
    for i in range(29):
        x = 76 + i*2.7
        width = (.8,1.25,2.1,1.05)[(i*7)%4]
        box((x,-152,60), (width,1,18), "black", 0)
    label("PACK  04-12", (124,-152,46), 6, "black")


if __name__ == "__main__":
    build_models((roller, lift, stopper, rodless, rotary, vacuum, gantry, hopper, nozzle, reel,
                  labelhead, pusher, wrapper, carton))

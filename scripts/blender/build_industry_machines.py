"""Robot joints, machine tools, joining stations and drive components.

blender --background --factory-startup --python build_industry_machines.py -- --out DIR

Millimeters, Blender Z-up. The exporter maps (x, y, z) to the viewer's (x, z, -y).
Robot link origins sit on their own joint axis, so links can be chained by joint offsets.
"""
from math import cos, pi, sin
from pathlib import Path
import sys

import bmesh
import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_industrial_library import (box, disc, bolt, group, print_label as label, palette, build_models,
                                      render_thumbnail, v)
from build_line_mechanisms import air_port, brace, lathe as turned, mesh as fabricated, pipe, ring

palette.update({"robot": ("ef7d22", .12), "copper": ("b8693d", .7), "glass": ("7fa3b5", .2),
                "machine": ("dfe5e8", .1), "trim": ("2f4a63", .3), "yellow": ("f2b632", .1)})


def outward(obj):
    """Give generated closed shells consistent outward normals."""
    shell = bmesh.new()
    shell.from_mesh(obj.data)
    bmesh.ops.recalc_face_normals(shell, faces=shell.faces)
    shell.to_mesh(obj.data)
    shell.free()
    return obj


def mesh(*args, **options):
    return outward(fabricated(*args, **options))


def lathe(*args, **options):
    return outward(turned(*args, **options))


def bolts(at, radius, count, dia, axis="Z", parent="Frame", start=0):
    """Bolt circle on a face normal to axis."""
    x, y, z = at
    for i in range(count):
        a = start + i * 2 * pi / count
        u, w = radius * cos(a), radius * sin(a)
        bolt({"X": (x, y+u, z+w), "Y": (x+u, y, z+w), "Z": (x+u, y+w, z)}[axis], dia, axis, parent)


def geared(x, y, z, dia, length, color="trim"):
    """Compact finned motor along X, output face at x."""
    disc((x-length/2, y, z), dia, length, color, "X", n=32)
    for i in range(12):
        a = i*pi/6
        rib = box((x-length/2, y+dia*.52*cos(a), z+dia*.52*sin(a)), (length*.72, dia*.09, 3), color, .4)
        rib.rotation_euler.x = a
    disc((x-length-dia*.08, y, z), dia*1.04, dia*.18, "graphite", "X")
    box((x-length*.5, y, z+dia*.62), (length*.4, dia*.5, dia*.26), color, 2)


def frame(w, d, h, bar=40, color="alloy", z=0):
    for x in (-1, 1):
        for y in (-1, 1):
            box((x*(w-bar)/2, y*(d-bar)/2, z+h/2), (bar, bar, h), color, 1.5)
    for level in (z+bar/2+30, z+h-bar/2):
        for s in (-1, 1):
            box((0, s*(d-bar)/2, level), (w-2*bar, bar*.92, bar*.92), color, 1)
            box((s*(w-bar)/2, 0, level), (bar*.92, d-2*bar, bar*.92), color, 1)


# Six chained robot joints. Joint offsets: J2 (100,0,170) from J1, J3 (0,0,600), J4 (330,0,60), J5 (310,0,0), J6 (95,0,0).
def robotbase():
    group("Drive", (0, 0, 230))
    box((0, 0, 13), (380, 380, 26), "iron", 6)
    for x in (-160, 160):
        for y in (-160, 160): bolt((x, y, 26), 24)
    lathe((0, 0, 0), [(0, 26), (158, 26), (150, 60), (126, 110), (126, 205), (0, 205)], "robot", segments=48)
    box((-150, 0, 95), (70, 130, 110), "robot", 8)
    box((-187, 0, 95), (5, 112, 92), "graphite", 2)
    for y in (-28, 28): disc((-194, y, 105), 36, 14, "black", "X", n=24)
    disc((0, 0, 214), 236, 18, "graphite", n=48)
    disc((0, 0, 238), 266, 30, "robot", parent="Drive", n=48, edge=5)
    box((20, 0, 285), (240, 214, 72), "robot", 14, "Drive")
    for s in (-1, 1):
        box((92, s*87, 350), (150, 40, 130), "robot", 14, "Drive")
        disc((100, s*87, 400), 168, 42, "robot", "Y", "Drive", 48, 4)
        disc((100, s*110, 400), 116, 6, "graphite", "Y", "Drive", 40)
    box((-72, 0, 370), (90, 130, 104), "graphite", 8, "Drive")
    disc((-72, 0, 432), 94, 26, "black", parent="Drive")
    for i in range(8):
        a = i*pi/4
        bolt((100+44*cos(a), -113, 400+44*sin(a)), 9, "Y", "Drive")


def robotarm():
    group("Drive", (0, 0, 0))
    disc((0, 0, 0), 60, 126, "steel", "Y", n=32)
    disc((0, 0, 0), 156, 116, "robot", "Y", "Drive", 48, 5)
    box((0, 0, 285), (118, 92, 470), "robot", 18, "Drive")
    for s in (-1, 1):
        box((0, s*47, 285), (62, 5, 350), "graphite", 2, "Drive")
        box((0, s*74, 575), (116, 28, 170), "robot", 10, "Drive")
        disc((0, s*74, 600), 142, 30, "robot", "Y", "Drive", 48, 4)
        disc((0, s*91, 600), 98, 6, "graphite", "Y", "Drive", 40)
        bolts((0, s*62, 0), 54, 8, 9, "Y", "Drive")
    box((0, 0, 500), (112, 150, 50), "robot", 12, "Drive")
    label("6-AXIS", (0, -50.5, 300), 21, "white", "Drive")


def robotforearm():
    group("Drive", (0, 0, 0))
    disc((0, 0, 0), 50, 122, "steel", "Y", n=32)
    disc((0, 0, 0), 134, 110, "robot", "Y", "Drive", 48, 5)
    box((-10, 0, 62), (210, 108, 112), "robot", 16, "Drive")
    for y in (-27, 27):
        disc((-142, y, 62), 48, 56, "black", "X", "Drive", 28)
        disc((-174, y, 62), 40, 8, "graphite", "X", "Drive", 28)
    disc((112, 0, 60), 130, 50, "robot", "X", "Drive", 40, 5)
    disc((226, 0, 60), 112, 190, "robot", "X", "Drive", 40, 3)
    disc((322, 0, 60), 128, 14, "graphite", "X", "Drive", 40, 2)
    pipe([(-40, 60, 100), (40, 72, 122), (150, 66, 110), (290, 55, 88)], 17, "black", "Drive")
    label("R-1400", (230, -57, 60), 19, "white", "Drive")


def robotwrist():
    group("Drive", (0, 0, 0))
    ring((6, 0, 0), 126, 60, 12, "steel", "X")
    disc((90, 0, 0), 104, 154, "robot", "X", "Drive", 40, 4)
    disc((172, 0, 0), 118, 22, "robot", "X", "Drive", 40, 4)
    box((206, 0, 0), (56, 118, 92), "robot", 10, "Drive")
    for s in (-1, 1):
        box((266, s*48, 0), (92, 22, 88), "robot", 7, "Drive")
        disc((310, s*48, 0), 90, 24, "robot", "Y", "Drive", 40, 3)
        disc((310, s*61, 0), 60, 4, "graphite", "Y", "Drive", 32)
    box((90, 0, 53), (80, 40, 6), "graphite", 2, "Drive")


def robothand():
    group("Drive", (0, 0, 0))
    disc((0, 0, 0), 38, 72, "steel", "Y", n=28)
    disc((0, 0, 0), 80, 66, "robot", "Y", "Drive", 40, 4)
    box((36, 0, 0), (60, 64, 70), "robot", 9, "Drive")
    disc((74, 0, 0), 76, 26, "robot", "X", "Drive", 40, 3)
    disc((91, 0, 0), 68, 8, "graphite", "X", "Drive", 40)


def robotflange():
    group("Drive", (0, 0, 0))
    ring((4, 0, 0), 66, 30, 8, "steel", "X")
    disc((17, 0, 0), 62, 18, "alloy", "X", "Drive", 40, 1)
    ring((29, 0, 0), 62, 32, 6, "alloy", "X", "Drive")
    bolts((32, 0, 0), 23.5, 6, 6, "X", "Drive", pi/6)
    disc((33, 23.5, 0), 5, 4, "brass", "X", "Drive", 16)


def cnc():
    group("Drive", (-180, -470, 900))
    box((0, 40, 90), (1700, 1000, 180), "trim", 10)
    for x in (-760, 760):
        for y in (-380, 460): disc((x, y, 8), 90, 16, "rubber", n=24)
    box((0, 390, 950), (1700, 300, 1540), "machine", 14)
    for s in (-1, 1): box((s*750, -100, 950), (200, 720, 1540), "machine", 14)
    box((0, -100, 1660), (1340, 720, 120), "machine", 10)
    box((0, -435, 480), (1340, 50, 600), "machine", 10)
    box((0, 230, 1060), (1300, 20, 1100), "graphite", 2)
    # Table, column and spindle remain visible behind the door opening.
    box((0, 0, 520), (900, 420, 70), "alloy", 4)
    for y in (-130, -45, 45, 130): box((0, y, 556), (890, 16, 3), "iron", .3)
    box((0, 0, 400), (620, 520, 170), "graphite", 8)
    box((0, 150, 1240), (300, 260, 520), "trim", 12)
    disc((0, 60, 950), 150, 90, "steel", n=40)
    disc((0, 60, 890), 74, 40, "alloy", n=32)
    disc((0, 60, 830), 22, 90, "brass", n=20)
    box((320, -468, 1200), (680, 10, 900), "machine", 4)
    box((320, -475, 1240), (470, 6, 600), "glass", 6)
    box((-180, -492, 1200), (660, 24, 860), "machine", 8, "Drive")
    box((-180, -506, 1240), (430, 6, 560), "glass", 8, "Drive")
    box((100, -518, 1180), (22, 28, 320), "steel", 6, "Drive")
    for z in (752, 1645): box((0, -484, z), (1340, 40, 24), "steel", 2)
    box((742, -480, 1180), (190, 60, 560), "graphite", 8)
    box((742, -513, 1320), (154, 6, 170), "screen", 3)
    box((742, -513, 1140), (154, 6, 120), "black", 3)
    for i in range(12):
        box((692+(i % 4)*33, -518, 1105+(i//4)*34), (25, 6, 24), "body", 2)
    disc((700, -518, 985), 44, 16, "red", "Y")
    disc((775, -518, 985), 52, 14, "steel", "Y")
    for z, color in ((1765, "green"), (1810, "amber"), (1855, "red")): disc((640, 150, z), 56, 42, color, n=32)
    disc((640, 150, 1732), 24, 30, "steel")
    label("CNC MACHINING CENTER", (0, -462, 480), 62, "trim")
    box((0, -461, 640), (1300, 4, 22), "blue", 1)


def spindle():
    group("Drive", (0, 0, 60))
    box((0, 78, 190), (150, 26, 250), "steel", 3)
    for x in (-58, 58):
        for z in (85, 190, 295): bolt((x, 65, z), 10, "Y")
    for z in (110, 260): box((0, 36, z), (142, 90, 44), "graphite", 5)
    disc((0, 0, 195), 112, 230, "alloy", n=48, edge=3)
    for z in range(150, 236, 14): disc((0, 0, z), 115, 3, "steel", n=48, edge=.3)
    disc((0, 0, 318), 104, 18, "black", n=48)
    for x, color in ((-28, "blue"), (28, "red")):
        disc((x, 0, 334), 17, 16, "brass", n=6)
        disc((x, 0, 346), 15, 12, color)
    disc((0, 0, 336), 24, 22, "graphite")
    disc((0, 0, 74), 88, 14, "steel", n=40)
    disc((0, 0, 58), 46, 22, "steel", parent="Drive", n=36)
    disc((0, 0, 38), 34, 20, "alloy", parent="Drive", n=6)
    disc((0, 0, 17), 12, 34, "brass", parent="Drive", n=20)
    for i in range(3):
        a = i*2*pi/3
        flute = box((5*cos(a), 5*sin(a), 10), (4, 2.5, 22), "steel", .2, "Drive")
        flute.rotation_euler.z = a
    label("24000 rpm", (0, -57.5, 195), 13, "black")


def chuck():
    group("Drive", (20, 0, 170))
    box((-60, 0, 20), (220, 260, 40), "trim", 5)
    box((-70, 0, 150), (170, 230, 240), "machine", 14)
    disc((22, 0, 170), 190, 16, "graphite", "X", n=48)
    disc((62, 0, 170), 210, 62, "alloy", "X", "Drive", 56, 3)
    ring((95, 0, 170), 206, 62, 6, "steel", "X", "Drive")
    for i in range(3):
        a = pi/2 + i*2*pi/3
        for step, (r, w, h) in enumerate(((68, 40, 60), (54, 38, 34), (45, 36, 18))):
            jaw = box((106+step*16, r*cos(a), 170+r*sin(a)), (18, h, w), "iron", 1.5, "Drive")
            jaw.rotation_euler.x = a
        for r in (62, 82):
            bolt((115, r*cos(a), 170+r*sin(a)), 9, "X", "Drive")
    disc((165, 0, 170), 58, 180, "brass", "X", "Drive", 40, 2)
    for y in (-105, 105):
        for x in (-140, 20): bolt((x, y, 40), 14)
    label("HYDRAULIC CHUCK", (-70, -116, 150), 14, "trim")


def toolmag():
    group("Drive", (0, 0, 330))
    box((0, 80, 15), (320, 220, 30), "trim", 4)
    box((0, 110, 210), (130, 60, 380), "machine", 8)
    disc((0, 74, 330), 170, 24, "graphite", "Y", n=40)
    disc((0, 160, 330), 96, 80, "trim", "Y", n=36)
    disc((0, 40, 330), 420, 28, "alloy", "Y", "Drive", 64, 3)
    disc((0, 20, 330), 150, 14, "trim", "Y", "Drive", 48)
    for i in range(16):
        a = i*pi/8
        x, z = 178*cos(a), 330+178*sin(a)
        disc((x, 14, z), 52, 30, "black", "Y", "Drive", 24)
        disc((x, -10, z), 36, 24, "steel", "Y", "Drive", 24)
        disc((x, -42, z), (10, 16, 22, 13)[i % 4], 52, "brass" if i % 2 else "alloy", "Y", "Drive", 16)
    bolts((0, 12, 330), 55, 6, 12, "Y", "Drive")
    label("ATC 16", (0, 8, 330), 26, "white", "Drive")


def press():
    group("Drive", (0, 0, 560))
    box((0, 0, 40), (760, 620, 80), "trim", 8)
    for x in (-320, 320): box((x, 0, 600), (110, 560, 1040), "machine", 12)
    box((0, 0, 1190), (780, 600, 260), "machine", 14)
    box((0, 0, 170), (530, 500, 180), "trim", 6)
    box((0, 0, 290), (520, 480, 60), "steel", 4)
    for y in (-150, 0, 150): box((0, y, 321), (510, 18, 3), "black", .3)
    box((0, 0, 370), (260, 240, 100), "graphite", 4)
    box((0, 0, 640), (520, 460, 160), "alloy", 6, "Drive")
    box((0, 0, 530), (250, 230, 70), "graphite", 4, "Drive")
    disc((0, 0, 470), 110, 60, "steel", parent="Drive", n=36)
    for x in (-130, 130): disc((x, 0, 890), 92, 350, "steel", parent="Drive", n=36)
    for x in (-262, 262):
        for y in (-180, 180): box((x, y, 640), (18, 50, 220), "brass", 1, "Drive")
    disc((0, 0, 1370), 210, 110, "trim", n=40)
    disc((0, 0, 1440), 150, 40, "graphite", n=40)
    box((0, -303, 1190), (560, 6, 120), "blue", 2)
    label("SERVO PRESS 80T", (0, -307, 1190), 44, "white")
    for x in (-320, 320):
        box((x, -290, 700), (40, 24, 640), "yellow", 3)
        disc((x, -306, 330), 58, 22, "black", "Y")
        disc((x, -320, 330), 42, 14, "green", "Y")


def saw():
    group("Drive", (0, 0, 250))
    box((0, 60, 120), (560, 520, 240), "trim", 10)
    for s in (-1, 1): box((s*147, 0, 246), (270, 620, 14), "alloy", 2)
    for y in (-298, 298): box((0, y, 246), (26, 24, 14), "alloy", 1)
    box((0, 280, 285), (560, 26, 64), "steel", 2)
    disc((0, 0, 250), 300, 4, "steel", "X", "Drive", 60, .4)
    for i in range(30):
        a = i*pi/15
        tooth = box((0, 153*cos(a), 250+153*sin(a)), (6, 10, 8), "brass", .3, "Drive")
        tooth.rotation_euler.x = a+.35
    for s in (-1, 1): disc((s*6, 0, 250), 86, 8, "graphite", "X", "Drive", 36)
    disc((12, 0, 250), 24, 12, "steel", "X", "Drive", 6)
    box((-20, 220, 420), (24, 24, 220), "graphite", 3)
    box((-20, 70, 505), (24, 320, 26), "graphite", 3)
    box((0, 0, 440), (44, 270, 60), "yellow", 8)
    disc((60, 40, 470), 90, 90, "black", "X")
    disc((-190, -206, 150), 34, 14, "green", "Y")
    disc((-140, -206, 150), 34, 14, "red", "Y")
    label("PANEL SAW", (60, -203, 150), 30, "white")


def screwdriver():
    group("Drive", (0, -60, 330))
    box((0, 40, 12), (240, 240, 24), "alloy", 3)
    box((0, 110, 270), (110, 40, 500), "alloy", 3)
    for x in (-34, 34): box((x, 86, 300), (14, 10, 400), "steel", 1)
    disc((0, 110, 560), 62, 90, "black", n=32)
    disc((0, 110, 610), 50, 16, "blue", n=32)
    box((0, 66, 330), (104, 32, 130), "trim", 4, "Drive")
    box((0, -10, 330), (70, 124, 34), "graphite", 4, "Drive")
    disc((0, -60, 400), 58, 190, "body", parent="Drive", n=36, edge=3)
    disc((0, -60, 506), 42, 24, "black", parent="Drive")
    disc((0, -60, 296), 44, 30, "blue", parent="Drive", n=32)
    disc((0, -60, 250), 28, 64, "steel", parent="Drive", n=28)
    disc((0, -60, 196), 11, 62, "alloy", parent="Drive", n=6)
    disc((0, -60, 162), 7, 12, "brass", parent="Drive", n=6)
    pipe([(24, -60, 232), (70, -40, 300), (92, 30, 470), (70, 110, 560)], 12, "lens")
    box((0, -60, 42), (120, 90, 36), "iron", 3)
    disc((0, -60, 66), 20, 12, "brass", n=6)
    label("AUTO SCREW", (0, -90, 400), 8, "trim", "Drive")


def dispenser():
    group("Drive", (0, -50, 260))
    box((0, 40, 10), (220, 220, 20), "alloy", 3)
    box((0, 100, 220), (90, 36, 400), "alloy", 3)
    for x in (-26, 26): box((x, 79, 240), (12, 8, 320), "steel", 1)
    box((0, 60, 270), (88, 28, 120), "trim", 4, "Drive")
    box((0, 5, 270), (54, 90, 24), "graphite", 3, "Drive")
    disc((0, -50, 300), 44, 150, "lens", parent="Drive", n=36, edge=2)
    disc((0, -50, 262), 45, 70, "amber", parent="Drive", n=36, edge=2)
    disc((0, -50, 380), 50, 14, "black", parent="Drive", n=36)
    air_port(0, -50, 387, "blue", "Drive")
    box((0, -50, 200), (46, 46, 46), "alloy", 4, "Drive")
    disc((0, -50, 168), 24, 20, "brass", parent="Drive", n=6)
    disc((0, -50, 145), 14, 28, "blue", parent="Drive", n=20)
    disc((0, -50, 118), 4, 30, "steel", parent="Drive", n=12, edge=.1)
    box((0, -50, 34), (130, 100, 28), "iron", 3)
    box((0, -50, 51), (100, 70, 6), "green", 1)
    pipe([(-34, -80, 55), (-34, -22, 55), (34, -22, 55), (34, -50, 55)], 4, "amber")


def spotweld():
    group("Drive", (170, 0, 330))
    box((-150, 0, 280), (180, 130, 170), "machine", 10)
    disc((-250, 0, 280), 130, 24, "steel", "X", n=40)
    bolts((-262, 0, 280), 48, 6, 10, "X")
    box((-10, 0, 180), (200, 60, 50), "copper", 6)
    box((-90, 0, 200), (70, 80, 110), "graphite", 5)
    box((120, 0, 160), (110, 54, 46), "copper", 6)
    disc((170, 0, 180), 44, 50, "copper", n=28)
    lathe((170, 0, 204), [(0, 0), (13, 0), (13, 26), (7, 40), (0, 40)], "copper", segments=24)
    box((40, 0, 420), (260, 90, 66), "machine", 8)
    box((170, 0, 425), (90, 100, 110), "machine", 8)
    disc((170, 0, 520), 76, 90, "black", n=32)
    disc((170, 0, 572), 60, 16, "trim", n=32)
    disc((170, 0, 385), 42, 120, "steel", parent="Drive", n=28)
    lathe((170, 0, 284), [(0, 42), (15, 42), (15, 14), (7, 0), (0, 0)], "copper", parent="Drive", segments=24)
    for s in (-1, 1):
        pipe([(-60, s*40, 235), (20, s*52, 215), (90, s*44, 200), (150, s*24, 185)], 14, "black" if s > 0 else "blue")
    box((-40, 0, 40), (260, 150, 24), "iron", 4)
    box((-110, 0, 120), (70, 90, 160), "iron", 5)
    label("SPOT WELD", (-150, -66, 290), 22, "trim")


def torch():
    group("Drive", (0, 0, 0))
    disc((0, 0, 20), 80, 40, "graphite", n=36)
    bolts((0, 0, 40), 30, 6, 7)
    disc((0, 0, 48), 60, 16, "steel", parent="Drive", n=32)
    box((0, 0, 86), (54, 54, 64), "trim", 6, "Drive")
    pipe([(0, 0, 110), (0, 0, 170), (24, 0, 226), (84, 0, 262)], 30, "black", "Drive")
    neck = disc((104, 0, 272), 34, 60, "graphite", "X", "Drive", 28)
    neck.rotation_euler.y = pi/2-.46
    nozzle = disc((150, 0, 295), 28, 60, "copper", "X", "Drive", 28)
    nozzle.rotation_euler.y = pi/2-.46
    wire = disc((186, 0, 313), 3, 26, "brass", "X", "Drive", 10, .1)
    wire.rotation_euler.y = pi/2-.46
    pipe([(-20, 0, 100), (-80, 0, 130), (-150, 0, 90), (-170, 0, 12)], 24, "black")
    disc((-170, 0, 8), 44, 16, "brass", n=6)


def positioner():
    group("Drive", (0, -190, 520))
    box((0, 60, 20), (760, 620, 40), "trim", 6)
    for x in (-330, 330):
        for y in (-200, 320): bolt((x, y, 40), 22)
    box((0, 110, 290), (330, 260, 500), "robot", 16)
    box((0, 60, 520), (380, 260, 240), "robot", 18)
    disc((0, -88, 520), 300, 46, "graphite", "Y", n=48)
    disc((0, -135, 520), 230, 60, "steel", "Y", "Drive", 48)
    disc((0, -185, 520), 620, 44, "alloy", "Y", "Drive", 64, 3)
    for i in range(8):
        a = i*pi/4
        slot = box((190*cos(a), -208, 520+190*sin(a)), (170, 3, 18), "black", .4, "Drive")
        slot.rotation_euler.y = -a
    ring((0, -210, 520), 130, 70, 8, "steel", "Y", "Drive")
    geared(-190, 110, 520, 130, 150)
    label("POSITIONER 500 kg", (0, -21, 330), 26, "white")
    box((0, -21, 270), (240, 3, 14), "white", 1)


def ultrasonic():
    group("Drive", (0, -40, 420))
    box((0, 60, 40), (300, 380, 80), "machine", 10)
    disc((0, 170, 360), 70, 580, "steel", n=36)
    box((0, 160, 560), (150, 170, 220), "machine", 10)
    box((0, 40, 570), (120, 110, 90), "machine", 8)
    box((0, 60, 440), (150, 60, 160), "trim", 6, "Drive")
    disc((0, -40, 470), 84, 150, "alloy", parent="Drive", n=40, edge=3)
    disc((0, -40, 382), 60, 30, "copper", parent="Drive", n=36)
    disc((0, -40, 345), 48, 46, "steel", parent="Drive", n=36)
    box((0, -40, 285), (130, 44, 76), "alloy", 4, "Drive")
    for x in (-34, 0, 34): box((x, -40, 290), (8, 46, 46), "black", 1, "Drive")
    box((0, -40, 110), (180, 120, 60), "iron", 5)
    box((0, -40, 148), (130, 44, 18), "alloy", 2)
    for x in (-110, 110):
        disc((x, -100, 88), 46, 18, "black")
        disc((x, -100, 101), 34, 10, "green")
    box((0, -131, 42), (110, 4, 40), "screen", 2)
    label("20 kHz", (0, -134, 42), 17, "lens")


def laserhead():
    group("Drive", (0, 0, 330))
    box((0, 90, 330), (170, 24, 380), "steel", 4)
    for x in (-60, 60): box((x, 72, 330), (18, 14, 360), "alloy", 1)
    for x in (-64, 64):
        for z in (160, 330, 500): bolt((x*.4, 78, z), 9, "Y")
    box((0, 50, 340), (150, 28, 190), "graphite", 5, "Drive")
    box((0, 0, 360), (96, 84, 200), "trim", 8, "Drive")
    disc((0, 0, 478), 60, 40, "steel", parent="Drive", n=36)
    disc((0, 0, 512), 30, 34, "black", parent="Drive", n=28)
    pipe([(0, 0, 524), (0, 10, 580), (40, 60, 620), (110, 90, 600)], 15, "yellow", "Drive")
    disc((0, 0, 244), 76, 36, "alloy", parent="Drive", n=36)
    lathe((0, 0, 150), [(0, 78), (34, 78), (30, 50), (14, 12), (9, 0), (0, 0)], "copper", parent="Drive", segments=36)
    disc((0, 0, 143), 8, 14, "brass", parent="Drive", n=16)
    disc((0, 0, 97), 2.2, 80, "red", parent="Drive", n=8, edge=0)
    box((0, 0, 48), (380, 240, 8), "steel", .6)
    for x in range(-160, 161, 40): box((x, 0, 22), (6, 240, 44), "iron", .4)
    label("FIBER LASER", (0, -43, 380), 13, "white", "Drive")


def feederbowl():
    group("Drive", (0, 0, 200))
    box((0, 0, 12), (420, 420, 24), "iron", 5)
    for i in range(3):
        a = i*2*pi/3
        disc((150*cos(a), 150*sin(a), 34), 56, 24, "rubber")
        blade = box((132*cos(a), 132*sin(a), 128), (12, 54, 120), "steel", 1)
        blade.rotation_euler = (.3, 0, a)
    disc((0, 0, 66), 330, 46, "trim", n=48, edge=4)
    disc((0, 0, 124), 150, 74, "black", n=36)
    disc((0, 0, 198), 300, 22, "trim", parent="Drive", n=48, edge=3)
    lathe((0, 0, 208), [(0, 0), (150, 0), (206, 120), (212, 120), (212, 114), (158, -4), (0, -4)], "steel", parent="Drive", segments=56)
    # Spiral track, one and a half turns, to the outlet.
    points = [((145+46*t)*cos(3*pi*t), (145+46*t)*sin(3*pi*t), 220+96*t) for t in [i/16 for i in range(17)]]
    pipe(points, 13, "alloy", "Drive")
    for i in range(22):
        a, r = i*2.4, 18+i*5
        disc((r*cos(a), r*sin(a), 214+(i % 3)*4), 14, 9, "brass", ("X", "Y", "Z")[i % 3], "Drive", 6)
    box((-300, 0, 318), (200, 40, 14), "alloy", 2)
    for s in (-1, 1): box((-300, s*17, 330), (200, 5, 14), "steel", .5)
    box((-340, 0, 160), (50, 60, 300), "alloy", 3)
    box((-300, 0, 12), (190, 130, 24), "iron", 4)


def gearmotor():
    group("Drive", (90, 0, 95))
    box((10, 0, 95), (160, 150, 160), "blue", 14)
    box((10, 0, 9), (190, 190, 18), "blue", 4)
    for x in (-65, 85):
        for y in (-78, 78): bolt((x, y, 18), 13)
    disc((92, 0, 95), 112, 14, "blue", "X", n=40)
    disc((100, 0, 95), 58, 8, "rubber", "X")
    disc((138, 0, 95), 34, 80, "alloy", "X", "Drive", 32)
    box((146, 0, 113), (50, 10, 7), "steel", 1, "Drive")
    geared(-70, 0, 105, 124, 170, "blue")
    bolts((99, 0, 95), 45, 6, 9, "X")
    box((10, -76, 100), (90, 2, 50), "alloy", .5)
    label("i = 1:30", (10, -78, 104), 13, "black")


def ecylinder():
    group("Drive", (190, 0, 45))
    box((10, 0, 45), (340, 72, 72), "alloy", 5)
    for s in (-1, 1):
        for z in (28, 62): box((10, s*36.3, z), (330, 2, 6), "iron", .3)
    for x in (-165, 184): box((x, 0, 45), (18, 84, 84), "graphite", 4)
    disc((196, 0, 45), 48, 12, "steel", "X")
    disc((150, 0, 45), 32, 150, "steel", "X", "Drive", 32)
    disc((234, 0, 45), 38, 20, "alloy", "X", "Drive", 6)
    disc((258, 0, 45), 20, 30, "steel", "X", "Drive", 20)
    box((-205, 0, 80), (64, 92, 156), "trim", 7)
    box((-92, 0, 128), (150, 74, 74), "black", 7)
    box((-178, 0, 128), (24, 70, 70), "iron", 6)
    for x in (-110, 130): box((x, 0, 5), (44, 110, 10), "steel", 2)
    for x in (-110, 130):
        for y in (-45, 45): bolt((x, y, 10), 9)
    label("SERVO CYLINDER", (30, -38, 45), 11, "black")


def linearmotor():
    group("Drive", (-210, 0, 60))
    box((0, 0, 15), (760, 190, 30), "graphite", 3)
    for s in (-1, 1):
        box((0, s*74, 40), (740, 22, 20), "steel", 1)
        box((s*375, 0, 48), (14, 180, 40), "black", 3)
    for i in range(23):
        tile = box((-352+i*32, 0, 34), (26, 84, 8), "alloy" if i % 2 else "steel", .8)
        tile.rotation_euler.z = .08
    box((-210, 0, 62), (190, 74, 34), "copper", 2, "Drive")
    for x in (-270, -150):
        for s in (-1, 1): box((x, s*74, 56), (56, 40, 26), "blue", 2, "Drive")
    box((-210, 0, 86), (210, 200, 20), "alloy", 3, "Drive")
    for x in (-280, -210, -140):
        for y in (-70, 0, 70): bolt((x, y, 96), 9, parent="Drive")
    box((0, 100, 45), (740, 5, 14), "brass", .3)
    box((-210, 112, 52), (40, 20, 28), "black", 2, "Drive")
    label("LINEAR MOTOR", (180, -96, 16), 15, "white")


def camdisc():
    group("Drive", (0, 0, 180))
    box((0, 50, 12), (300, 240, 24), "trim", 4)
    box((0, 90, 180), (110, 60, 320), "graphite", 8)
    disc((0, 52, 180), 90, 20, "steel", "Y", n=36)
    disc((0, 10, 180), 34, 130, "alloy", "Y", "Drive", 32)
    n, front, back = 72, -14, 14
    radius = [92+30*(1-cos(2*pi*i/n))/2 for i in range(n)]
    outline = [(r*cos(2*pi*i/n+pi/2), r*sin(2*pi*i/n+pi/2)) for i, r in enumerate(radius)]
    vertices = [(x, front, z) for x, z in outline]+[(x, back, z) for x, z in outline]
    faces = [tuple(range(n)), tuple(range(2*n-1, n-1, -1))]+[(i, i+n, (i+1) % n+n, (i+1) % n) for i in range(n)]
    mesh((0, 0, 180), vertices, faces, "steel", "Drive", 1)
    disc((0, -18, 180), 70, 10, "graphite", "Y", "Drive", 36)
    bolts((0, -23, 180), 25, 4, 8, "Y", "Drive")
    disc((0, -16, 236), 12, 6, "orange", "Y", "Drive", 20)
    # Follower rides the minimum radius at zero position.
    disc((0, 0, 290), 36, 22, "brass", "Y", n=32)
    box((0, 0, 330), (24, 34, 90), "alloy", 3)
    box((0, 44, 345), (70, 60, 50), "trim", 4)


def airunit():
    group("Frame")
    box((0, 34, 130), (270, 8, 60), "steel", 2)
    for i, x in enumerate((-85, 0, 85)):
        box((x, 0, 130), (74, 62, 58), "body", 5)
        if i != 1:
            disc((x, 0, 72), 56, 70, "lens" if i == 0 else "amber", n=36, edge=6)
            disc((x, 0, 98), 62, 14, "graphite", n=36)
            disc((x, 0, 32), 18, 12, "black", n=20)
        else:
            disc((x, 0, 90), 40, 30, "graphite", n=32)
    disc((0, 0, 182), 52, 46, "blue", n=24, edge=4)
    for i in range(12):
        a = i*pi/6
        box((26*cos(a), 26*sin(a), 180), (4, 4, 34), "trim", .8)
    disc((0, -40, 132), 46, 16, "black", "Y", n=36)
    disc((0, -48.5, 132), 40, 2, "white", "Y", n=36)
    needle = box((5, -50, 137), (3, 1, 20), "red", .2)
    needle.rotation_euler.y = .8
    for s in (-1, 1): disc((s*131, 0, 130), 30, 20, "brass", "X", n=6)
    disc((-85, 0, 164), 36, 12, "graphite")
    disc((85, 0, 168), 26, 18, "lens")


def clamp():
    group("Drive", (30, 0, 150))
    box((0, 0, 8), (170, 110, 16), "steel", 3)
    for x in (-68, 68):
        for y in (-40, 40): bolt((x, y, 16), 9)
    for s in (-1, 1): box((10, s*24, 96), (92, 10, 150), "trim", 4)
    disc((-46, 0, 72), 50, 112, "alloy", n=36, edge=3)
    disc((-46, 0, 132), 14, 30, "steel", n=20)
    air_port(-46, -12, 126, "blue")
    disc((30, 0, 150), 24, 66, "steel", "Y", n=28)
    disc((30, 0, 150), 44, 34, "orange", "Y", "Drive", 32)
    box((100, 0, 158), (150, 32, 26), "orange", 5, "Drive")
    box((6, 0, 160), (50, 30, 22), "orange", 4, "Drive")
    disc((160, 0, 136), 14, 60, "steel", parent="Drive", n=16)
    disc((160, 0, 102), 30, 14, "rubber", parent="Drive")
    disc((160, 0, 174), 24, 10, "steel", parent="Drive", n=6)


def waferstage():
    group("Drive", (0, 0, 118))
    box((0, 0, 30), (420, 420, 60), "graphite", 5)
    for x in (-170, 170):
        for y in (-170, 170): disc((x, y, 5), 46, 10, "rubber")
    disc((0, 0, 82), 210, 46, "alloy", n=48, edge=3)
    disc((0, 0, 112), 120, 16, "steel", n=40)
    disc((0, 0, 126), 280, 14, "black", parent="Drive", n=64, edge=2)
    disc((0, 0, 134.2), 300, 1.2, "glass", parent="Drive", n=80, edge=.1)
    # Dies are clipped to the usable wafer radius.
    for i in range(-5, 6):
        for j in range(-5, 6):
            if ((i*25)**2+(j*25)**2)**.5 < 126:
                box((i*25, j*25, 135.2), (22.5, 22.5, .8), "teal" if (i+j) % 2 else "blue", 0, "Drive")
    box((-185, 0, 105), (36, 60, 90), "body", 4)
    box((-130, 0, 160), (130, 26, 18), "body", 4)
    disc((-78, 0, 150), 22, 16, "black")


def robot_thumbnail(source, target):
    """Catalog picture of the six linked joints, using the exported GLBs."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    parent = None
    chain = (("robotbase", (0, 0, 0), "Z", 0), ("robotarm", (100, 0, 170), "Y", .3), ("robotforearm", (0, 0, 600), "Y", .15),
             ("robotwrist", (330, 0, 60), "X", 0), ("robothand", (310, 0, 0), "Y", .75), ("robotflange", (95, 0, 0), "X", 0))
    for kind, offset, axis, angle in chain:
        known = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(source / (kind + ".glb")))
        added = [obj for obj in bpy.data.objects if obj not in known]
        base = bpy.data.objects.new(kind, None)
        bpy.context.scene.collection.objects.link(base)
        base.location, base.parent = v(offset), parent
        for obj in added:
            if obj.parent is None: obj.parent = base
        parent = next(obj for obj in added if obj.name.startswith("Drive") and obj.type == "EMPTY")
        parent.rotation_mode = "XYZ"
        parent.rotation_euler = [angle if axis == name else 0 for name in "XYZ"]
    bpy.context.view_layer.update()
    render_thumbnail(target)


if __name__ == "__main__":
    if "--robot" in sys.argv:
        folder = Path(sys.argv[sys.argv.index("--robot") + 1]).resolve()
        robot_thumbnail(folder, folder / "kit-robot6.png")
        sys.exit()
    build_models((robotbase, robotarm, robotforearm, robotwrist, robothand, robotflange, cnc, spindle, chuck, toolmag, press, saw,
                  screwdriver, dispenser, spotweld, torch, positioner, ultrasonic, laserhead, feederbowl,
                  gearmotor, ecylinder, linearmotor, camdisc, airunit, clamp, waferstage))

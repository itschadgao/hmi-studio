"""Logistics, fluid, web and forming, packaging, energy and guarding models.

blender --background --factory-startup --python build_industry_plants.py -- --out DIR

Millimeters, Blender Z-up. Large plant items are compact demonstration sizes.
"""
from math import cos, pi, sin
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_industrial_library import box, disc, bolt, group, print_label as label, palette, build_models
from build_line_mechanisms import brace, foot, pipe, ring
from build_industry_machines import bolts, frame, geared, lathe, mesh

palette.update({"tote": ("2f6fb0", .03), "cell": ("16294d", .3), "film": ("cfe3ea", .1), "inox": ("c3ccd2", .72)})


def flange(at, dia, axis="X", color="inox", thick=16, parent="Frame"):
    """Pipe flange with visible bolt heads on both faces."""
    x, y, z = at
    disc(at, dia, thick, color, axis, parent, 40, 1)
    disc(at, dia*.5, thick+1, "black", axis, parent, 32, .1)
    count = 8 if dia > 120 else 4
    for i in range(count):
        a = (i+.5)*2*pi/count
        u, w = dia*.39*cos(a), dia*.39*sin(a)
        place = {"X": (x, y+u, z+w), "Y": (x+u, y, z+w), "Z": (x+u, y+w, z)}[axis]
        disc(place, dia*.09, thick+9, "steel", axis, parent, 6, .3)


def wheel(x, y, z, dia, width, parent="Frame"):
    disc((x, y, z), dia, width, "rubber", "Y", parent, 32)
    disc((x, y, z), dia*.6, width+2, "alloy", "Y", parent, 24)


def dome(at, dia, height, color, parent="Frame", down=False):
    """Closed elliptical vessel head."""
    steps, r, sign = 8, dia/2, -1 if down else 1
    curve = [(r*cos(i*pi/2/steps), sign*height*sin(i*pi/2/steps)) for i in range(steps)]
    return lathe(at, curve+[(0.01, sign*height), (0.01, 0)], color, "Z", parent, 48)


def actuator(x, y, z, color="blue"):
    """Electric part-turn actuator on a valve top flange."""
    disc((x, y, z+8), 70, 16, "steel", n=32)
    box((x, y, z+62), (150, 104, 92), color, 12)
    box((x, y, z+116), (120, 84, 18), "graphite", 5)
    disc((x, y, z+131), 46, 14, "lens", n=28)
    disc((x+92, y, z+58), 62, 36, color, "X", n=28)
    for s in (-1, 1): disc((x-84, y+s*24, z+48), 22, 20, "black", "X", n=8)


def agv():
    group("Drive", (0, 0, 262))
    box((0, 0, 150), (900, 600, 170), "body", 32)
    box((0, 0, 72), (860, 560, 36), "black", 12)
    box((0, 0, 240), (840, 540, 14), "graphite", 6)
    for x in (-300, 300):
        for y in (-220, 220): wheel(x, y, 45, 90, 34)
    for y in (-262, 262): wheel(0, y, 65, 130, 44)
    for s in (-1, 1):
        box((s*452, 0, 86), (14, 540, 46), "yellow", 5)
        box((s*444, 0, 172), (16, 380, 14), "lens", 3)
        disc((s*400, s*250, 218), 76, 40, "black", n=32)
        box((0, s*301, 172), (520, 4, 12), "teal", 1)
        for x in (-120, 120): disc((x, s*130, 236), 60, 34, "steel", parent="Drive", n=28)
    box((0, 0, 262), (760, 480, 22), "alloy", 6, "Drive")
    for x in (-250, 0, 250): box((x, 0, 276), (60, 440, 6), "rubber", 2, "Drive")
    disc((360, -302, 200), 34, 12, "red", "Y")
    label("AGV 600 kg", (-250, -302, 135), 40, "blue")


def forklift():
    group("Drive", (220, 0, 95))
    box((-240, 0, 330), (420, 640, 520), "body", 36)
    box((-240, 0, 80), (420, 620, 50), "black", 10)
    box((-240, 0, 610), (330, 520, 50), "graphite", 18)
    for y in (-255, 255): wheel(-330, y, 60, 120, 60)
    for s in (-1, 1):
        box((30, s*210, 700), (70, 56, 1330), "graphite", 4)
        box((62, s*150, 640), (40, 40, 1180), "steel", 3)
        box((330, s*300, 55), (620, 70, 60), "graphite", 8)
        wheel(600, s*300, 42, 84, 56)
    for z in (420, 1330): box((30, 0, z), (56, 400, 50), "graphite", 4)
    disc((62, 0, 720), 60, 1050, "steel", n=28)
    box((104, 0, 210), (34, 420, 330), "steel", 5, "Drive")
    for s in (-1, 1):
        box((450, s*130, 95), (680, 104, 30), "steel", 6, "Drive")
        box((125, s*130, 220), (32, 104, 250), "steel", 4, "Drive")
    disc((-240, 0, 690), 96, 90, "black", n=36)
    disc((-240, 0, 690), 98, 16, "teal", n=36)
    box((-240, -322, 420), (260, 4, 120), "blue", 2)
    label("AMR FORK", (-240, -326, 420), 44, "white")
    disc((-390, -322, 545), 40, 14, "red", "Y")


def stacker():
    group("Drive", (0, 0, 420))
    box((0, 0, 14), (1800, 70, 28), "steel", 3)
    box((0, 0, 110), (1100, 220, 130), "blue", 10)
    for x in (-440, 440): wheel(x, 0, 78, 130, 70)
    for x in (-400, 400):
        box((x, 0, 1090), (110, 130, 1840), "blue", 6)
        for y in (-68, 68): box((x, y, 1090), (36, 10, 1800), "steel", 1)
    box((0, 0, 2030), (980, 150, 90), "blue", 8)
    box((0, 0, 2090), (1500, 36, 36), "steel", 2)
    box((-500, -120, 480), (150, 110, 620), "body", 8)
    geared(500, 110, 120, 120, 150)
    for x in (-316, 316): box((x, 0, 480), (50, 190, 300), "orange", 6, "Drive")
    box((0, 0, 370), (620, 200, 60), "orange", 8, "Drive")
    for x in (-150, 150):
        box((x, 0, 412), (100, 560, 22), "steel", 3, "Drive")
        box((x, 0, 430), (76, 620, 14), "alloy", 2, "Drive")
    for x in (-200, 200): disc((x, 0, 1290), 14, 1420, "graphite", n=12)
    label("ASRS", (0, -78, 2030), 60, "white")


def rack():
    for x in (-900, 0, 900):
        for y in (-300, 300):
            box((x, y, 900), (56, 44, 1800), "blue", 2)
            box((x, y, 5), (110, 100, 10), "steel", 1)
            for z in range(100, 1750, 110): box((x, y-22.5 if y < 0 else y+22.5, z), (16, 1.5, 38), "black", 0)
        for i in range(4):
            z = 120+i*420
            a, b = ((x, -280, z), (x, 280, z+380)) if i % 2 else ((x, 280, z), (x, -280, z+380))
            brace(a, b, 22, "blue")
    for z in (240, 780, 1320):
        for y in (-300, 300):
            for x in (-450, 450): box((x, y, z), (844, 40, 84), "orange", 2)
        for x in (-450, 450):
            for dx in (-280, 0, 280): box((x+dx, 0, z+46), (70, 610, 8), "steel", 1)
    for x, z, c in ((-450, 290, "tote"), (450, 830, "kraft"), (-450, 1370, "kraft"), (450, 290, "kraft")):
        box((x, 0, z+165), (560, 460, 330), c, 6)
    label("A-01", (-450, -322, 240), 40, "white")


def elevator():
    group("Drive", (0, 0, 420))
    frame(760, 720, 1900, 60, "alloy")
    for y in (-250, 250):
        box((-310, y, 960), (30, 34, 1700), "steel", 2)
        disc((-270, y, 960), 14, 1660, "graphite", n=12)
    box((-250, 0, 420), (50, 560, 260), "trim", 6, "Drive")
    for s in (-1, 1): box((30, s*250, 330), (560, 44, 70), "trim", 4, "Drive")
    for x in range(-200, 281, 80): disc((x, 0, 352), 54, 450, "alloy", "Y", "Drive", 28)
    geared(110, 0, 1960, 150, 210)
    disc((160, 0, 1960), 130, 70, "steel", "X", n=36)
    for z in (330, 1350):
        box((420, -300, z-40), (90, 40, 90), "yellow", 4)
        box((420, 300, z-40), (90, 40, 90), "yellow", 4)
    box((0, -362, 1820), (420, 5, 110), "blue", 2)
    label("LIFTER", (0, -366, 1820), 64, "white")


def chainconv():
    group("Drive", (510, 0, 262))
    for y in (-230, 230):
        box((0, y, 230), (1040, 50, 90), "trim", 5)
        box((0, y, 284), (1020, 30, 10), "black", 1)
        for i in range(34):
            x = -495+i*30
            box((x, y, 294), (22, 26, 12), "steel" if i % 2 else "alloy", 0)
        for x in (-510,): disc((x, y, 262), 66, 34, "steel", "Y", n=18)
        for x in (-400, 400):
            box((x, y, 100), (60, 60, 180), "graphite", 3)
            foot(x, y, 80, 24)
    for x in (-300, 300): box((x, 0, 215), (50, 420, 50), "graphite", 3)
    disc((510, 0, 262), 34, 540, "alloy", "Y", "Drive", 28)
    for y in (-230, 230):
        disc((510, y, 262), 58, 22, "steel", "Y", "Drive", 28)
        for i in range(12):
            a = i*pi/6
            tooth = box((510+31*cos(a), y, 262+31*sin(a)), (10, 16, 9), "steel", 1, "Drive")
            tooth.rotation_euler.y = -a
    box((510, 0, 262), (52, 60, 12), "orange", 2, "Drive")
    box((440, -90, 190), (130, 120, 120), "blue", 10)
    geared(375, -90, 190, 110, 150, "blue")
    label("CHAIN CONVEYOR", (0, -256, 230), 34, "white")


def diverter():
    group("Drive", (-180, 190, 180))
    box((0, 0, 80), (600, 330, 26), "graphite", 3)
    for x in range(-260, 261, 65): disc((x, 0, 122), 50, 320, "alloy", "Y", n=28)
    for y in (-172, 172): box((0, y, 116), (600, 20, 70), "trim", 3)
    for x in (-250, 250):
        for y in (-150, 150): foot(x, y, 50, 68)
    box((-180, 236, 100), (150, 120, 160), "blue", 9)
    disc((-180, 190, 186), 88, 20, "steel", n=36)
    disc((-180, 190, 214), 74, 40, "orange", parent="Drive", n=36)
    box((20, 190, 214), (360, 24, 74), "orange", 8, "Drive")
    box((20, 176, 214), (350, 5, 60), "black", 1, "Drive")
    disc((198, 190, 214), 44, 74, "rubber", parent="Drive", n=28)
    label("DIVERT", (30, -183, 116), 28, "white")


def tote():
    w, d, h, t = 600, 400, 280, 8
    box((0, 0, 8), (w-50, d-50, 16), "tote", 3)
    for s in (-1, 1):
        box((0, s*(d/2-22), h/2), (w-36, t, h-10), "tote", 2)
        box((s*(w/2-22), 0, h/2), (t, d-36, h-10), "tote", 2)
        box((0, s*(d/2-10), h-14), (w, 20, 28), "tote", 4)
        box((s*(w/2-10), 0, h-14), (20, d, 28), "tote", 4)
        for x in range(-240, 241, 80): box((x, s*(d/2-15), h/2-12), (9, 12, h-50), "tote", 2)
        for y in (-130, 130): box((s*(w/2-15), y, h/2-12), (12, 9, h-50), "tote", 2)
        box((s*(w/2-12), 0, h-64), (14, 130, 40), "black", 8)
    box((0, -d/2+4, 110), (150, 4, 70), "white", 1)
    for i in range(20): box((-55+i*5.8, -d/2+1, 116), ((1.4, 2.6, 3.4)[i % 3], 1.5, 38), "black", 0)


def crane():
    group("Drive", (-300, 0, 1270))
    for x in (-900, 900):
        for y in (-360, 360): brace((x, y, 60), (x, y*.35, 1330), 90, "yellow")
        box((x, 0, 60), (130, 900, 100), "yellow", 8)
        for y in (-380, 380): wheel(x, y, 45, 90, 50)
        box((x, 0, 640), (60, 520, 60), "yellow", 5)
    box((0, 0, 1380), (2000, 150, 40), "yellow", 4)
    box((0, 0, 1460), (2000, 30, 130), "yellow", 2)
    box((0, 0, 1530), (2000, 170, 36), "yellow", 4)
    label("5 t", (0, -18, 1460), 90, "black")
    box((-300, 0, 1320), (260, 230, 50), "graphite", 6, "Drive")
    for x in (-380, -220):
        for s in (-1, 1): disc((x, s*98, 1416), 58, 30, "steel", "Y", "Drive", 28)
        for s in (-1, 1): box((x, s*118, 1370), (60, 10, 110), "graphite", 3, "Drive")
    disc((-300, 0, 1220), 170, 300, "blue", "X", "Drive", 40, 4)
    disc((-120, 0, 1220), 130, 70, "graphite", "X", "Drive", 32)
    for y in (-26, 26): disc((-300, y, 950), 9, 420, "steel", parent="Drive", n=10, edge=.2)
    box((-300, 0, 720), (110, 90, 120), "yellow", 10, "Drive")
    pipe([(-300, 0, 670), (-300, 0, 630), (-250, 0, 590), (-290, 0, 535), (-345, 0, 575)], 26, "steel", "Drive")


def tank():
    for i in range(3):
        a = pi/6+i*2*pi/3
        disc((300*cos(a), 300*sin(a), 150), 60, 300, "inox", n=24)
        disc((300*cos(a), 300*sin(a), 8), 130, 16, "steel", n=28)
    disc((0, 0, 820), 800, 960, "inox", n=64, edge=2)
    dome((0, 0, 1300), 800, 170, "inox")
    dome((0, 0, 340), 800, 150, "inox", down=True)
    for z in (345, 820, 1295): disc((0, 0, z), 810, 14, "steel", n=64)
    disc((180, 0, 1455), 230, 40, "inox", n=40)
    disc((180, 0, 1485), 260, 20, "steel", n=40)
    for x, y in ((-190, 0), (-60, -210)):
        disc((x, y, 1465), 60, 120, "inox", n=28)
        flange((x, y, 1530), 120, "Z")
    disc((0, 0, 170), 90, 90, "inox", n=32)
    flange((0, 0, 118), 160, "Z")
    pipe([(-90, -416, 420), (-90, -440, 440), (-90, -440, 1220), (-90, -416, 1240)], 22, "lens")
    for z in (440, 1220): disc((-90, -430, z), 34, 40, "brass", "Y", n=6)
    label("TANK  V-101", (120, -408, 900), 66, "blue")
    for y in (-60, 60): pipe([(410, y, 330), (470, y, 360), (470, y, 1500), (400, y, 1540)], 20, "yellow")
    for z in range(420, 1460, 130): disc((470, 0, z), 18, 120, "yellow", "Y", n=12)


def reactor():
    group("Drive", (0, 0, 900))
    for i in range(4):
        a = pi/4+i*pi/2
        x, y = 330*cos(a), 330*sin(a)
        box((x, y, 260), (70, 70, 520), "graphite", 4)
        box((x, y, 8), (130, 130, 16), "steel", 2)
        box((x*.95, y*.95, 530), (120, 120, 24), "steel", 3)
    # Front opening shows the agitator inside the jacketed vessel.
    n, r = 48, 300
    arc = [-pi/2+pi*.2+i*(2*pi-pi*.4)/n for i in range(n+1)]
    vertices = [(q*cos(a), q*sin(a), z) for a in arc for q, z in ((r, 420), (r, 1000), (r-22, 1000), (r-22, 420))]
    faces = [(4*i+k, 4*i+4+k, 4*i+4+(k+1) % 4, 4*i+(k+1) % 4) for i in range(n) for k in range(4)]+[(0, 1, 2, 3), (4*n+3, 4*n+2, 4*n+1, 4*n)]
    mesh((0, 0, 0), vertices, faces, "inox", bevel=0)
    dome((0, 0, 420), 600, 150, "inox", down=True)
    for z in (425, 1000): ring((0, 0, z), 640, 560, 26, "steel")
    dome((0, 0, 1013), 600, 110, "inox")
    disc((0, 0, 250), 80, 70, "inox", n=28)
    flange((0, 0, 212), 140, "Z")
    for s in (-1, 1):
        disc((s*330, 0, 820 if s > 0 else 560), 50, 90, "inox", "X", n=24)
        flange((s*380, 0, 820 if s > 0 else 560), 110, "X")
    disc((0, 0, 1150), 130, 60, "graphite", n=36)
    box((0, 0, 1230), (170, 150, 120), "blue", 14)
    disc((0, 0, 1370), 160, 170, "blue", n=40)
    for i in range(16):
        a = i*pi/8
        rib = box((84*cos(a), 84*sin(a), 1370), (12, 4, 130), "blue", .5)
        rib.rotation_euler.z = a
    disc((0, 0, 1465), 168, 24, "graphite", n=40)
    disc((0, 0, 750), 34, 780, "alloy", parent="Drive", n=28)
    for level, reach in ((480, 210), (700, 190)):
        disc((0, 0, level), 70, 50, "steel", parent="Drive", n=28)
        for i in range(4):
            a = i*pi/2+pi/4
            blade = box((reach*.55*cos(a), reach*.55*sin(a), level), (reach, 62, 9), "orange" if i == 3 else "alloy", 2, "Drive")
            blade.rotation_euler = (.7, 0, a)
    disc((0, 0, 1088), 60, 40, "steel", parent="Drive", n=28)


def pump():
    group("Drive", (-30, 0, 170))
    box((-120, 0, 20), (740, 280, 40), "trim", 5)
    for x in (-450, 210):
        for y in (-110, 110): bolt((x, y, 40), 16)
    disc((160, 0, 170), 260, 100, "blue", "X", n=56, edge=12)
    disc((228, 0, 170), 120, 50, "blue", "X", n=36)
    flange((262, 0, 170), 170, "X", "blue", 20)
    disc((160, 62, 300), 84, 130, "blue", n=36)
    flange((160, 62, 372), 160, "Z", "blue", 20)
    box((160, 0, 60), (90, 200, 50), "blue", 6)
    disc((65, 0, 170), 150, 90, "blue", "X", n=40, edge=6)
    box((40, 0, 70), (70, 120, 70), "blue", 6)
    disc((-30, 0, 170), 32, 170, "alloy", "X", "Drive", 28)
    for x, c in ((-52, "steel"), (-8, "orange")): disc((x, 0, 170), 104, 34, c, "X", "Drive", 36)
    for i in range(6):
        a = i*pi/3
        disc((-30, 38*cos(a), 170+38*sin(a)), 14, 86, "graphite", "X", "Drive", 12)
    geared(-125, 0, 170, 200, 290, "blue")
    for y in (-76, 76): box((-270, y, 60), (200, 50, 50), "blue", 4)
    label("CENTRIFUGAL PUMP", (-120, -143, 20), 24, "white")


def butterfly():
    group("Drive", (0, 0, 120))
    ring((0, 0, 120), 240, 164, 56, "blue", "X")
    ring((0, 0, 120), 172, 156, 60, "rubber", "X")
    for i in range(8):
        a = (i+.5)*pi/4
        disc((0, 102*cos(a), 120+102*sin(a)), 24, 60, "steel", "X", n=6)
    disc((0, 0, 120), 154, 12, "inox", "X", "Drive", 48, 2)
    disc((0, 0, 120), 20, 158, "steel", parent="Drive", n=24)
    disc((0, 0, 262), 52, 70, "blue", n=28)
    disc((0, 0, 300), 20, 24, "steel", parent="Drive", n=4)
    actuator(0, 0, 300)
    label("DN150", (0, -53, 362), 24, "white")


def controlvalve():
    group("Drive", (0, 0, 262))
    disc((0, 0, 110), 130, 130, "trim", "X", n=44, edge=16)
    disc((0, 0, 110), 90, 260, "trim", "X", n=36)
    for x in (-140, 140): flange((x, 0, 110), 180, "X", "trim", 20)
    disc((0, 0, 188), 110, 40, "trim", n=36)
    flange((0, 0, 214), 140, "Z", "steel", 18)
    for x in (-50, 50): box((x, 0, 312), (16, 36, 190), "trim", 3)
    box((0, 0, 404), (130, 60, 18), "trim", 3)
    disc((0, 0, 305), 16, 170, "alloy", parent="Drive", n=20)
    box((0, 0, 318), (52, 34, 20), "orange", 3, "Drive")
    box((38, -24, 318), (30, 6, 5), "red", .5, "Drive")
    box((56, -20, 318), (7, 3, 100), "white", .3)
    for i in range(9): box((56, -22, 278+i*10), (6, 1, 1.4), "black", 0)
    disc((0, 0, 424), 280, 22, "blue", n=56, edge=5)
    dome((0, 0, 434), 264, 60, "blue")
    disc((0, 0, 500), 30, 24, "brass", n=6)
    box((-94, 0, 320), (72, 90, 110), "body", 8)
    disc((-94, -47, 338), 40, 6, "white", "Y", n=28)
    pipe([(-94, 0, 376), (-94, 0, 460), (-60, 0, 530), (0, 0, 512)], 8, "copper")
    label("CV-201", (0, -67, 110), 22, "white")


def fan():
    group("Drive", (0, -30, 420))
    box((0, 60, 26), (760, 560, 52), "trim", 6)
    # Clockwise scroll from the cutoff at the right, opening into a horizontal outlet at the top.
    n = 40
    arc = [((230+90*i/n)*cos(-i/n*1.5*pi), (230+90*i/n)*sin(-i/n*1.5*pi)) for i in range(n+1)]
    outline = arc+[(330, 320), (330, 40)]
    k = len(outline)
    back = [(x, y, z) for y in (105, 115) for x, z in outline]
    mesh((0, 0, 420), back, [tuple(range(k)), tuple(range(k, 2*k))]+[(i, (i+1) % k, (i+1) % k+k, i+k) for i in range(k)], "blue", bevel=0)
    inlet = [(165*x/(x*x+z*z)**.5, 165*z/(x*x+z*z)**.5) for x, z in outline]
    front = [(x, y, z) for y in (-115, -105) for x, z in outline+inlet]
    m, faces = 2*k, []
    for i in range(k):
        j = (i+1) % k
        faces += [(i, j, k+j, k+i), (m+i, m+j, m+k+j, m+k+i), (i, j, m+j, m+i), (k+i, k+j, m+k+j, m+k+i)]
    mesh((0, 0, 420), front, faces, "blue", bevel=0)
    # The rolled shell runs from the outlet floor around to its top edge.
    route = outline[-1:]+outline[:-1]
    shell = [(x*q, y, z*q) for x, z in route for q, y in ((1, -110), (1, 110), (.98, 110), (.98, -110))]
    last = 4*(k-1)
    faces = [(4*i+c, 4*i+4+c, 4*i+4+(c+1) % 4, 4*i+(c+1) % 4) for i in range(k-1) for c in range(4)]
    mesh((0, 0, 420), shell, faces+[(0, 1, 2, 3), (last, last+1, last+2, last+3)], "blue", bevel=0)
    for z in (450, 755): box((338, 0, z), (16, 260, 24), "steel", 1)
    for y in (-125, 125): box((338, y, 602), (16, 24, 330), "steel", 1)
    ring((0, -128, 420), 360, 320, 30, "steel", "Y")
    disc((0, -20, 420), 300, 8, "alloy", "Y", "Drive", 48)
    ring((0, -96, 420), 310, 240, 6, "alloy", "Y", "Drive")
    for i in range(20):
        a = i*pi/10
        blade = box((136*cos(a), -58, 420+136*sin(a)), (32, 74, 4), "orange" if i == 0 else "alloy", .4, "Drive")
        blade.rotation_euler.y = -a+.6
    disc((0, -40, 420), 80, 50, "steel", "Y", "Drive", 32)
    disc((0, 60, 420), 36, 200, "alloy", "Y", "Drive", 28)
    box((0, 230, 180), (280, 210, 260), "trim", 6)
    disc((0, 250, 420), 220, 200, "graphite", "Y", n=44)
    disc((0, 356, 420), 226, 18, "black", "Y", n=44)
    box((0, 250, 540), (100, 90, 50), "graphite", 5)
    for x in (-260, 260): box((x, 0, 150), (50, 210, 200), "trim", 4)
    label("FAN", (0, -117, 650), 44, "white")


def heatex():
    for x in (-170, 210): box((x, 0, 330), (36, 330, 640), "blue", 4)
    for i in range(38): box((-146+i*9, 0, 330), (5, 290, 590), "inox" if i % 2 else "steel", 0)
    for z in (30, 650): disc((60, 0, z), 34, 560, "steel", "X", n=24)
    box((340, 0, 340), (30, 90, 680), "blue", 4)
    for y in (-180, 180):
        for z in (110, 330, 550):
            disc((20, y, z), 20, 470, "alloy", "X", n=16)
            for x in (-200, 242): disc((x, y, z), 36, 18, "steel", "X", n=6)
    for y in (-90, 90):
        for z, c in ((130, "blue"), (530, "red")):
            disc((-215, y, z), 76, 70, "inox", "X", n=32)
            flange((-256, y, z), 140, "X")
            ring((-244, y, z), 82, 76, 6, c, "X")
    for x in (-170, 210): box((x, 0, 8), (90, 360, 16), "graphite", 2)
    label("PLATE HEAT EXCHANGER", (20, -146, 330), 22, "trim")


def flowmeter():
    disc((0, 0, 110), 116, 260, "blue", "X", n=48, edge=4)
    disc((0, 0, 110), 150, 130, "blue", "X", n=48, edge=8)
    for x in (-138, 138): flange((x, 0, 110), 200, "X", "blue", 22)
    ring((-151, 0, 110), 120, 100, 6, "rubber", "X")
    ring((151, 0, 110), 120, 100, 6, "rubber", "X")
    disc((0, 0, 210), 46, 60, "blue", n=28)
    disc((0, 0, 290), 130, 130, "body", "Y", n=44, edge=8)
    disc((0, -68, 290), 116, 12, "graphite", "Y", n=44)
    box((0, -75, 294), (78, 3, 46), "screen", 2)
    label("12.8 m3/h", (0, -77.5, 298), 13, "lens")
    for x in (-18, 0, 18): disc((x, -75, 260), 9, 3, "body", "Y", n=16)
    for s in (-1, 1): disc((s*30, 40, 222), 24, 34, "black", n=8)
    mesh((0, -76, 150), [(-26, 0, -6), (8, 0, -6), (8, 0, -16), (30, 0, 0), (8, 0, 16), (8, 0, 6), (-26, 0, 6)], [(0, 1, 2, 3, 4, 5, 6)], "white", bevel=0)


def leveltx():
    flange((0, 0, 100), 160, "Z", "inox", 18)
    lathe((0, 0, 0), [(0, 91), (24, 91), (30, 60), (50, 0), (46, 0), (20, 60), (0, 66)], "inox", segments=36)
    disc((0, 0, 128), 52, 40, "steel", n=6)
    disc((0, 0, 162), 60, 34, "graphite", n=32)
    disc((0, 0, 212), 118, 72, "blue", n=44, edge=8)
    disc((0, 0, 256), 112, 18, "graphite", n=44)
    disc((0, 0, 267), 84, 4, "screen", n=40)
    for s in (-1, 1): disc((s*68, 0, 200), 26, 30, "black", "X", n=8)
    box((0, -60, 210), (60, 2, 26), "alloy", .5)
    label("RADAR", (0, -62, 210), 13, "black")


def pressuretx():
    disc((0, 0, 14), 22, 28, "inox", n=20)
    disc((0, 0, 40), 42, 26, "inox", n=6)
    disc((0, 0, 78), 34, 54, "steel", n=28)
    disc((0, 0, 150), 104, 96, "blue", "Y", n=44, edge=6)
    for s in (-1, 1): disc((0, s*54, 150), 108, 18, "graphite", "Y", n=44)
    disc((0, -64, 150), 84, 3, "screen", "Y", n=40)
    label("0.60", (0, -66.5, 156), 22, "lens")
    label("MPa", (0, -66.5, 134), 11, "white")
    for s in (-1, 1): disc((s*60, 0, 150), 30, 30, "black", "X", n=8)
    box((0, 0, 206), (54, 40, 8), "alloy", 1)


def pipe_straight():
    disc((0, 0, 100), 114, 580, "inox", "X", n=48, edge=.4)
    for x in (-292, 292): flange((x, 0, 100), 200, "X", "inox", 18)
    for x in (-302, 302): ring((x, 0, 100), 130, 104, 2, "rubber", "X")
    for x in (-150, 150):
        box((x, 0, 22), (50, 130, 44), "graphite", 3)
        ring((x, 0, 100), 126, 114, 26, "steel", "X")
    mesh((0, -58, 100), [(-60, 0, -10), (25, 0, -10), (25, 0, -24), (64, 0, 0), (25, 0, 24), (25, 0, 10), (-60, 0, 10)], [(0, 1, 2, 3, 4, 5, 6)], "green", bevel=0)


pipe_straight.__name__ = "pipeline"


def elbow():
    # Quarter torus from the +X face to the +Z face.
    n, m, big, r = 20, 40, 190, 57
    vertices = []
    for i in range(n+1):
        a = i*pi/2/n
        for j in range(m):
            b = j*2*pi/m
            q = big+r*cos(b)
            vertices.append((big-q*sin(a), r*sin(b), 100+big-q*cos(a)))
    faces = [(i*m+j, (i+1)*m+j, (i+1)*m+(j+1) % m, i*m+(j+1) % m) for i in range(n) for j in range(m)]
    faces += [tuple(range(m)), tuple(range((n+1)*m-1, n*m-1, -1))]
    bend = mesh((0, 0, 0), vertices, faces, "inox", bevel=0)
    for polygon in bend.data.polygons: polygon.use_smooth = len(polygon.vertices) == 4
    flange((198, 0, 100), 200, "X", "inox", 18)
    flange((0, 0, 298), 200, "Z", "inox", 18)
    ring((208, 0, 100), 130, 104, 2, "rubber", "X")
    ring((0, 0, 308), 130, 104, 2, "rubber", "Z")


def injection():
    group("Drive", (-330, 0, 520))
    box((0, 0, 170), (2000, 560, 340), "machine", 14)
    box((0, 0, 30), (1960, 520, 60), "trim", 6)
    for x in (-840, 0, 840): box((x, 0, 352), (120, 520, 24), "steel", 2)
    box((-880, 0, 560), (90, 480, 420), "trim", 8)
    box((-90, 0, 560), (100, 480, 420), "trim", 8)
    for y in (-190, 190):
        for z in (400, 720): disc((-490, y, z), 48, 860, "alloy", "X", n=28)
    box((-330, 0, 560), (90, 470, 410), "blue", 8, "Drive")
    box((-255, 0, 560), (60, 260, 240), "steel", 3, "Drive")
    box((-170, 0, 560), (60, 260, 240), "alloy", 3)
    disc((-525, 0, 560), 100, 300, "steel", "X", "Drive", 36)
    disc((-720, 0, 560), 150, 230, "graphite", "X", n=40)
    disc((-860, 0, 560), 170, 120, "graphite", "X", n=40)
    disc((210, 0, 560), 120, 500, "steel", "X", n=40)
    for x in range(20, 440, 84): disc((x, 0, 560), 146, 56, "copper", "X", n=40)
    box((580, 0, 560), (260, 330, 300), "machine", 12)
    geared(960, 0, 560, 200, 240)
    lathe((500, 0, 700), [(0, 0), (60, 0), (170, 220), (170, 340), (160, 340), (160, 224), (50, 12), (0, 12)], "inox", segments=4)
    box((-490, 262, 640), (780, 14, 560), "glass", 6)
    box((760, -290, 600), (220, 50, 300), "graphite", 8)
    box((760, -318, 640), (180, 6, 150), "screen", 3)
    label("INJECTION MOLDING", (280, -283, 180), 72, "trim")
    box((280, -282, 265), (900, 3, 18), "blue", 1)


def extruder():
    group("Drive", (180, 0, 420))
    box((0, 0, 150), (1400, 340, 300), "machine", 12)
    box((0, 0, 24), (1360, 300, 48), "trim", 5)
    # Cutaway trough shows the turning screw between the barrel supports.
    for y in (-68, 68): box((180, y, 420), (820, 20, 80), "steel", 3)
    box((180, 0, 344), (820, 156, 24), "steel", 3)
    for x in range(-170, 540, 140):
        for s in (-1, 1): box((x, s*90, 408), (96, 26, 110), "copper", 4)
    disc((180, 0, 420), 56, 830, "alloy", "X", "Drive", 28)
    turns, steps, r0, r1 = 10, 20, 26, 54
    n = turns*steps
    verts = []
    for i in range(n+1):
        a, x = i*2*pi/steps, -390+780*i/n
        verts += [(x-4, r0*cos(a), r0*sin(a)), (x-4, r1*cos(a), r1*sin(a)), (x+4, r1*cos(a), r1*sin(a)), (x+4, r0*cos(a), r0*sin(a))]
    fs = [(4*i+c, 4*i+4+c, 4*i+4+(c+1) % 4, 4*i+(c+1) % 4) for i in range(n) for c in range(4)]
    mesh((180, 0, 420), verts, fs, "brass", "Drive", 0)
    disc((640, 0, 420), 200, 100, "graphite", "X", n=40)
    lathe((690, 0, 420), [(0, 0), (80, 0), (44, 80), (30, 80), (30, 0)], "steel", "X", segments=36)
    box((-330, 0, 430), (220, 250, 260), "blue", 14)
    geared(-440, 0, 430, 190, 240, "blue")
    lathe((-120, 0, 480), [(0, 0), (56, 0), (160, 190), (160, 280), (150, 280), (150, 194), (46, 10), (0, 10)], "inox", segments=4)
    label("EXTRUDER  D65", (120, -173, 170), 58, "trim")


def calender():
    group("Drive", (0, 0, 640))
    box((0, 0, 40), (560, 1000, 80), "trim", 8)
    for y in (-410, 410):
        box((0, y, 520), (420, 110, 900), "machine", 14)
        for z in (360, 640):
            box((0, y, z), (190, 124, 190), "graphite", 6)
            disc((0, y*1.16, z), 130, 26, "steel", "Y", n=36)
        disc((0, y, 1010), 130, 100, "steel", n=36)
        disc((0, y, 1070), 96, 40, "blue", n=32)
    box((0, 0, 930), (260, 720, 90), "machine", 8)
    disc((0, 0, 360), 270, 690, "inox", "Y", n=64, edge=2)
    disc((0, 0, 640), 270, 690, "inox", "Y", "Drive", 64, 2)
    disc((0, 0, 640), 80, 1010, "steel", "Y", "Drive", 32)
    for i in range(6):
        a = i*pi/3
        bolt((40*cos(a)*.6, -505, 640+40*sin(a)*.6), 9, "Y", "Drive")
    box((105, -352, 640), (34, 10, 14), "orange", 2, "Drive")
    for x in (-300, 300): disc((x, 0, 500), 80, 760, "alloy", "Y", n=36)
    for x in (-300, 300):
        for y in (-392, 392): box((x*.93, y, 500), (130, 24, 70), "graphite", 4)
    box((-300, 0, 541), (300, 560, 2), "cell", .2)
    box((300, 0, 541), (300, 560, 2), "cell", .2)
    label("CALENDER", (0, -467, 200), 58, "trim")


def dancer():
    group("Drive", (-150, 0, 330))
    box((0, 0, 12), (560, 420, 24), "trim", 4)
    for y in (-190, 190):
        box((-150, y, 200), (90, 26, 360), "graphite", 5)
        box((190, y, 160), (70, 26, 280), "graphite", 5)
        box((40, y*.88, 330), (400, 16, 44), "orange", 6, "Drive")
        disc((-150, y*.88, 330), 76, 20, "orange", "Y", "Drive", 32)
    disc((-150, 0, 330), 34, 400, "steel", "Y", "Drive", 28)
    disc((230, 0, 330), 76, 320, "alloy", "Y", "Drive", 44)
    for x, z in ((190, 210), (-60, 120)): disc((x, 0, z), 70, 350, "alloy", "Y", n=40)
    for y in (-190, 190): box((-60, y, 80), (60, 26, 130), "graphite", 4)
    disc((-150, 222, 330), 58, 44, "black", "Y", n=32)
    brace((-40, 206, 40), (60, 206, 200), 26, "steel")
    disc((-40, 206, 40), 40, 20, "trim", "Y")
    label("DANCER", (-150, -204.5, 230), 17, "white")


def mixer():
    group("Drive", (0, 0, 620))
    box((0, 0, 24), (1000, 640, 48), "trim", 6)
    for x in (-420, 420):
        box((x, 0, 340), (110, 300, 600), "machine", 12)
        disc((x*.86, 0, 620), 120, 40, "steel", "X", n=36)
    disc((0, 0, 620), 60, 760, "steel", "X", "Drive", 28)
    # Double cone drum.
    lathe((0, 0, 620), [(0, -330), (90, -330), (270, -90), (270, 90), (90, 330), (0, 330)], "inox", "Z", "Drive", 56)
    disc((0, 0, 620), 552, 24, "steel", parent="Drive", n=56)
    for z, c in ((955, "graphite"), (285, "graphite")): disc((0, 0, z), 210, 26, c, parent="Drive", n=40)
    disc((0, 0, 975), 60, 24, "orange", parent="Drive", n=28)
    geared(-475, 0, 620, 160, 200)
    box((420, -156, 500), (90, 8, 130), "screen", 2)
    disc((420, -160, 390), 40, 14, "red", "Y")
    label("BLENDER 200 L", (0, -322, 24), 34, "white")


def oven():
    group("Drive", (900, 0, 520))
    box((0, 0, 700), (1500, 760, 560), "machine", 18)
    box((0, 0, 1010), (1300, 500, 70), "graphite", 8)
    for x in (-450, 0, 450):
        disc((x, 0, 1090), 130, 120, "inox", n=36)
        disc((x, 0, 1160), 170, 20, "steel", n=36)
        box((x, -383, 740), (360, 8, 260), "graphite", 6)
        box((x, -388, 740), (280, 4, 180), "glass", 5)
        box((x+165, -396, 740), (14, 20, 120), "steel", 3)
    for x in (-752, 752): box((x, 0, 600), (8, 560, 200), "black", 2)
    for y in (-300, 300):
        box((0, y, 480), (1900, 40, 90), "steel", 4)
        for x in (-820, 0, 820): box((x, y, 225), (60, 60, 430), "graphite", 3)
    for z in (561, 479): box((0, 0, z), (1800, 520, 6), "alloy", 1)
    disc((-900, 0, 520), 82, 540, "steel", "Y", n=36)
    disc((900, 0, 520), 82, 540, "steel", "Y", "Drive", 36)
    disc((900, 0, 520), 30, 660, "alloy", "Y", "Drive", 24)
    box((900, -334, 536), (10, 10, 24), "orange", 1, "Drive")
    for i, t in enumerate(("120", "165", "140")):
        box((-450+i*450, -384, 905), (110, 6, 44), "screen", 2)
        label(t+" C", (-450+i*450, -388, 905), 26, "amber")




def screwconv():
    group("Drive", (0, 0, 300))
    for y in (-92, 92): box((0, y, 320), (1300, 8, 120), "inox", 1)
    # Rounded trough, open at the top.
    n, r = 18, 96
    vertices = [(x, q*cos(pi+i*pi/n), q*sin(pi+i*pi/n)) for i in range(n+1) for q, x in ((r, -650), (r, 650), (r-6, 650), (r-6, -650))]
    faces = [(4*i+c, 4*i+4+c, 4*i+4+(c+1) % 4, 4*i+(c+1) % 4) for i in range(n) for c in range(4)]
    mesh((0, 0, 262), vertices, faces, "inox", bevel=0)
    for x in (-650, 650): box((x, 0, 270), (14, 220, 230), "steel", 2)
    disc((0, 0, 300), 46, 1380, "steel", "X", "Drive", 28)
    turns, steps, r0, r1 = 8, 22, 22, 84
    n = turns*steps
    verts = []
    for i in range(n+1):
        a, x = i*2*pi/steps, -600+1200*i/n
        verts += [(x-3, r0*cos(a), r0*sin(a)), (x-3, r1*cos(a), r1*sin(a)), (x+3, r1*cos(a), r1*sin(a)), (x+3, r0*cos(a), r0*sin(a))]
    mesh((0, 0, 300), verts, [(4*i+c, 4*i+4+c, 4*i+4+(c+1) % 4, 4*i+(c+1) % 4) for i in range(n) for c in range(4)], "alloy", "Drive", 0)
    for x in (-420, 420):
        for y in (-80, 80): brace((x, y*1.5, 8), (x, y, 210), 34, "graphite")
        box((x, 0, 8), (90, 320, 16), "graphite", 2)
    box((540, 0, 120), (150, 150, 90), "inox", 4)
    box((740, 0, 300), (120, 130, 130), "blue", 10)
    geared(970, 0, 300, 130, 170, "blue")
    label("SCREW CONVEYOR", (0, -97, 340), 40, "trim")


def capper():
    group("Drive", (0, -70, 250))
    box((0, 40, 14), (360, 360, 28), "alloy", 4)
    box((0, 160, 280), (120, 70, 520), "body", 8)
    box((0, 50, 470), (150, 260, 110), "body", 10)
    disc((0, -70, 570), 96, 130, "graphite", n=40)
    disc((0, -70, 400), 90, 40, "trim", n=40)
    disc((0, -70, 330), 34, 120, "steel", parent="Drive", n=28)
    disc((0, -70, 286), 74, 60, "blue", parent="Drive", n=40, edge=3)
    lathe((0, -70, 216), [(24, 0), (40, 0), (46, 42), (0, 42), (0, 30), (24, 30)], "black", parent="Drive", segments=36)
    box((40, -70, 286), (8, 16, 44), "orange", 1, "Drive")
    disc((0, -70, 86), 66, 116, "film", n=40, edge=6)
    lathe((0, -70, 142), [(0, 0), (31, 0), (17, 32), (14, 46), (0, 46)], "film", segments=36)
    disc((0, -70, 196), 34, 20, "red", n=28)
    for x in (-62, 62): box((x, -70, 90), (44, 60, 40), "steel", 6)
    box((-130, 40, 420), (30, 60, 360), "steel", 3)
    pipe([(-130, 20, 600), (-90, -20, 560), (-56, -60, 300)], 18, "alloy")
    label("CAPPER", (0, -81.5, 480), 26, "blue")


def bagger():
    group("Drive", (0, -96, 330))
    frame(560, 620, 1100, 50, "alloy")
    box((0, 150, 760), (440, 300, 420), "body", 14)
    lathe((0, -110, 950), [(56, 0), (62, 0), (190, 170), (190, 250), (182, 250), (182, 174)], "inox", segments=40)
    ring((0, -110, 780), 126, 116, 350, "inox")
    lathe((0, -110, 900), [(62, 0), (68, 0), (120, 70), (114, 70)], "steel", segments=36)
    ring((0, -110, 480), 132, 126, 250, "film")
    for s in (-1, 1):
        box((s*86, -110, 700), (26, 40, 150), "black", 5)
        disc((s*180, -110, 330), 26, 420, "steel", "Y", n=20)
    box((0, -146, 330), (340, 40, 46), "orange", 4, "Drive")
    box((0, -122, 330), (320, 8, 26), "brass", 1, "Drive")
    box((0, -74, 330), (340, 40, 46), "graphite", 4)
    box((0, -110, 230), (150, 60, 150), "film", 20)
    brace((0, -240, 100), (0, -70, 175), 130, "steel")
    disc((0, 250, 480), 220, 360, "film", "X", n=44)
    box((190, -316, 760), (130, 14, 170), "graphite", 4)
    box((190, -325, 780), (106, 4, 90), "screen", 2)
    label("VFFS", (0, -4, 860), 60, "blue")


def starwheel():
    group("Drive", (0, 0, 150))
    box((0, 0, 60), (640, 560, 24), "alloy", 4)
    for x in (-270, 270):
        for y in (-230, 230): foot(x, y, 60, 48)
    disc((0, 0, 100), 130, 60, "steel", n=40)
    n, pockets = 144, 8
    points = []
    for i in range(n):
        a = i*2*pi/n
        phase = (a*pockets/(2*pi)) % 1
        depth = max(0, 1-((phase-.5)/.33)**2)**.5
        q = 205-52*depth
        points.append((q*cos(a), q*sin(a)))
    for z in (128, 188):
        vertices = [(x, y, z+h) for h in (-7, 7) for x, y in points]
        faces = [tuple(range(n-1, -1, -1)), tuple(range(n, 2*n))]+[(i, (i+1) % n, (i+1) % n+n, i+n) for i in range(n)]
        mesh((0, 0, 0), vertices, faces, "teal", "Drive", 0)
    disc((0, 0, 158), 120, 90, "alloy", parent="Drive", n=40)
    bolts((0, 0, 203), 40, 6, 11, parent="Drive")
    box((0, 30, 197), (18, 40, 6), "orange", 1, "Drive")
    # Outer guide covers the infeed to discharge half turn.
    k, inner, outer = 40, 216, 240
    arc = [pi*.05+i*pi*.9/k for i in range(k+1)]
    verts = [(q*cos(a), q*sin(a), z) for a in arc for q, z in ((inner, 140), (outer, 140), (outer, 176), (inner, 176))]
    mesh((0, 0, 0), verts, [(4*i+c, 4*i+4+c, 4*i+4+(c+1) % 4, 4*i+(c+1) % 4) for i in range(k) for c in range(4)]+[(3, 2, 1, 0), (4*k, 4*k+1, 4*k+2, 4*k+3)], "body", bevel=0)
    for a in (.5, pi/2, pi-.5): disc((228*cos(a), 228*sin(a), 106), 18, 70, "steel", n=16)


def bottle():
    lathe((0, 0, 0), [(0, 4), (24, 0), (32, 5), (33, 18), (31, 40), (33, 62), (33, 128), (30, 146), (14, 178), (13, 192), (0, 192)], "film", segments=48)
    disc((0, 0, 95), 67.5, 52, "blue", n=48, edge=.3)
    ring((0, 0, 182), 34, 25, 3, "film")
    disc((0, 0, 200), 30, 18, "red", n=36)
    for i in range(24):
        a = i*pi/12
        box((15*cos(a), 15*sin(a), 199), (1.6, 1.6, 14), "red", .2)
    label("WATER", (0, -34, 95), 8.5, "white")


def pcbrail():
    group("Drive", (270, 0, 214))
    for y in (-130, 130):
        box((0, y, 200), (600, 22, 70), "alloy", 3)
        box((0, y*.9, 226), (560, 8, 5), "black", .5)
        for x in (-270, -90, 90): disc((x, y*.9, 214), 26, 9, "steel", "Y", n=24)
        disc((270, y*.9, 214), 26, 9, "steel", "Y", "Drive", 24)
        for x in (-230, 230):
            box((x, y, 90), (40, 40, 150), "graphite", 3)
            foot(x, y, 60, 24)
    disc((270, 0, 214), 12, 310, "alloy", "Y", "Drive", 6)
    box((270, 0, 214), (18, 20, 8), "orange", 1, "Drive")
    box((0, 0, 120), (420, 230, 14), "graphite", 2)
    disc((270, -176, 214), 48, 66, "black", "Y", n=28)
    # Board travels between both edge belts.
    box((-20, 0, 231), (230, 226, 4), "green", .4)
    for x, y, w, d, h, c in ((-60, 30, 46, 46, 6, "black"), (30, 40, 30, 30, 5, "black"), (-70, -50, 34, 20, 8, "steel"),
                             (30, -40, 54, 24, 7, "black"), (70, 70, 12, 26, 12, "body"), (-10, -80, 40, 12, 12, "white")):
        box((x-10, y, 233+h/2), (w, d, h), c, .6)
    for i in range(18): box((-105+(i % 6)*34, (-20, 5, 84)[i//6], 234.5), (6, 3, 3), "brass" if i % 2 else "alloy", .2)
    label("SMT", (-150, -142, 200), 24, "blue")


def batterycell():
    box((0, 0, 49), (148, 27, 98), "blue", 3)
    box((0, 0, 98.5), (148, 27, 3), "alloy", .6)
    for x, c in ((-50, "copper"), (50, "alloy")):
        box((x, 0, 101), (26, 17, 3), "black", .5)
        box((x, 0, 104), (22, 14, 4), c, .6)
    disc((0, 0, 100.4), 13, 1.4, "steel", n=28)
    disc((22, 0, 100.4), 6, 1.4, "black", n=20)
    label("+", (50, -14.2, 86), 14, "white")
    label("-", (-50, -14.2, 86), 14, "white")
    label("LFP 3.2V 100Ah", (0, -14.2, 50), 11, "white")
    box((0, -13.9, 24), (30, .8, 18), "white", .1)


def cellwinder():
    group("Drive", (0, -60, 330))
    box((0, 100, 340), (820, 60, 660), "machine", 10)
    box((0, 180, 40), (840, 420, 80), "trim", 8)
    box((0, 240, 380), (560, 220, 420), "graphite", 10)
    disc((0, 50, 330), 230, 50, "steel", "Y", n=48)
    disc((0, 14, 330), 200, 30, "trim", "Y", "Drive", 48)
    box((0, -60, 330), (118, 130, 12), "steel", 4, "Drive")
    # Partly wound flat cell on the mandrel.
    n = 20
    outline = [(56+20*cos(a), 20*sin(a)) for a in [-pi/2+i*pi/n for i in range(n+1)]]
    outline += [(-x, -z) for x, z in outline]
    k = len(outline)
    mesh((0, -60, 330), [(x, y, z) for y in (-42, 42) for x, z in outline],
         [tuple(range(k)), tuple(range(2*k-1, k-1, -1))]+[(i, i+k, (i+1) % k+k, (i+1) % k) for i in range(k)], "cell", "Drive", 1)
    box((0, -104, 330), (30, 6, 8), "orange", 1, "Drive")
    for x, z, c in ((-290, 540, "copper"), (290, 540, "alloy"), (-290, 160, "white"), (290, 160, "white")):
        disc((x, -10, z), 190, 80, c, "Y", n=48)
        disc((x, -54, z), 60, 14, "graphite", "Y", n=32)
        disc((x, 50, z), 40, 60, "steel", "Y", n=24)
    for x, z in ((-140, 470), (140, 470), (-150, 230), (150, 230)):
        disc((x, -10, z), 40, 150, "alloy", "Y", n=28)
    label("WINDER", (0, 67, 610), 52, "trim")


def solarpanel():
    tilt = .52
    def tilted(x, along, up, dims, color, edge=.8):
        y, z = along*cos(tilt)-up*sin(tilt), 470+along*sin(tilt)+up*cos(tilt)
        part = box((x, y, z), dims, color, edge)
        part.rotation_euler.x = tilt
    tilted(0, 0, 0, (1700, 1000, 10), "white", 1)
    for s in (-1, 1):
        tilted(0, s*500, 0, (1720, 24, 36), "alloy", 2)
        tilted(s*850, 0, 0, (24, 1000, 36), "alloy", 2)
        tilted(0, s*240, -34, (1500, 40, 32), "steel", 2)
    for i in range(10):
        for j in range(6): tilted(-747+i*166, -407.5+j*163, 7, (156, 153, 5), "cell", 3)
    for i in range(10):
        for d in (-38, 38): tilted(-747+i*166+d, 0, 10, (3, 966, 1), "alloy", 0)
    for x in (-600, 600):
        brace((x, 330, 10), (x, 330, 610), 44, "steel")
        brace((x, -330, 10), (x, -330, 230), 44, "steel")
        box((x, 0, 14), (70, 860, 28), "steel", 3)
        brace((x, -200, 30), (x, 320, 420), 28, "steel")


def lightcurtain():
    for x in (-400, 400):
        box((x, 0, 6), (120, 120, 12), "steel", 2)
        for dx in (-44, 44):
            for y in (-44, 44): bolt((x+dx, y, 12), 9)
        box((x, 0, 480), (48, 52, 920), "yellow", 5)
        s = 1 if x < 0 else -1
        box((x+s*24.5, 0, 490), (2, 26, 860), "black", .4)
        for z in range(90, 910, 40): disc((x+s*26, 0, z), 11, 1.6, "red", "X", n=14, edge=0)
        box((x, 0, 946), (54, 58, 14), "black", 3)
        disc((x, -26.8, 900), 9, 2, "green", "Y", n=16)
        disc((x, -26.8, 878), 9, 2, "amber", "Y", n=16)
        disc((x, 34, 40), 18, 26, "black", "Y", n=8)
    for z in range(90, 910, 80): disc((0, 0, z), 1.6, 748, "red", "X", n=6, edge=0)


def safetydoor():
    group("Drive", (-430, 0, 600))
    for x in (-470, 470):
        box((x, 0, 600), (60, 60, 1200), "yellow", 3)
        box((x, 0, 6), (140, 120, 12), "steel", 2)
    box((0, 0, 1215), (1000, 60, 50), "yellow", 3)
    for x in (-405, 405): box((x, 0, 600), (36, 34, 1140), "graphite", 2, "Drive")
    for z in (48, 600, 1152): box((0, 0, z), (776, 34, 36), "graphite", 2, "Drive")
    for x in range(-340, 341, 68): box((x, 0, 600), (5, 6, 1080), "black", .3, "Drive")
    for z in range(110, 1130, 68): box((0, 0, z), (776, 6, 5), "black", .3, "Drive")
    for z in (220, 980):
        disc((-432, -10, z), 26, 110, "steel", n=20)
        box((-416, -22, z), (50, 8, 80), "steel", 1, "Drive")
    box((372, -44, 640), (30, 40, 170), "red", 6, "Drive")
    box((470, -48, 640), (60, 40, 190), "black", 6)
    disc((470, -70, 690), 14, 4, "green", "Y")
    box((0, -8, 860), (220, 4, 90), "amber", 2, "Drive")
    label("SAFETY DOOR", (0, -11, 860), 26, "black", "Drive")


if __name__ == "__main__":
    build_models((agv, forklift, stacker, rack, elevator, chainconv, diverter, tote, crane,
                  tank, reactor, pump, butterfly, controlvalve, fan, heatex, flowmeter, leveltx, pressuretx, pipe_straight, elbow,
                  injection, extruder, calender, dancer, mixer, oven, screwconv,
                  capper, bagger, starwheel, bottle, pcbrail, batterycell, cellwinder, solarpanel, lightcurtain, safetydoor))

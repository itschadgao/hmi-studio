"""Create the second field-device set, using the shared industrial model utilities."""
from pathlib import Path
import sys
from math import pi

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_industrial_library import box, disc, bolt, print_label as label, build_models


def proximity():
    # M18 body and mounting plate; active face +X at (22,0,52).
    box((-15, 0, 3), (68, 46, 6), 'steel', 1)
    box((-19, 0, 27), (5, 38, 47), 'alloy', 1)
    for y in (-16, 16): bolt((-38, y, 6), 5)
    disc((-8, 0, 52), 18, 54, 'steel', 'X', n=32)
    for x in (-28, -23, -18, -13, -8, -3, 2, 7, 12):
        disc((x, 0, 52), 19, 1, 'alloy', 'X', n=24, edge=.1)
    for x in (-18, 8): disc((x, 0, 52), 27, 5, 'brass', 'X', n=6)
    disc((19, 0, 52), 18, 5, 'black', 'X')
    disc((21.8, 0, 52), 15, .4, 'teal', 'X')
    disc((-39, 0, 52), 14, 8, 'black', 'X')
    disc((-44, 0, 52), 11, 4, 'rubber', 'X')
    disc((-21, -9, 55), 3, 1, 'green', 'Y')


def limit():
    box((0, 0, 37), (40, 32, 60), 'blue', 3)
    box((0, 0, 6), (58, 46, 12), 'steel', 2)
    for x in (-22, 22):
        for y in (-16, 16): bolt((x, y, 12), 5)
    box((0, 0, 69), (36, 30, 8), 'iron', 2)
    disc((0, 0, 75), 13, 7, 'steel')
    arm = box((7, 0, 83), (31, 7, 6), 'steel', 1)
    arm.rotation_euler.y = -.35
    disc((21, 0, 91), 22, 8, 'graphite', 'Y')
    disc((21, -4.5, 91), 8, 1, 'alloy', 'Y')
    disc((0, 0, 3), 14, 8, 'black')
    box((0, -16.5, 38), (28, 1, 16), 'body', .3)
    label('LIMIT', (0, -17.2, 38), 5, 'black')


def vision():
    # Camera lens points +X, with front at (22, 0, 52).
    box((-24, 0, 3), (72, 64, 6), 'steel', 1.5)
    for x in (-50, 2):
        for y in (-25, 25): bolt((x, y, 6), 5)
    box((-28, 0, 46), (57, 45, 75), 'iron', 3)
    box((-29, -23, 46), (45, 2, 55), 'blue', 1)
    label('VISION', (-29, -24.2, 50), 7, 'white')
    for x, d, length, color in [(2, 38, 7, 'alloy'), (8, 34, 8, 'black'), (15, 29, 8, 'graphite'), (20, 25, 4, 'black'), (22, 20, .5, 'lens')]:
        disc((x, 0, 52), d, length, color, 'X', n=40)
    for z, c in [(66, 'green'), (58, 'amber')]: disc((-52, -23.8, z), 4, 1, c, 'Y')
    disc((-60, 0, 34), 16, 9, 'black', 'X')
    disc((-65, 0, 34), 14, 3, 'steel', 'X', n=6)


def scale():
    box((0, 0, 14), (410, 310, 28), 'iron', 5)
    for x in (-175, 175):
        for y in (-125, 125):
            disc((x, y, 5), 35, 10, 'rubber')
            bolt((x, y, 29), 7)
    box((0, 0, 46), (450, 350, 20), 'alloy', 4)
    box((0, 0, 57), (434, 334, 2), 'steel', 1)
    for x in (-190, 190):
        for y in (-140, 140): bolt((x, y, 58), 6)
    box((0, -163, 31), (120, 7, 19), 'black', 2)
    box((0, -167, 32), (80, 2, 12), 'screen', 1)
    label('0.000 kg', (0, -168.2, 32), 8, 'lens')


def valvebank():
    box((0, 0, 8), (220, 75, 16), 'alloy', 2)
    for x in (-98, 98):
        for y in (-28, 28): bolt((x, y, 16), 6)
    box((0, 0, 34), (204, 65, 38), 'graphite', 2)
    for i in range(6):
        x = -75 + i * 30
        box((x, 0, 55), (27, 62, 42), 'body', 2)
        box((x, -31.5, 57), (25, 2, 35), 'blue', 1)
        disc((x, -34, 65), 4, 2, 'green', 'Y')
        label(str(i+1), (x, -33, 50), 7, 'white')
        for y in (-16, 16):
            disc((x, y, 78), 14, 7, 'brass', n=6)
            disc((x, y, 83), 11, 4, 'black')
            disc((x, y, 85.5), 6, 1, 'rubber')
    for x in (-106, 106): disc((x, 0, 34), 24, 8, 'steel', 'X', n=6)


def stacklight():
    box((0, 0, 4), (70, 70, 8), 'iron', 2)
    for x in (-25, 25):
        for y in (-25, 25): bolt((x, y, 8), 5)
    disc((0, 0, 35), 16, 55, 'steel')
    disc((0, 0, 65), 43, 9, 'black')
    for z, color in [(95, 'green'), (145, 'amber'), (195, 'red')]:
        disc((0, 0, z), 52, 43, color, n=48)
        disc((0, 0, z-23), 55, 4, 'black', n=48)
        for dz in (-12, 0, 12): disc((0, 0, z+dz), 53, 1, color, n=48, edge=.1)
    disc((0, 0, 220), 55, 8, 'black', n=48)
    disc((0, 0, 226), 43, 5, 'graphite', n=48)


def cabinet():
    box((0, 0, 485), (600, 350, 950), 'body', 8)
    box((0, 0, 25), (560, 320, 50), 'iron', 3)
    box((0, -177, 510), (570, 6, 910), 'steel', 4)
    box((0, -181, 510), (556, 3, 896), 'body', 3)
    for z in (160, 500, 840):
        box((-280, -185, z), (12, 8, 65), 'graphite', 2)
        disc((-280, -190, z), 6, 1, 'steel', 'Y')
    box((235, -188, 500), (18, 13, 105), 'iron', 4)
    disc((235, -196, 455), 13, 3, 'alloy', 'Y')
    for x, color in [(-60, 'red'), (0, 'amber'), (60, 'green')]:
        disc((x, -185, 850), 28, 7, 'black', 'Y')
        disc((x, -190, 850), 20, 5, color, 'Y')
    box((0, -184, 770), (150, 3, 40), 'white', 1)
    label('CONTROL', (0, -186, 770), 20, 'black')
    for i in range(9): box((0, -185, 120+i*9), (160, 3, 4), 'graphite', .5)


def panel():
    box((0, 0, 90), (260, 50, 180), 'iron', 5)
    box((0, -26, 90), (250, 4, 170), 'graphite', 3)
    box((0, -29, 96), (218, 4, 130), 'black', 2)
    box((0, -32, 96), (208, 2, 120), 'screen', 1)
    box((0, -33.2, 140), (190, .6, 18), 'teal', .2)
    label('HMI', (0, -34, 140), 9, 'white')
    for x in (-65, 0, 65):
        box((x, -33.4, 100), (52, .8, 40), 'blue', 2)
        disc((x, -34, 105), 14, 1, 'green', 'Y')
    for x in (-112, 112):
        for z in (18, 162): bolt((x, -30, z), 5, 'Y')


def fence():
    for x in (-480, 480):
        box((x, 0, 600), (40, 40, 1200), 'orange', 2)
        box((x, 0, 5), (85, 80, 10), 'iron', 2)
        for y in (-28, 28): bolt((x, y, 10), 7)
        box((x, 0, 1203), (44, 44, 6), 'black', 1)
    for z in (70, 1150): box((0, 0, z), (920, 30, 30), 'iron', 1)
    for x in range(-420, 421, 60): box((x, 0, 610), (5, 7, 1050), 'graphite', .3)
    for z in range(130, 1120, 60): box((0, 0, z), (920, 7, 5), 'graphite', .3)
    box((0, -7, 900), (180, 3, 85), 'amber', 2)
    label('CAUTION', (0, -9, 900), 26, 'black')


def pallet():
    # Common 1200 x 800 pallet with runners and spaced deck boards.
    for y in (-340, 0, 340): box((0, y, 23), (1200, 100, 46), 'brass', 2)
    for x in (-500, 0, 500):
        for y in (-340, 0, 340): box((x, y, 72), (100, 100, 52), 'brass', 2)
    for x in (-500, 0, 500): box((x, 0, 104), (100, 800, 12), 'alloy', 1)
    for y in (-345, -205, -65, 75, 215, 345):
        box((0, y, 124), (1200, 105, 28), 'brass', 2)
        for x in (-500, 0, 500):
            for dy in (-30, 30): disc((x, y+dy, 138.5), 4, 1, 'iron', n=10)


if __name__ == "__main__":
    build_models((proximity, limit, vision, scale, valvebank, stacklight, cabinet, panel, fence, pallet))

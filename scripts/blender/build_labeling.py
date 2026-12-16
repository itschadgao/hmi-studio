"""Build the labeling-line sample with Blender in background mode."""

import argparse
import json
import math
from pathlib import Path
import sys

import bpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
from build_pick_place import belt_texture, box, hose, material, merge_details, mesh_object, place, point, profile, tube
from hmi_vc_tags import check_scene, export_glb, tag

DEFAULTS = HERE.parents[1] / "hmi" / "plc_defaults" / "vsim" / "labeling"


def ribbon(name, route, z, width, surface, parent):
    vertices = [(x, y, z + height) for x, y in route for height in (-width / 2, width / 2)]
    faces = [(i, i + 2, i + 3, i + 1) for i in range(0, len(vertices) - 2, 2)]
    web = place(mesh_object(name, vertices, faces), name, (0, 0, 0), parent, surface)
    solid = web.modifiers.new("Backing thickness", "SOLIDIFY")
    solid.thickness = .0008
    return web


def build(output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    config = json.loads((DEFAULTS / "vsim.json").read_text(encoding="utf-8"))
    feed, head = (device["params"] for device in config["devices"])
    length = feed["length"] / 1000
    peel = head["at"] / 1000
    label_length = head["labelLength"] / 1000
    bottle_width = feed["partLength"] / 1000
    belt_top = .275

    aluminium = material("Satin extruded aluminium", (.57, .64, .71), .76, .32)
    steel = material("Graphite coated frame", (.067, .098, .135), .24, .45)
    machined = material("Brushed stainless steel", (.30, .36, .43), .73, .30)
    bright = material("Zinc plated fasteners", (.73, .79, .84), .84, .24)
    rubber = material("Textured conveyor belt", (.03, .04, .049), .02, .76)
    dark = material("Matte polymer", (.022, .034, .045), .05, .52)
    blue = material("Anodised blue housings", (.045, .166, .29), .53, .34)
    amber = material("Amber polycarbonate guides", (.63, .28, .052), .14, .38)
    lens = material("Status lens", (.028, .21, .081), .12, .32)
    bottle = material("Bottle PE shell", (.65, .75, .77), .08, .29)
    cap = material("Teal bottle closure", (.056, .31, .35), .19, .39)
    paper = material("Label paper", (.86, .84, .72), .01, .61)
    ink = material("Label teal ink", (.013, .41, .33), .01, .55)
    print_dark = material("Label graphite ink", (.026, .063, .081), .0, .63)
    details = []

    def panel(name, location, dims, surface, parent=None, bevel=.002):
        details.append(box(name, location, dims, surface, parent, bevel=bevel))

    def bolt(location, parent=None, axis="Z"):
        details.append(tube("Hex fixing", location, .004, .004, bright, parent, axis=axis, vertices=6))

    def sensor(device, input_name, position, parent=None):
        obj = box(f"{device}_sensor_{input_name}", position, (.024, .027, .029), dark, parent, bevel=.0035)
        tag(obj, device, "sensor")
        marker = box(f"{input_name} status lens", (.006, -.006, .015), (.008, .009, .0025), lens, obj, bevel=.001)
        marker["sensor_indicator"] = True
        panel("Sensor aperture", (0, .014, 0), (.012, .0015, .012), amber, obj, bevel=.001)
        return obj

    deck = box("Base deck", (length / 2, 0, .188), (.53, .423, .030), steel, bevel=.007)
    for side in (-1, 1):
        panel("Deck edge trim", (0, side * .209, 0), (.514, .006, .022), aluminium, deck)
        for end in (-1, 1):
            x, y = length / 2 + end * .219, side * .158
            profile("Bench upright", (x, y, .102), (.039, .042), .14, aluminium)
            details.append(tube("Adjustable foot", (x, y, .022), .028, .021, dark, vertices=20))
            details.append(tube("Foot threaded stem", (x, y, .037), .008, .021, bright, vertices=12))
            panel("Foot bracket", (x, y, .167), (.063, .059, .009), machined)
            bolt((x + side * .021, y, .173))
        panel("Lengthwise bench brace", (length / 2, side * .158, .068), (.422, .032, .036), machined)
    panel("Electrical enclosure", (length / 2, .104, .125), (.183, .105, .087), steel, bevel=.008)
    panel("Enclosure cover", (length / 2, .049, .126), (.167, .009, .070), machined)
    tube("Cable strain relief", (-.015, .104, .141), .009, .042, dark, axis="X")

    bed = box("Feed_Body", (length / 2, 0, belt_top - .054), (length + .145, .160, .054), steel, bevel=.005)
    tag(bed, "Feed", "body")
    belt_size = (length + .100, .114, .012)
    belt = box("Textured belt run", (0, 0, .048), belt_size, rubber, bed, bevel=0)
    belt_texture(belt, rubber, belt_size)
    for side in (-1, 1):
        y = side * .074
        profile("Conveyor side profile", (0, y, .030), (.030, .038), length + .135, aluminium, bed, axis="X")
        panel("Infill strip", (0, side * .090, .033), (length + .109, .003, .013), blue, bed)
        for x in (-.144, -.052, .070, .157):
            bolt((x, side * .091, .031), bed, "Y")
    for sign in (-1, 1):
        x = sign * (length / 2 + .039)
        roller = tube(f"Feed_Roller_{sign}", (x, 0, .035), .018, .140, machined, bed, axis="Y", vertices=24)
        tag(roller, "Feed", "belt", "-Z", math.degrees(length / .018), "rotate")
        for side in (-1, 1):
            panel("Belt bearing block", (x, side * .080, .027), (.043, .026, .039), machined, bed)
            bolt((x, side * .095, .027), bed, "Y")
    panel("Drive reducer", (.071, .104, .013), (.077, .062, .059), blue, bed, .004)
    details.append(tube("Conveyor motor", (.080, .140, .013), .027, .063, steel, bed, axis="X", vertices=24))
    for i in range(5):
        details.append(tube("Conveyor cooling fin", (.056 + .012 * i, .140, .013), .029, .004, aluminium, bed, axis="X", vertices=18))
    for index, x in enumerate((0, length)):
        tag(point(f"Feed_path_{index:03}", (x, 0, belt_top + .001)), "Feed", "path")

    for item, side in zip(feed["sensors"], (1, -1)):
        x = item["at"] / 1000
        panel("Photoeye foot", (x, side * .107, belt_top - .039), (.045, .037, .047), machined)
        profile("Photoeye mounting post", (x, side * .082, belt_top + .018), (.017, .017), .075, aluminium)
        eye = sensor("Feed", item["input"], (x, side * .053, belt_top + .049))
        details.append(hose("Photoeye cord", ((0, side * .007, 0), (0, side * .034, -.004),
                            (.016, side * .046, -.062), (.026, side * .043, -.111)), dark, eye))
        bolt((x + .016, side * .091, belt_top - .017))

    post_x = peel + .033
    profile("Labeler upright", (post_x, -.158, .326), (.050, .050), .245, aluminium)
    panel("Labeler foot plate", (post_x, -.158, .207), (.086, .078, .012), machined)
    for dx in (-.031, .031):
        for dy in (-.026, .026):
            bolt((post_x + dx, -.158 + dy, .216))
    head_body = box("Head_Module", (peel + .022, -.115, .410), (.092, .098, .091), blue, bevel=.007)
    tag(head_body, "Head", "body")
    panel("Service cover", (.002, -.051, .004), (.075, .008, .066), machined, head_body)
    for x in (-.030, .031):
        bolt((x, -.056, .023), head_body, "Y")
    panel("Peel blade backplate", (-.028, .057, -.046), (.078, .033, .066), machined, head_body)
    panel("Peel blade", (-.022, .080, -.053), (.011, .016, .050), bright, head_body, .001)
    details.append(tube("Application roller", (-.008, .083, -.053), .012, .052, dark, head_body, vertices=28))
    sensor("Head", "LabelReady", (.005, -.052, .033), head_body)
    sensor("Head", "LabelLow", (-.037, -.007, .052), head_body)
    panel("Reel mounting arm", (-.083, -.007, .013), (.110, .082, .022), steel, head_body)

    reel_r = .054
    reel = tube("Head_LabelReel", (-.105, -.010, .057), reel_r, .056, paper, head_body, vertices=56)
    tag(reel, "Head", "spin", "Y", math.degrees(label_length / reel_r), "rotate")
    details.append(tube("Upper roll flange", (0, 0, .030), .057, .005, machined, reel, vertices=56))
    details.append(tube("Lower roll flange", (0, 0, -.030), .058, .005, machined, reel, vertices=56))
    details.append(tube("Spindle locking knob", (0, 0, .036), .015, .011, dark, reel, vertices=26))
    details.append(tube("Spindle core", (0, 0, .043), .009, .005, bright, reel, vertices=16))
    for angle in (0, 2.1, 4.2):
        x, y = .040 * math.cos(angle), .040 * math.sin(angle)
        details.append(tube("Reel opening", (x, y, .033), .006, .001, dark, reel, vertices=14))
    for i, (x, y) in enumerate(((-.063, -.009), (-.044, .046), (.021, .048))):
        panel("Web roller bracket", (x, y, -.002), (.026, .030, .020), steel, head_body)
        details.append(tube(f"Web idler {i}", (x, y, .031), .010, .059, bright, head_body, vertices=24))
    ribbon("Label web", ((-.128, .037), (-.072, -.010), (-.061, -.018), (-.038, .036), (-.028, .046),
                         (-.031, .072), (-.022, .081)), .017, .044, paper, head_body)
    details.append(tube("Backing take-up spool", (.035, .034, .066), .027, .051, paper, head_body, vertices=36))
    details.append(tube("Backing spool cap", (.035, .034, .095), .029, .006, machined, head_body, vertices=36))
    ribbon("Backing web return", ((-.021, .080), (-.005, .073), (.009, .049), (.036, .053)), .016, .043, paper, head_body)

    template = point("Labeling_Bottle", (0, 0, 0))
    tag(template, "", "part_template")
    box("PE bottle body", (0, 0, .061), (bottle_width - .002, .052, .114), bottle, template, bevel=.009)
    box("Bottle shoulder", (0, 0, .115), (.070, .050, .024), bottle, template, bevel=.009)
    tube("Bottle neck", (0, 0, .132), .018, .023, bottle, template)
    tube("Screw closure", (0, 0, .145), .021, .020, cap, template, vertices=36)
    for i in range(24):
        angle = math.tau * i / 24
        panel("Closure rib", (.021 * math.cos(angle), .021 * math.sin(angle), .144), (.0024, .0024, .015), cap, template, .0004)
    tube("Closure seal ring", (0, 0, .132), .0213, .003, cap, template, vertices=36)
    label_x = bottle_width / 2 - .010 - label_length / 2
    face = box("Bottle_Label", (label_x, -.0264, .069), (label_length, .0012, .042), paper, template, bevel=.0005)
    tag(face, "", "label", "X")
    panel("Label colored header", (0, -.0007, .012), (label_length - .0018, .0005, .015), ink, face, .0002)
    panel("Label color band", (0, -.0007, -.018), (label_length - .0018, .0005, .005), ink, face, .0002)
    for i, width in enumerate((.0015, .0008, .0014, .001, .0017, .0008, .002, .0012)):
        panel("Label batch marks", (.007 + .002 * i, -.0007, -.004), (width, .0005, .014), print_dark, face, 0)
    for i, width in enumerate((.018, .014, .011)):
        panel("Label print lines", (-.0135, -.0007, .001 - i * .004), (width, .0005, .0015), print_dark, face, 0)

    merge_details(details)
    errors, warnings = check_scene(scene, bpy.context.evaluated_depsgraph_get())
    print(json.dumps({"errors": errors, "warnings": warnings}, ensure_ascii=True))
    if errors:
        raise RuntimeError("Invalid labeling-line scene: " + " / ".join(errors))
    output.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output / "labeling.blend"))
    export_glb(output / "scene.glb")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULTS)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    build(args.output.resolve())

"""Build the T046 flying-saw sample with Blender in background mode."""

import argparse
import json
import math
from pathlib import Path
import random
import sys

import bpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
from build_pick_place import box, hose, material, merge_details, mesh_object, place, point, profile, ring_faces, tube
from hmi_vc_tags import check_scene, export_glb, tag

DEFAULTS = HERE.parents[1] / "hmi" / "plc_defaults" / "vsim" / "flying_saw"


def blade_mesh(parent, surface):
    outline = []
    for i in range(36):
        for fraction, radius in ((0, .129), (.22, .138), (.40, .139), (.56, .128), (.76, .126)):
            angle = math.tau * (i + fraction) / 36
            outline.append((radius * math.cos(angle), radius * math.sin(angle)))
    verts = [(x, y, z) for x in (-.003, .003) for y, z in outline]
    return place(mesh_object("Saw_Blade", verts, list(ring_faces(len(outline), 2))), "Saw_Blade",
                 (0, 0, 0), parent, surface)


def blade_guard(parent, surface):
    verts, faces = [], []
    for i in range(29):
        angle = math.radians(-9 + i * 198 / 28)
        for x, radius in ((-.015, .103), (.015, .103), (.015, .155), (-.015, .155)):
            verts.append((x, radius * math.cos(angle), radius * math.sin(angle)))
        if i:
            for k in range(4):
                before = (i - 1) * 4
                faces.append((before + k, before + (k + 1) % 4, i * 4 + (k + 1) % 4, i * 4 + k))
    faces.extend(((3, 2, 1, 0), (112, 113, 114, 115)))
    return place(mesh_object("Blade guard", verts, faces), "Blade guard", (0, 0, .002), parent, surface, .0015)


def wood_texture(surface):
    width, height = 192, 64
    image = bpy.data.images.new("Longitudinal maple grain", width=width, height=height, alpha=False)
    rng = random.Random(4602)
    fibres = [rng.uniform(-.051, .051) for _ in range(height)]
    pixels = []
    for y in range(height):
        for x in range(width):
            band = .031 * math.sin(y * .76 + .84 * math.sin(x / 34 + y * .18))
            shade = .74 + fibres[y] + band + rng.uniform(-.015, .015)
            pixels.extend((shade, shade * .77, shade * .51, 1))
    image.pixels.foreach_set(pixels)
    image.pack()
    texture = surface.node_tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    surface.node_tree.links.new(texture.outputs["Color"], surface.node_tree.nodes["Principled BSDF"].inputs["Base Color"])


def board(name, position, length, surface):
    stock = box(name, position, (length, .186, .024), surface, offset=(length / 2, 0, .012), bevel=.0018)
    # Project UVs on the beveled geometry so modifiers never interpolate the exported UVs.
    bpy.ops.object.modifier_apply(modifier=stock.modifiers[0].name)
    uv = stock.data.uv_layers.new(name="Lengthwise grain")
    for loop in stock.data.loops:
        p = stock.data.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = (p.x, p.y / .186 + (p.z / .024) * .19 + .5)
    return stock


def build(output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    config = json.loads((DEFAULTS / "vsim.json").read_text(encoding="utf-8"))
    devices = {d["id"]: d["params"] for d in config["devices"]}
    feed = devices["Material"]["length"] / 1000
    outfeed = devices["Outfeed"]["length"] / 1000
    cut = devices["Saw"]["cut"]["at"] / 1000
    stroke = devices["Saw"]["stroke"] / 1000
    travel = (devices["Carriage"]["max"] - devices["Carriage"]["min"]) / 1000
    top = .562

    aluminium = material("Brushed extrusion", (.53, .62, .69), .75, .32)
    steel = material("Graphite painted steel", (.085, .119, .163), .24, .45)
    plates = material("Linear rail steel", (.28, .35, .43), .74, .29)
    chrome = material("Satin machined spindle", (.74, .81, .88), .82, .27)
    blade = material("Ground saw steel", (.73, .77, .81), .81, .31)
    rubber = material("Graphite roller lagging", (.035, .043, .052), .05, .74)
    aqua = material("Blue drive housings", (.045, .168, .27), .51, .36)
    amber = material("Amber powder-coated guard", (.66, .27, .034), .18, .37)
    lens = material("Input status lens", (.048, .24, .108), .14, .29)
    maple = material("Maple stock", (.68, .45, .21), .0, .53)
    wood_texture(maple)

    details = []

    def panel(name, location, dims, surface, parent=None, bevel=.003):
        details.append(box(name, location, dims, surface, parent, bevel=bevel))

    def bolt(location, parent=None, axis="Z"):
        details.append(tube("Hex fixing", location, .005, .004, chrome, parent, axis=axis, vertices=6))

    def bed(device, origin, span, driven=True):
        frame = point(device + "_Frame", (origin, 0, top))
        if driven:
            tag(frame, device, "body")
            for i, end in enumerate((0, span)):
                tag(point(f"{device}_path_{i:03}", (end, 0, 0), frame), device, "path")
        for side in (-1, 1):
            y = side * .157
            profile("Extruded side rail", (span / 2, y, -.051), (.057, .061), span, aluminium, frame, axis="X")
            panel("Rail infill", (span / 2, y + side * .030, -.048), (span - .045, .003, .025), aqua, frame)
            for x in (.09, span - .09):
                profile("Leg", (x, y, -.297), (.052, .053), .423, aluminium, frame)
                panel("Leg bracket", (x, y - side * .028, -.121), (.075, .016, .082), plates, frame)
                bolt((x, y - side * .040, -.128), frame, "Y")
                details.append(tube("Adjustable foot", (x, y, -top + .019), .036, .026, rubber, frame, vertices=18))
                details.append(tube("Foot screw", (x, y, -top + .044), .011, .032, chrome, frame, vertices=12))
            panel("Lower side brace", (span / 2, y, -.414), (span - .16, .040, .048), plates, frame)
        for x in (.11, span - .11):
            panel("Crossmember", (x, 0, -.108), (.073, .35, .045), steel, frame)
        roll_count = max(3, round(span / .129))
        for i in range(roll_count):
            x = span * (i + .5) / roll_count
            # The two halves leave the blade a clear slot through the support plane.
            for side in (-1, 1):
                roller = tube("Support roller", (x, side * .102, -.026), .026, .112,
                              rubber if device == "Material" else plates, frame, axis="Y", vertices=24)
                if driven and i in (0, roll_count - 1) and side == 1:
                    roller.name = f"{device}_Roller_{i}"
                    tag(roller, device, "belt", "-Z", math.degrees(span / .026), "rotate")
                else:
                    details.append(roller)
                bolt((x, side * .188, -.026), frame, "Y")
        if driven:
            x = span * .26
            panel("Drive gearbox", (x, -.212, -.094), (.100, .088, .074), aqua, frame, .007)
            details.append(tube("Drive motor", (x, -.255, -.093), .040, .107, steel, frame, axis="X", vertices=24))
            for index in range(5):
                details.append(tube("Cooling fin", (x - .038 + index * .017, -.255, -.093),
                                    .043, .004, plates, frame, axis="X", vertices=20))
            panel("Motor terminal cover", (x, -.255, -.047), (.054, .045, .020), aqua, frame)

    bed("Material", 0, feed)
    bed("Outfeed", feed, outfeed)
    bed("Runout", feed + outfeed, .93, driven=False)

    strip = board("Material_Stock", (0, 0, top), feed, maple)
    tag(strip, "Material", "body")
    strip["hmi_strip"] = True
    segment = board("Saw_Cut_Piece", (0, 0, 0), 1.0, maple)
    tag(segment, "", "part_template")
    segment["hmi_length"] = 1000.0

    rail_start, rail_end = cut - .237, cut + travel + .237
    for sign in (-1, 1):
        y = sign * .252
        midpoint, span = (rail_start + rail_end) / 2, rail_end - rail_start
        profile("Carriage guide support", (midpoint, y, .483), (.071, .072), span, aluminium, axis="X")
        panel("Hardened linear guide", (midpoint, y, .532), (span - .035, .042, .018), chrome, bevel=.002)
        for x in (rail_start + .034, rail_end - .034):
            panel("Guide stop", (x, y, .558), (.045, .059, .035), amber)
            bolt((x, y, .577))
            profile("Guide upright", (x, y, .252), (.048, .048), .434, aluminium)
            panel("Guide base", (x, y, .033), (.105, .080, .027), steel)
        for i in range(7):
            bolt((rail_start + .1 + (span - .2) * i / 6, y, .542))

    carriage = box("Carriage_Saddle", (cut, -.252, .556), (.245, .112, .035), aqua, bevel=.005)
    tag(carriage, "Carriage", "carriage", "X", travel)
    panel("Far slide block", (0, .504, 0), (.245, .112, .035), aqua, carriage)
    for y in (0, .504):
        for x in (-.080, .080):
            panel("Linear bearing", (x, y, -.027), (.061, .055, .022), plates, carriage, .004)
            bolt((x, y - .035, .018), carriage)
    panel("Tool column", (0, 0, .172), (.122, .093, .301), aluminium, carriage, .005)
    panel("Saw support console", (0, .065, .301), (.147, .217, .065), steel, carriage, .006)
    panel("Console access cover", (.074, .061, .294), (.012, .116, .065), amber, carriage)

    cylinder = box("Saw_Cylinder", (0, .173, .377), (.075, .079, .153), aqua, carriage, bevel=.005)
    tag(cylinder, "Saw", "body")
    for sign in (-1, 1):
        panel("Cylinder end cap", (0, 0, sign * .078), (.086, .086, .018), plates, cylinder)
        for x in (-.032, .032):
            bolt((x, -.028, sign * .088), cylinder)
    for index, y in enumerate((-.026, .024)):
        details.append(tube("Air port elbow", (.047, y, .047), .008, .021, chrome, cylinder, axis="X", vertices=12))
        details.append(hose("Pneumatic supply", ((.058, y, .047), (.111, y, .048),
                            (.086, y - .012, .149), (.019, y - .109, .123 - .016 * index)), aqua, cylinder))
    rod = tube("Saw_Rod", (0, .173, .253), .013, .153, chrome, carriage, offset=(0, 0, .065))
    tag(rod, "Saw", "rod", "-Y", stroke)
    spindle = point("Spindle center", (0, .079, -.029), rod)
    panel("Spindle yoke", (0, -.035, .033), (.106, .110, .058), plates, spindle, .005)
    details.append(tube("Saw motor housing", (-.064, -.024, .025), .046, .094, aqua, spindle, axis="X", vertices=28))
    for index in range(5):
        details.append(tube("Saw motor fin", (-.098 + index * .016, -.024, .025), .048, .004, steel, spindle, axis="X"))
    blade_guard(spindle, amber)
    disc = blade_mesh(spindle, blade)
    tag(disc, "Saw", "spin", "X", 360, "rotate")
    for sign in (-1, 1):
        details.append(tube("Blade flange", (sign * .009, 0, 0), .029, .012, chrome, disc, axis="X"))
        details.append(tube("Spindle fastening nut", (sign * .019, 0, 0), .013, .012, plates, disc, axis="X", vertices=6))
        for i in range(4):
            angle = math.tau * i / 4 + .24
            details.append(tube("Blade expansion hole", (sign * .0033, math.cos(angle) * .101, math.sin(angle) * .101),
                                .003, .001, steel, disc, axis="X", vertices=12))

    def sensor(device, label, location, parent=None):
        switch = box(f"{device}_sensor_{label}", location, (.029, .026, .021), rubber, parent)
        tag(switch, device, "sensor")
        marker = box(f"{label} LED", (.008, -.005, .011), (.009, .008, .002), lens, switch, bevel=.001)
        marker["sensor_indicator"] = True

    sensor("Saw", "BladeDown", (.043, -.038, -.064), cylinder)
    sensor("Saw", "BladeUp", (.043, -.038, .047), cylinder)
    sensor("Carriage", "InSync", (.078, -.051, .026), carriage)
    panel("Encoder mount", (.342, -.181, .598), (.081, .049, .058), plates)
    encoder = tube("Encoder wheel", (.342, -.074, top + .059), .034, .030, rubber, axis="Y")
    panel("Encoder arm", (0, -.055, .028), (.021, .124, .025), aluminium, encoder)
    sensor("Encoder", "MaterialRunning", (.382, -.195, .636))

    merge_details(details)
    errors, warnings = check_scene(scene, bpy.context.evaluated_depsgraph_get())
    print(json.dumps({"errors": errors, "warnings": warnings}, ensure_ascii=True))
    if errors:
        raise RuntimeError("Invalid flying-saw scene: " + " / ".join(errors))
    output.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output / "flying_saw.blend"))
    export_glb(output / "scene.glb")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULTS)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    build(args.output.resolve())

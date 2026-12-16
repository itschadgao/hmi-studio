"""Build the filling-line sample with Blender in background mode."""

import argparse
import json
import math
from pathlib import Path
import sys

import bpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
from build_pick_place import belt_texture, box, hose, material, merge_details, mesh_object, place, point, profile, ring_faces, tube
from hmi_vc_tags import check_scene, export_glb, tag

DEFAULTS = HERE.parents[1] / "hmi" / "plc_defaults" / "vsim" / "filling"


def bottle_wall(name, parent, surface):
    rings = ((.024, -.049), (.025, -.044), (.025, .024), (.023, .033), (.014, .043), (.013, .049))
    sides = 32
    vertices = [(r * math.cos(math.tau * j / sides), r * math.sin(math.tau * j / sides), z)
                for r, z in rings for j in range(sides)]
    obj = mesh_object(name, vertices, list(ring_faces(sides, len(rings))))
    for face in obj.data.polygons:
        face.use_smooth = len(face.vertices) == 4
    return place(obj, name, (0, 0, 0), parent, surface)


def build(output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    configuration = json.loads((DEFAULTS / "vsim.json").read_text(encoding="utf-8"))
    devices = {d["id"]: d["params"] for d in configuration["devices"]}
    feed, dose = devices["Feed"], devices["Doser"]
    length = feed["length"] / 1000
    feed_x, top = -.12, .464
    station = dose["at"] / 1000 - length / 2

    aluminium = material("Brushed profile aluminium", (.56, .63, .70), .78, .31)
    steel = material("Powder coated frame", (.095, .135, .185), .14, .45)
    cap = material("Machined plates", (.29, .34, .40), .65, .35)
    housing = material("Blue anodised actuators", (.047, .18, .30), .58, .33)
    chrome = material("Polished rod", (.73, .80, .86), .98, .15)
    rubber = material("Belt rubber", (.038, .048, .055), roughness=.82)
    polymer = material("Graphite covers", (.022, .031, .041), roughness=.56)
    hose_blue = material("Blue polyurethane air hose", (.024, .16, .36), .05, .37)
    trim = material("Teal tray liner", (.073, .27, .24), .12, .52)
    amber = material("Amber inspection lens", (.57, .232, .044), .08, .34)
    lens = material("Sensor status lens", (.033, .12, .071), .05, .30)
    glass = material("Clear PET bottle wall", (.46, .70, .76), .03, .22)
    glass.node_tree.nodes.get("Principled BSDF").inputs["Alpha"].default_value = .27
    glass.surface_render_method = "BLENDED"
    liquid = material("Blue-green fill", (.04, .43, .48), .02, .23)
    closure = material("Ivory bottle cap", (.72, .70, .62), .02, .42)
    details = []

    def plate(name, location, dims, surface, parent=None, bevel=.002):
        details.append(box(name, location, dims, surface, parent, bevel=bevel))

    def screw(location, parent=None, axis="Z"):
        details.append(tube("Hex fixing", location, .0042, .0038, chrome, parent, axis=axis, vertices=6))

    table = box("Bench top", (0, 0, .331), (.86, 1.03, .045), steel, bevel=.008)
    for side in (-1, 1):
        plate("Bench edge trim", (side * .427, 0, .002), (.009, 1.02, .025), cap, table)
        plate("Bench end trim", (0, side * .512, .002), (.85, .009, .025), cap, table)
        profile(f"Bench long brace {side}", (side * .349, 0, .105), (.040, .040), .85, aluminium, axis="Y")
        profile(f"Bench short brace {side}", (0, side * .422, .105), (.040, .040), .70, aluminium, axis="X")
        for end in (-1, 1):
            x, y = side * .349, end * .422
            profile(f"Bench leg {side} {end}", (x, y, .181), (.047, .047), .258, aluminium)
            tube(f"Adjustable foot {side} {end}", (x, y, .028), .032, .025, polymer)
            details.append(tube("Foot threaded stem", (x, y, .047), .008, .023, chrome, vertices=12))
            plate("Corner bracket upright", (x - side * .025, y, .135), (.006, .043, .049), cap)
            plate("Corner bracket base", (x - side * .042, y, .124), (.039, .043, .006), cap)
            screw((x - side * .029, y, .144), axis="X")

    bed = box("Feed_Body", (feed_x, 0, top - .046), (.205, length + .026, .041), steel)
    tag(bed, "Feed", "body")
    belt_size = (.157, length - .060, .016)
    belt = box("Belt upper run", (0, 0, .037), belt_size, rubber, bed, bevel=0)
    belt_texture(belt, rubber, belt_size)
    for side in (-1, 1):
        plate("Belt side plate", (side * .101, 0, .024), (.023, length + .02, .053), aluminium, bed)
        plate("Conveyor infill", (side * .111, 0, .020), (.006, length - .105, .029), housing, bed)
        for y in (-.32, .32):
            plate("Conveyor foot", (side * .077, y, -.034), (.038, .061, .068), cap, bed)
            screw((side * .116, y, .026), bed, "X")
        roller_y = side * (length / 2 - .019)
        roller = tube(f"Feed_Roller_{side}", (0, roller_y, .026), .020, .205, cap, bed, axis="X")
        tag(roller, "Feed", "belt", "-X", math.degrees(length / .020), "rotate")
        for edge in (-1, 1):
            plate("Bearing housing", (edge * .119, roller_y, .022), (.022, .050, .047), cap, bed, .004)
            details.append(tube("Bearing seal", (edge * .132, roller_y, .021), .013, .004, polymer, bed, axis="X"))
    plate("Gear reducer", (.151, -.365, -.003), (.073, .064, .061), cap, bed, .004)
    details.append(tube("Drive motor", (.203, -.365, -.003), .025, .069, steel, bed, axis="X"))
    for x in (.188, .201, .214, .227):
        details.append(tube("Motor cooling fin", (x, -.365, -.003), .027, .004, aluminium, bed, axis="X", vertices=16))
    for index, y in enumerate((-length / 2, length / 2)):
        tag(point(f"Feed_path_{index:03}", (feed_x, y, top + .049)), "Feed", "path")

    def eye(device, label, position, parent=None):
        obj = box(f"{device}_sensor_{label}", position, (.025, .025, .021), polymer, parent, bevel=.003)
        tag(obj, device, "sensor")
        indicator = box(f"{device}_{label}_LED", (.003, -.003, .011), (.010, .007, .002), lens, obj, bevel=.001)
        indicator["sensor_indicator"] = True
        return obj

    for i, sensor in enumerate(feed["sensors"]):
        y = sensor["at"] / 1000 - length / 2
        x = feed_x + (.112 if i == 1 else -.112)
        plate("Photoeye bracket", (x, y, top + .009), (.025, .034, .038), cap)
        eye("Feed", sensor["id"], (x, y, top + .026))

    for side in (-1, 1):
        px = -.04 + side * .337
        profile(f"Process upright {side}", (px, station, .611), (.065, .064), .514, aluminium)
        plate("Upright foot plate", (px, station, .361), (.108, .101, .014), cap, bevel=.003)
        for dx in (-.039, .039):
            for dy in (-.038, .038):
                screw((px + dx, station + dy, .370))
    profile("Gantry top beam", (-.04, station, .897), (.054, .070), .744, aluminium, axis="X")
    for side in (-1, 1):
        plate("Beam end cap", (-.04 + side * .374, station, .897), (.005, .071, .055), polymer)

    head = box("Head_Body", (feed_x, station, .791), (.080, .082, .176), housing, bevel=.005)
    tag(head, "Head", "body")
    plate("Head mounting plate", (0, 0, .085), (.115, .088, .017), cap, head)
    plate("Head front cap", (0, 0, -.090), (.095, .095, .020), cap, head)
    for x in (-.033, .033):
        for y in (-.034, .034):
            screw((x, y, -.102), head)
    rod = tube("Head_Rod", (feed_x, station, .702), .012, .130, chrome, offset=(0, 0, .057))
    tag(rod, "Head", "rod", "-Y", devices["Head"]["stroke"] / 1000)
    tube("Stainless fill nozzle", (0, 0, -.014), .008, .031, chrome, rod)
    for sign in (-1, 1):
        y = sign * .028
        details.append(tube("Pneumatic fitting", (.041, y, .043), .007, .016, chrome, head, axis="X", vertices=12))
        details.append(hose("Head air line", ((.047, y, .043), (.102, y, .043), (.111, y, .117), (.166, y + .021, .120)), hose_blue, head))
    eye("Head", "HeadDown", (.041, -.030, -.068), head)
    eye("Head", "HeadUp", (.041, -.030, .062), head)

    dosing = box("Valve manifold", (.132, station, .788), (.135, .095, .102), cap, bevel=.005)
    eye("Doser", "full", (.039, -.048, .039), dosing)
    for side in (-1, 1):
        x = side * .038
        plate("Valve coil", (x, -.009, .066), (.046, .045, .037), housing, dosing, .004)
        details.append(tube("Manifold port", (x, .001, -.056), .008, .016, chrome, dosing, vertices=12))
        details.append(hose("Valve line", ((x, .001, -.061), (x, .001, -.112), (x - .114, .033, -.080),
                            (x - .166, .035, -.044)), hose_blue, dosing))
    plate("Fill gauge", (.048, -.050, -.008), (.038, .010, .024), amber, dosing)

    clamp = box("Clamp_Body", (feed_x, station + .035, top + .067), (.150, .027, .038), housing)
    tag(clamp, "Clamp", "body")
    tag(point("Clamp_Attach", (0, -.030, 0), clamp), "Clamp", "attach")
    for side, role in ((-1, "finger_l"), (1, "finger_r")):
        finger = box("Clamp_" + role, (side * .052, -.035, -.009), (.020, .059, .029), aluminium, clamp, bevel=.003)
        tag(finger, "Clamp", role, "X" if side < 0 else "-X", .018)
        plate("Finger rubber pad", (-side * .012, -.016, 0), (.006, .027, .021), polymer, finger)
    eye("Clamp", "ClampClosed", (.040, -.012, .023), clamp)
    eye("Clamp", "ClampOpened", (-.041, -.012, .023), clamp)

    for device, x, y, axis in (("Reject", feed_x - .149, station, "X"), ("Gate", feed_x + .130, station + .066, "-X")):
        sign = 1 if axis == "X" else -1
        pos = top + .040
        body = box(device + "_Body", (x, y, pos), (.100, .055, .056), housing, bevel=.004)
        tag(body, device, "body")
        for end in (-1, 1):
            plate(device + " cap", (end * .048, 0, 0), (.017, .065, .064), cap, body)
        shaft = tube(device + "_Rod", (x + sign * .061, y, pos), .009, .123, chrome, body.parent,
                    axis="X", offset=(-sign * .061, 0, 0))
        tag(shaft, device, "rod", axis, devices[device]["stroke"] / 1000)
        box(device + " push plate", (0, 0, 0), (.013, .049, .032), polymer, shaft, bevel=.003)
        if device == "Reject":
            eye(device, "RejectOut", (sign * .030, -.020, .034), body)
            eye(device, "RejectBack", (-sign * .033, -.020, .034), body)
        else:
            eye(device, "GateBack", (-sign * .033, -.020, .034), body)
    chute = box("Reject tray", (feed_x + .243, station, top - .036), (.202, .177, .033), trim, bevel=.006)
    for sign in (-1, 1):
        plate("Tray side liner", (0, sign * .084, .024), (.202, .011, .022), aluminium, chute)
    plate("Tray end stop", (.097, 0, .022), (.012, .177, .026), aluminium, chute)

    template = point("Bottle_Template", (feed_x, -length / 2, top + .049))
    tag(template, "", "part_template")
    bottle_wall("PET bottle", template, glass)
    level = tube("Bottle_Liquid", (0, 0, -.042), .022, .069, liquid, template, offset=(0, 0, .0345), vertices=32)
    tag(level, "", "fill_level", "Y", dose["fullAt"], attribute=dose.get("attr", "fill"))
    marker = tube("Bottle Cap", (0, 0, .050), .015, .012, closure, template)
    marker["defect_indicator"] = True

    merge_details(details)
    bpy.ops.object.select_all(action="DESELECT")
    errors, warnings = check_scene(scene, bpy.context.evaluated_depsgraph_get())
    if errors:
        raise RuntimeError("\n".join(errors + warnings))
    output.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output / "filling.blend"), compress=True, relative_remap=False)
    if export_glb(output / "scene.glb") != {"FINISHED"}:
        raise RuntimeError("GLB export did not finish")
    print(f"HMI scene check: 0 errors, {len(warnings)} warnings")
    for warning in warnings:
        print(warning)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=DEFAULTS)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    build(args.output.resolve())

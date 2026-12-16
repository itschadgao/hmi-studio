"""Build the virtual commissioning sample. Run with Blender in background mode."""

import argparse
import json
import math
from pathlib import Path
import random
import sys

import bpy
from mathutils import Matrix, Vector

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
from hmi_vc_tags import check_scene, export_glb, tag

DEFAULTS = HERE.parents[1] / "hmi" / "plc_defaults" / "vsim" / "pick_place"


def material(name, color, metallic=0.0, roughness=0.48):
    result = bpy.data.materials.new(name)
    if result.node_tree is None:
        result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    result.diffuse_color = (*color, 1)
    return result


def place(obj, name, location, parent, surface=None, bevel=0):
    obj.name = name
    obj.parent = parent
    obj.location = location
    if surface is not None:
        obj.data.materials.append(surface)
    if bevel:
        edges = obj.modifiers.new("Machined edges", "BEVEL")
        edges.width = bevel
        edges.segments = 2
        obj.modifiers.new("Corner normals", "WEIGHTED_NORMAL")
    return obj


def box(name, location, dims, surface, parent=None, *, offset=(0, 0, 0), bevel=.004):
    bpy.ops.mesh.primitive_cube_add(size=1)
    obj = bpy.context.object
    obj.data.transform(Matrix.Translation(offset) @ Matrix.Diagonal((*dims, 1)))
    obj.data.uv_layers.remove(obj.data.uv_layers.active)
    return place(obj, name, location, parent, surface, bevel)


def axis_rotation(axis):
    if axis == "X":
        return Matrix.Rotation(math.pi / 2, 4, "Y")
    if axis == "Y":
        return Matrix.Rotation(math.pi / 2, 4, "X")
    return Matrix.Identity(4)


def tube(name, location, radius, length, surface, parent=None, *, axis="Z", offset=(0, 0, 0), vertices=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=length)
    obj = bpy.context.object
    obj.data.transform(Matrix.Translation(offset) @ axis_rotation(axis))
    obj.data.uv_layers.remove(obj.data.uv_layers.active)
    for polygon in obj.data.polygons:
        polygon.use_smooth = vertices > 6 and len(polygon.vertices) == 4
    return place(obj, name, location, parent, surface, min(.0015, radius * .13, length * .16))


def mesh_object(name, vertices, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def ring_faces(sides, rings):
    yield tuple(reversed(range(sides)))
    for i in range(rings - 1):
        a, b = i * sides, (i + 1) * sides
        for j in range(sides):
            k = (j + 1) % sides
            yield (a + j, a + k, b + k, b + j)
    yield tuple(range((rings - 1) * sides, rings * sides))


# The slot widens behind its lips to accept a T-nut.
T_SLOT = ((-.90, -1), (-.20, -1), (-.20, -.86), (-.39, -.86), (-.39, -.69),
          (.39, -.69), (.39, -.86), (.20, -.86), (.20, -1), (.90, -1))
CYLINDER_RIBS = ((-.91, -1), (-.70, -1), (-.61, -.90), (-.46, -.90), (-.36, -1),
                 (.36, -1), (.46, -.90), (.61, -.90), (.70, -1), (.91, -1))


def profile(name, location, section, length, surface, parent=None, *, axis="Z", side=T_SLOT):
    outline = []
    for angle in (0, 1, 2, 3):
        for u, v in side:
            rotated = ((u, v), (-v, u), (-u, -v), (v, -u))[angle]
            outline.append(tuple(rotated[i] * section[i] * .5 for i in (0, 1)))
    rotation = axis_rotation(axis)
    vertices = [rotation @ Vector((u, v, end * length * .5)) for end in (-1, 1) for u, v in outline]
    obj = mesh_object(name, vertices, list(ring_faces(len(outline), 2)))
    return place(obj, name, location, parent, surface, .0005)


def hose(name, points, surface, parent):
    a, b, c, d = map(Vector, points)
    vertices = []
    for i in range(17):
        t, s = i / 16, 1 - i / 16
        center = s**3 * a + 3 * s * s * t * b + 3 * s * t * t * c + t**3 * d
        tangent = (s * s * (b - a) + 2 * s * t * (c - b) + t * t * (d - c)).normalized()
        u = Vector((0, 1, 0)).cross(tangent).normalized()
        v = tangent.cross(u)
        for j in range(10):
            angle = math.tau * j / 10
            vertices.append(center + .0034 * (math.cos(angle) * u + math.sin(angle) * v))
    obj = mesh_object(name, vertices, list(ring_faces(10, 17)))
    for polygon in obj.data.polygons:
        polygon.use_smooth = len(polygon.vertices) == 4
    return place(obj, name, (0, 0, 0), parent, surface)


def belt_texture(belt, surface, dims):
    width, height = 128, 256
    image = bpy.data.images.new("Belt weave", width=width, height=height, alpha=False)
    grain = random.Random(4501)
    pixels = []
    for y in range(height):
        for x in range(width):
            weave = .012 if (x + 2 * (y % 2)) % 4 < 2 else -.006
            shade = .27 + weave + grain.uniform(-.022, .022)
            pixels.extend((shade * .82, shade * .92, shade, 1))
    image.pixels.foreach_set(pixels)
    image.pack()
    texture = surface.node_tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    surface.node_tree.links.new(texture.outputs["Color"], surface.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    uv = belt.data.uv_layers.new(name="Belt UV")
    for loop in belt.data.loops:
        position = belt.data.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = (position.x / dims[0] + .5, position.y / dims[1] + .5)


def merge_details(details):
    groups = {}
    for obj in details:
        groups.setdefault((obj.parent, obj.data.materials[0]), []).append(obj)
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    batches = []
    for (parent, surface), objects in groups.items():
        vertices, faces, smooth = [], [], []
        for obj in objects:
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh()
            start = len(vertices)
            transform = obj.matrix_basis
            vertices.extend(transform @ vertex.co for vertex in mesh.vertices)
            faces.extend(tuple(start + index for index in face.vertices) for face in mesh.polygons)
            smooth.extend(face.use_smooth for face in mesh.polygons)
            evaluated.to_mesh_clear()
        batches.append((parent, surface, vertices, faces, smooth))
    for obj in details:
        mesh = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        bpy.data.meshes.remove(mesh)
    for parent, surface, vertices, faces, smooth in batches:
        name = f"{parent.name if parent else 'Station'} · {surface.name} details"
        obj = mesh_object(name, vertices, faces)
        for face, shaded in zip(obj.data.polygons, smooth):
            face.use_smooth = shaded
        obj.modifiers.new("Corner normals", "WEIGHTED_NORMAL")
        place(obj, name, (0, 0, 0), parent, surface)


def point(name, location, parent=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.empty_display_size = .028
    return place(obj, name, location, parent)


def zone(name, device, parent, dims, offset=(0, 0, 0)):
    bounds = box(name, offset, dims, None, parent, bevel=0)
    tag(bounds, device, "zone", hidden=True)
    bounds.display_type = "WIRE"
    bounds.hide_render = True


def build(output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    units = json.loads((DEFAULTS / "vsim.json").read_text(encoding="utf-8"))
    feed, horizontal, vertical, grip = (d["params"] for d in units["devices"])
    length = feed["length"] / 1000
    stroke_x = horizontal["stroke"] / 1000
    stroke_z = vertical["stroke"] / 1000
    part_length = feed["partLength"] / 1000
    pick = -.5 * length + feed["sensors"][0]["at"] / 1000
    x = -.22
    belt_top = .50
    part_height = .030
    tool = belt_top + part_height / 2 + stroke_z

    steel = material("Powder coated steel", (.075, .108, .145), .18, .43)
    aluminium = material("Brushed aluminium", (.58, .64, .70), .78, .29)
    anodised = material("Blue anodised housings", (.045, .18, .31), .58, .34)
    chrome = material("Polished chrome rods", (.75, .81, .86), .98, .15)
    cap = material("Machined end plates", (.29, .34, .40), .65, .32)
    hardware = material("Stainless hardware", (.47, .51, .57), .83, .28)
    brass = material("Nickel brass air fittings", (.50, .39, .24), .74, .30)
    air_line = material("Blue polyurethane hose", (.025, .19, .41), .05, .37)
    rubber = material("Belt rubber", (.038, .048, .055), roughness=.82)
    roller_mark = material("Roller index", (.35, .64, .61), .10)
    plastic = material("Graphite polymer", (.021, .029, .039), roughness=.55)
    lens = material("Sensor optical window", (.058, .104, .126), .10, .20)
    lamp = material("Sensor status lens", (.038, .13, .080), .08, .30)
    amber = material("Workpiece amber", (.94, .34, .044), .06, .29)
    table = material("Work surface", (.17, .22, .28), .15, .46)
    tray = material("Outfeed insert", (.095, .25, .225), .14, .57)
    details = []

    def detail_box(*args, **kwargs):
        details.append(box(*args, **kwargs))

    def detail_tube(*args, **kwargs):
        details.append(tube(*args, **kwargs))

    def bolt(location, parent=None, *, axis="Z"):
        detail_tube("Hex screw", location, .0037, .0037, hardware, parent, axis=axis, vertices=6)

    top = box("Tabletop", (-.10, 0, .365), (1.16, 1.03, .05), table, bevel=.009)
    for side in (-1, 1):
        detail_box("Worktop long trim", (0, side * .513, -.002), (1.15, .009, .025), cap, top, bevel=.002)
        detail_box("Worktop end trim", (side * .578, 0, -.002), (.009, 1.02, .025), cap, top, bevel=.002)
    for i, (px, py) in enumerate(((-.60, -.44), (.38, -.44), (-.60, .44), (.38, .44)), 1):
        profile(f"Frame post {i}", (px, py, .197), (.048, .048), .30, aluminium)
        tube(f"Leveling foot {i}", (px, py, .027), .035, .03, plastic)
        detail_tube("Adjuster stem", (px, py, .045), .007, .023, hardware, vertices=12)
        detail_tube("Locknut", (px, py, .049), .011, .006, hardware, vertices=6)
        detail_box("Post end cap", (px, py, .052), (.047, .047, .004), plastic, bevel=.001)
        inner = 1 if px < 0 else -1
        detail_box("Corner vertical plate", (px + inner * .026, py, .144), (.006, .041, .046), cap, bevel=.001)
        detail_box("Corner horizontal plate", (px + inner * .046, py, .135), (.046, .041, .006), cap, bevel=.001)
        bolt((px + inner * .030, py, .153), axis="X")
        bolt((px + inner * .051, py, .140))
    for py in (-.44, .44):
        profile(f"Table crossmember {py}", (-.11, py, .11), (.045, .043), 1.02, aluminium, axis="X")
    for px in (-.60, .38):
        profile(f"Table brace {px}", (px, 0, .11), (.045, .048), .89, aluminium, axis="Y")

    bed = box("Feed_Body", (x, 0, belt_top - .045), (.215, length + .03, .038), steel)
    tag(bed, "Feed", "body")
    belt_size = (.160, length - .058, .018)
    # Keep the UVs on the authored faces so bevel evaluation cannot perturb the exported coordinates.
    belt = box("Belt upper face", (x, 0, belt_top - .010), belt_size, rubber, bevel=0)
    belt_texture(belt, rubber, belt_size)
    for side in (-1, 1):
        px = x + side * .102
        rail_dims = (.030, length + .030, .056)
        rail = box(f"Feed rail {side}", (px, 0, belt_top - .025), rail_dims, aluminium)
        zone(f"Feed_Rail_Zone_{side}", "Feed", rail, rail_dims)
        for i, py in enumerate((-.33, .33)):
            box(f"Conveyor riser {side} {i}", (px, py, .410), (.052, .053, .068), steel)
        radius = .020
        roll = tube(f"Feed_Roller_{side}", (x, side * (length / 2 - .018), belt_top - radius),
                    radius, .218, steel, axis="X")
        tag(roll, "Feed", "belt", "-X", math.degrees(length / radius), "rotate")
        for end in (-1, 1):
            box(f"Roller index {side} {end}", (end * .110, 0, .009), (.010, .006, .024), roller_mark, roll, bevel=.001)
            at = side * (length / 2 - .018)
            detail_box("Roller bearing housing", (end * .122, at, .025), (.024, .065, .049), cap, bed, bevel=.005)
            detail_tube("Bearing end seal", (end * .135, at, .025), .016, .006, plastic, bed, axis="X")
            for dy in (-.022, .022):
                bolt((end * .136, at + dy, .027), bed, axis="X")
        detail_box("Conveyor side plate", (side * .109, 0, .006), (.018, length - .117, .038), anodised, bed, bevel=.003)
        for py in (-.26, 0, .26):
            bolt((side * .120, py, .007), bed, axis="X")
    motor_y = -.5 * length + .070
    detail_box("Conveyor gearbox", (.148, motor_y, -.004), (.077, .077, .074), cap, bed, bevel=.007)
    detail_tube("Drive motor", (.205, motor_y, -.004), .029, .084, steel, bed, axis="X")
    detail_tube("Fan shroud", (.249, motor_y, -.004), .030, .017, plastic, bed, axis="X")
    for dx in (.180, .195, .210, .225, .240):
        detail_tube("Motor cooling fin", (dx, motor_y, -.004), .031, .0033, cap, bed, axis="X", vertices=16)
    detail_box("Motor terminal box", (.201, motor_y, .029), (.037, .036, .020), steel, bed, bevel=.003)
    for i, py in enumerate((-.5 * length, .5 * length)):
        tag(point(f"Feed_path_{i:03}", (x, py, belt_top + part_height / 2)), "Feed", "path")

    guard_x = x + .102
    guard_dims = (.030, .252, .058)
    guard = tube("Feed_Crossing_Guard", (guard_x, pick, .597), .011, .252, cap, axis="Y")
    zone("Feed_Crossing_Zone", "Feed", guard, guard_dims)
    detail_tube("Lower guard rail", (.102, pick, .107), .008, .252, cap, bed, axis="Y")
    for side in (-1, 1):
        box(f"Guard bracket {side}", (guard_x, pick + side * .109, .536), (.030, .027, .105), steel)
        detail_box("Guard rail clamp", (.102, pick + side * .109, .136), (.031, .024, .027), steel, bed, bevel=.004)
        bolt((.102, pick + side * .109, .151), bed)

    def eye(name, device, location, parent=None, mount=True):
        if mount:
            box(name + "_Mount", (location[0], location[1], location[2] - .021), (.036, .034, .048), plastic, parent)
        obj = tube(name, location, .014, .009, plastic, parent)
        tag(obj, device, "sensor")
        detail_box("Sensor optical window", (-.003, .002, .0048), (.011, .010, .002), lens, obj, bevel=.001)
        detail_box("Cable outlet", (0, .012, -.001), (.014, .010, .007), plastic, obj, bevel=.002)
        indicator = box(name + "_Indicator", (.007, -.005, .005), (.008, .0048, .0024), lamp, obj, bevel=.001)
        indicator["sensor_indicator"] = True

    eye("Feed_sensor_AtPick", "Feed", (x - .112, pick, belt_top + .030))
    box("Feed reflector", (x + .111, pick, belt_top + .014), (.023, .034, .035), plastic)

    mount_z = tool + .116
    for px in (-.584, .308):
        profile(f"Gantry post {px}", (px, pick + .070, .598), (.062, .064), .435, aluminium)
        detail_box("Gantry base plate", (px, pick + .070, .394), (.102, .099, .010), cap, bevel=.003)
        detail_box("Gantry top bracket", (px, pick + .067, .844), (.073, .076, .067), cap, bevel=.005)
        for dx in (-.040, .040):
            for dy in (-.036, .036):
                bolt((px + dx, pick + .070 + dy, .400))
        for dz in (-.017, .016):
            bolt((px, pick + .028, .844 + dz), axis="Y")
    profile("Gantry crossbar", (-.14, pick + .065, mount_z + .090), (.056, .070), .950, aluminium, axis="X")
    for px in (-.617, .337):
        detail_box("Gantry beam end cap", (px, pick + .065, mount_z + .090), (.004, .070, .056), plastic, bevel=.001)
    box("Linear guide", (-.14, pick + .012, mount_z + .045), (.896, .031, .028), aluminium)
    cyl = profile("CylX_Body", (x - .243, pick, mount_z), (.091, .091), .337, anodised, axis="X", side=CYLINDER_RIBS)
    tag(cyl, "CylX", "body")
    for i, px in enumerate((x - .418, x - .065)):
        box(f"Horizontal cylinder cap {i}", (px, pick, mount_z), (.021, .105, .104), cap)
        outer = px - cyl.location.x + (-.011 if i == 0 else .011)
        for dy in (-.035, .035):
            for dz in (-.035, .035):
                bolt((outer, dy, dz), cyl, axis="X")
    detail_tube("Horizontal front gland", (.194, 0, 0), .026, .016, hardware, cyl, axis="X")
    for px in (-.128, .124):
        end = px + (.065 if px < 0 else -.033)
        detail_tube("Horizontal port nut", (px, -.020, .046), .008, .010, brass, cyl, vertices=6)
        detail_tube("Horizontal push fitting", (px, -.020, .055), .005, .010, plastic, cyl, vertices=12)
        detail_box("Horizontal hose clip", (end, .056, .092), (.022, .019, .013), plastic, cyl, bevel=.002)
        details.append(hose("Horizontal air line", ((px, -.020, .060), (px, -.020, .135),
                            (end, .022, .111), (end, .049, .095)), air_line, cyl))
    eye("CylX_sensor_Retracted", "CylX", (x - .367, pick - .026, mount_z + .053), mount=False)
    eye("CylX_sensor_Extended", "CylX", (x - .095, pick - .026, mount_z + .053), mount=False)
    rod = tube("CylX_Rod", (x, pick, mount_z), .017, .438, chrome, axis="X", offset=(-.219, 0, 0))
    tag(rod, "CylX", "rod", "X", stroke_x)
    box("Horizontal slide", (0, .014, .025), (.106, .110, .064), cap, rod)
    for dx in (-.040, .040):
        bolt((dx, -.030, .057), rod)
    z_body = profile("CylZ_Body", (0, -.007, -.014), (.073, .079), .204, anodised, rod, side=CYLINDER_RIBS)
    tag(z_body, "CylZ", "body")
    box("Vertical cylinder cap", (0, 0, -.101), (.089, .087, .020), cap, z_body)
    detail_box("Vertical rear cap", (0, 0, .104), (.089, .087, .018), cap, z_body)
    detail_tube("Vertical front gland", (0, 0, -.115), .023, .016, hardware, z_body)
    for px in (-.032, .032):
        for py in (-.032, .032):
            bolt((px, py, -.112), z_body)
            bolt((px, py, .114), z_body)
    detail_box("Vertical hose clip", (.054, .035, .132), (.026, .035, .016), plastic, z_body, bevel=.002)
    for pz, py, loop in ((.063, .004, .076), (-.077, .024, .095)):
        detail_tube("Vertical port nut", (.041, py, pz), .007, .012, brass, z_body, axis="X", vertices=6)
        detail_tube("Vertical push fitting", (.049, py, pz), .005, .009, plastic, z_body, axis="X", vertices=12)
        details.append(hose("Vertical air line", ((.053, py, pz), (loop, py, pz + .009),
                            (loop, py + .010, .102), (.059, py + .011, .130)), air_line, z_body))
    eye("CylZ_sensor_Retracted", "CylZ", (.034, -.038, .066), z_body)
    eye("CylZ_sensor_Extended", "CylZ", (.034, -.038, -.066), z_body)
    z_rod = tube("CylZ_Rod", (0, -.007, tool + .044 - mount_z), .014, .238, chrome, rod, offset=(0, 0, .119))
    tag(z_rod, "CylZ", "rod", "-Y", stroke_z)
    zone("CylZ_Rod_Zone", "CylZ", z_rod, (.028, .028, .238), (0, 0, .119))
    jaw = box("Grip_Body", (0, 0, -.028), (.132, .066, .038), anodised, z_rod)
    tag(jaw, "Grip", "body")
    zone("Grip_Zone", "Grip", jaw, (.132, .068, .066), (0, 0, -.014))
    detail_box("Gripper adapter", (0, 0, .024), (.087, .061, .011), cap, jaw, bevel=.003)
    for py in (-.026, .026):
        detail_box("Gripper guide", (0, py, -.015), (.118, .008, .011), chrome, jaw, bevel=.0018)
        for px in (-.037, .037):
            bolt((px, py, .031), jaw)
    eye("Grip_sensor_Closed", "Grip", (.050, -.022, .027), jaw, mount=False)
    eye("Grip_sensor_Opened", "Grip", (-.050, -.022, .027), jaw, mount=False)
    for side, role in ((-1, "finger_l"), (1, "finger_r")):
        finger = box("Grip_" + role, (side * .049, 0, -.020), (.019, .055, .048), aluminium, jaw)
        tag(finger, "Grip", role, "X" if side < 0 else "-X", .023)
        box("Jaw pad " + role, (-side * .010, 0, -.009), (.006, .043, .027), plastic, finger, bevel=.001)
        bolt((side * .011, -.013, -.009), finger, axis="X")
        bolt((side * .011, .013, -.009), finger, axis="X")
    tag(point("Grip_Attach", (0, .007, -.016), jaw), "Grip", "attach")

    drop_x = x + stroke_x
    box("Outfeed support", (drop_x, pick, .420), (.245, .260, .083), steel)
    box("Outfeed tray", (drop_x, pick, belt_top - .015), (.270, .284, .030), tray)
    for side in (-1, 1):
        rim_dims = (.017, .284, .020)
        rim = box(f"Tray rim {side}", (drop_x + side * .124, pick, belt_top + .009), rim_dims, aluminium)
        zone(f"Outfeed_Rim_Zone_{side}", "Outfeed", rim, rim_dims)
    stop_dims = (.238, .016, .020)
    stop = box("Tray stop", (drop_x, pick + .135, belt_top + .009), stop_dims, aluminium)
    zone("Outfeed_Stop_Zone", "Outfeed", stop, stop_dims)
    for side in (-1, 1):
        for py in (-.096, .062):
            detail_box("Outfeed locator", (drop_x + side * .103, pick + py, belt_top + .004), (.025, .035, .014), cap, bevel=.003)
            bolt((drop_x + side * .103, pick + py, belt_top + .011))
    part = box("Workpiece_Template", (x, -.5 * length, belt_top + part_height / 2),
               (part_length, .051, part_height), amber, bevel=.005)
    tag(part, "", "part_template")

    merge_details(details)
    bpy.ops.object.select_all(action="DESELECT")
    errors, warnings = check_scene(scene, bpy.context.evaluated_depsgraph_get())
    if errors:
        raise RuntimeError("\n".join(errors + warnings))
    output.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output / "pick_place.blend"), compress=True, relative_remap=False)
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

"""Blender add-on for tagging and exporting HMI Studio scenes."""

bl_info = {
    "name": "HMI 虚拟调试",
    "author": "HMI Studio",
    "version": (1, 4, 0),
    "blender": (4, 2, 0),
    "location": "3D View > Sidebar > HMI",
    "category": "Import-Export",
}

import math
import re
from collections import defaultdict

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, PointerProperty, StringProperty
from bpy_extras.io_utils import ExportHelper

ROLES = {
    "rod": "活塞杆", "body": "机身", "finger_l": "左夹指", "finger_r": "右夹指",
    "carriage": "滑台", "belt": "输送带", "sensor": "传感器", "attach": "夹持挂点",
    "zone": "干涉区域", "path": "路径点", "part_template": "工件模板", "fill_level": "工件液面", "spin": "旋转", "label": "工件标签",
}
AXES = ("X", "Y", "Z", "-X", "-Y", "-Z")
MOTION = {"translate": "平移", "rotate": "旋转"}
MOVING = {"rod", "carriage", "finger_l", "finger_r", "spin"}
DEVICE = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")


def tag(obj, device, role, axis="X", stroke=0.0, motion="translate", hidden=False, ignore="", attribute="fill"):
    if role in {"part_template", "fill_level", "label"} or role == "zone" and not device:
        if "hmi_device" in obj:
            del obj["hmi_device"]
    else:
        obj["hmi_device"] = device
    obj["hmi_role"] = role
    obj["hmi_axis"] = axis
    obj["hmi_stroke"] = float(stroke)
    obj["hmi_motion"] = motion
    if hidden:
        obj["hmi_hidden"] = True
    elif "hmi_hidden" in obj:
        del obj["hmi_hidden"]
    if role == "zone" and ignore:
        obj["hmi_ignore"] = ignore
    elif "hmi_ignore" in obj:
        del obj["hmi_ignore"]
    if role == "fill_level":
        obj["hmi_attr"] = attribute
    elif "hmi_attr" in obj:
        del obj["hmi_attr"]


def check_scene(scene, depsgraph):
    errors, warnings = [], []
    names, devices, templates = set(), defaultdict(list), []
    triangles = 0
    if scene.unit_settings.system != "METRIC" or not math.isclose(scene.unit_settings.scale_length, 1.0):
        errors.append("场景单位应为米（Metric，Unit Scale 1.0）。")
    for obj in scene.objects:
        if obj.name in names:
            errors.append(f"对象名重复：{obj.name}")
        names.add(obj.name)
        if obj.type == "MESH":
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh()
            try:
                mesh.calc_loop_triangles()
                triangles += len(mesh.loop_triangles)
            finally:
                evaluated.to_mesh_clear()
        if obj.type == "ARMATURE" or obj.animation_data:
            errors.append(f"{obj.name} 含骨骼或动画，请应用成静态模型。")
        if not any(key.startswith("hmi_") for key in obj.keys()):
            continue
        role = obj.get("hmi_role")
        if not isinstance(role, str) or role not in ROLES:
            errors.append(f"{obj.name} 的角色无效。")
            continue
        if role == "part_template":
            templates.append(obj.name)
            length = obj.get("hmi_length")
            if length is not None and (type(length) not in (int, float) or not math.isfinite(length) or length <= 0):
                errors.append(f"{obj.name} 的模板标称长度 hmi_length 须为正数。")
            continue
        if role in {"fill_level", "label"}:
            parent = obj.parent
            while parent and parent.get("hmi_role") != "part_template":
                parent = parent.parent
            if not parent or obj.type != "MESH":
                errors.append(f"{obj.name} 须为工件模板下的{ROLES[role]}网格。")
            if role == "label":
                if obj.get("hmi_axis", "X") not in AXES:
                    errors.append(f"{obj.name} 的标签长度方向无效。")
                continue
            stroke, attr = obj.get("hmi_stroke"), obj.get("hmi_attr", "fill")
            if type(stroke) not in (int, float) or not math.isfinite(stroke) or stroke <= 0:
                errors.append(f"{obj.name} 的满量须为正数。")
            if not isinstance(attr, str) or not DEVICE.fullmatch(attr) or obj.get("hmi_axis") not in ("X", "Y", "Z"):
                errors.append(f"{obj.name} 的液面属性或轴向无效。")
            continue
        device = obj.get("hmi_device", "")
        if (role != "zone" or device) and not (isinstance(device, str) and DEVICE.fullmatch(device)):
            errors.append(f"{obj.name} 缺少有效的设备 ID。")
            continue
        if device:
            devices[device.lower()].append((obj.name, role))
        motion = obj.get("hmi_motion", "translate")
        if obj.get("hmi_axis", "X") not in AXES or not isinstance(motion, str) or motion not in MOTION:
            errors.append(f"{obj.name} 的 GLB 轴向或运动方式无效。")
        if role == "spin" and motion != "rotate":
            errors.append(f"{obj.name} 的 spin 角色须使用旋转运动。")
        if role in ("attach", "path") and obj.type != "EMPTY":
            errors.append(f"{obj.name} 应使用空物体作为{ROLES[role]}。")
        if role == "zone":
            if obj.type != "MESH" or min(obj.dimensions) <= 0:
                errors.append(f"{obj.name} 须使用三轴都有厚度的干涉网格。")
            parent = obj.parent
            while parent and not parent.get("hmi_device") and parent.get("hmi_role") not in MOVING:
                parent = parent.parent
            if not parent:
                warnings.append(f"{obj.name} 未挂在运动部件或设备下，将作为静止区域。")
            ignore = obj.get("hmi_ignore", "")
            if not isinstance(ignore, str) or any(s.strip() and not DEVICE.fullmatch(s.strip()) for s in ignore.split(",")):
                warnings.append(f"{obj.name} 的排除项须为逗号分隔的设备 ID。")
        if role in MOVING or role == "belt" and obj.get("hmi_stroke", 0):
            stroke = obj.get("hmi_stroke")
            if not isinstance(stroke, (int, float)) or not math.isfinite(stroke) or stroke == 0:
                errors.append(f"{obj.name} 的运动量须为非零数值。")
            _, rotation, scale = obj.matrix_basis.decompose()
            if any(not math.isclose(v, 1.0, abs_tol=1e-5) for v in scale):
                errors.append(f"{obj.name} 须应用缩放。")
            if not math.isclose(abs(rotation.w), 1.0, abs_tol=1e-6):
                errors.append(f"{obj.name} 须应用旋转，保留运动原点的位置。")
    for device, rows in devices.items():
        roles = {role for _, role in rows}
        if roles.intersection({"finger_l", "finger_r"}) and "attach" not in roles:
            errors.append(f"{device} 缺少 attach 挂点。")
        if "body" in roles and not roles.intersection({"rod", "carriage", "belt", "path", "finger_l", "finger_r", "attach", "spin"}):
            errors.append(f"{device} 缺少 rod 或能标识设备类型的运动部件。")
        paths = [name for name, role in rows if role == "path"]
        if paths or "belt" in roles:
            numbers = [re.search(r"(\d+)$", name) for name in paths]
            if len(paths) < 2 or not all(numbers) or sorted(int(match[1]) for match in numbers) != list(range(len(paths))):
                errors.append(f"{device} 的 path 至少需要两个点，名称从 000 连续编号。")
    if len(templates) > 1:
        errors.append("场景只允许一个 part_template。")
    if triangles > 200_000:
        warnings.append(f"场景共有 {triangles:,} 个三角面，建议不超过 200,000。")
    for image in bpy.data.images:
        if image.users and max(image.size) > 2048:
            warnings.append(f"贴图 {image.name} 边长超过 2048。")
    return errors, warnings


def export_glb(path, *, texcoords=True):
    return bpy.ops.export_scene.gltf(
        filepath=str(path), check_existing=False, export_format="GLB", use_active_scene=True,
        export_yup=True, export_apply=True, export_extras=True, export_animations=False,
        export_skins=False, export_morph=False, export_texcoords=texcoords, export_draco_mesh_compression_enable=False,
    )


class HMI_VC_Settings(bpy.types.PropertyGroup):
    device: StringProperty(name="设备 ID")
    role: EnumProperty(name="角色", items=[(key, label, key) for key, label in ROLES.items()])
    axis: EnumProperty(name="GLB 局部轴", items=[(axis, axis, axis) for axis in AXES])
    stroke: FloatProperty(name="运动量", description="平移单位为米，旋转单位为度", precision=4)
    motion: EnumProperty(name="运动方式", items=[(key, label, key) for key, label in MOTION.items()])
    hidden: BoolProperty(name="在查看器中隐藏")
    ignore: StringProperty(name="排除设备 ID", description="用逗号分隔，与这些设备的区域重叠时跳过检测")
    attribute: StringProperty(name="计量属性", default="fill")


class HMI_VC_OT_Tag(bpy.types.Operator):
    bl_idname = "hmi_vc.tag"
    bl_label = "为选中对象打标签"
    bl_options = {"REGISTER", "UNDO"}

    @classmethod
    def poll(cls, context):
        return bool(context.selected_objects)

    def execute(self, context):
        settings = context.scene.hmi_vc
        device = settings.device.strip()
        needs_device = settings.role not in {"part_template", "fill_level", "label", "zone"} or settings.role == "zone" and device
        if needs_device and not DEVICE.fullmatch(device):
            self.report({"ERROR"}, "设备 ID 须以字母或下划线开头，并只含字母、数字和下划线。")
            return {"CANCELLED"}
        for obj in context.selected_objects:
            tag(obj, device, settings.role, settings.axis, settings.stroke, settings.motion, settings.hidden,
                settings.ignore.strip(), settings.attribute.strip())
        self.report({"INFO"}, f"已标记 {len(context.selected_objects)} 个对象。")
        return {"FINISHED"}


def show_check(context, errors, warnings):
    def draw(menu, _context):
        if not errors and not warnings:
            menu.layout.label(text="0 个错误，0 条提醒", icon="CHECKMARK")
        for row in errors:
            menu.layout.label(text=row, icon="ERROR")
        for row in warnings:
            menu.layout.label(text=row, icon="INFO")

    context.window_manager.popup_menu(draw, title="HMI 检查场景")


class HMI_VC_OT_Check(bpy.types.Operator):
    bl_idname = "hmi_vc.check"
    bl_label = "检查场景"

    def execute(self, context):
        errors, warnings = check_scene(context.scene, context.evaluated_depsgraph_get())
        show_check(context, errors, warnings)
        return {"FINISHED"}


class HMI_VC_OT_Export(bpy.types.Operator, ExportHelper):
    bl_idname = "hmi_vc.export"
    bl_label = "导出给 HMI Studio"
    filename_ext = ".glb"
    filter_glob: StringProperty(default="*.glb", options={"HIDDEN"})

    def execute(self, context):
        errors, warnings = check_scene(context.scene, context.evaluated_depsgraph_get())
        if errors:
            show_check(context, errors, warnings)
            return {"CANCELLED"}
        result = export_glb(bpy.path.ensure_ext(self.filepath, self.filename_ext))
        if warnings:
            show_check(context, errors, warnings)
        return result


class HMI_VC_PT_Panel(bpy.types.Panel):
    bl_label = "HMI 虚拟调试"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "HMI"

    def draw(self, context):
        layout = self.layout
        settings = context.scene.hmi_vc
        layout.use_property_split = True
        layout.use_property_decorate = False
        layout.prop(settings, "role")
        if settings.role == "fill_level":
            layout.prop(settings, "axis")
            layout.prop(settings, "stroke", text="满量")
            layout.prop(settings, "attribute")
        elif settings.role == "label":
            layout.prop(settings, "axis", text="工件长度方向")
        else:
            for field in ("device", "axis", "motion", "stroke", "hidden"):
                layout.prop(settings, field)
        if settings.role == "zone":
            layout.prop(settings, "ignore")
        layout.operator(HMI_VC_OT_Tag.bl_idname, icon="PROPERTIES")
        layout.separator()
        layout.operator(HMI_VC_OT_Check.bl_idname, icon="CHECKMARK")
        layout.operator(HMI_VC_OT_Export.bl_idname, icon="EXPORT")


CLASSES = (HMI_VC_Settings, HMI_VC_OT_Tag, HMI_VC_OT_Check, HMI_VC_OT_Export, HMI_VC_PT_Panel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.hmi_vc = PointerProperty(type=HMI_VC_Settings)


def unregister():
    del bpy.types.Scene.hmi_vc
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


if __name__ == "__main__":
    register()

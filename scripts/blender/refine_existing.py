import bmesh
import bpy
import math
import re
import sys

source, output = sys.argv[-2:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=source)

glass_pattern = re.compile(r"glass|window|windshield|windscreen|vitre|visor", re.I)
glass_exclusions = re.compile(r"lamp|light|lens|indicator|tail|brake|led|drl|orange|white|border|trim|meter|dash|compteur|screen|signal", re.I)
tire_pattern = re.compile(r"tire|tyre|tread|rubber", re.I)
paint_pattern = re.compile(r"paint|body|carpaint", re.I)
changed = set()

for obj in bpy.context.scene.objects:
    if obj.type != "MESH":
        continue
    paint_slots = {
        index for index, slot in enumerate(obj.material_slots)
        if slot.material and paint_pattern.search(slot.material.name)
    }
    if paint_slots:
        if obj.data.has_custom_normals:
            bpy.context.view_layer.objects.active = obj
            bpy.ops.mesh.customdata_custom_splitnormals_clear()
        obj.data.set_sharp_from_angle(angle=math.radians(50))
        for face in obj.data.polygons:
            if face.material_index in paint_slots:
                face.use_smooth = True
        changed.add("paint normals")

for material in bpy.data.materials:
    if not material.use_nodes:
        continue
    shader = material.node_tree.nodes.get("Principled BSDF")
    if not shader:
        continue
    if glass_pattern.search(material.name) and not glass_exclusions.search(material.name):
        if shader.inputs["Alpha"].default_value >= 0.99:
            shader.inputs["Alpha"].default_value = 0.32
            color = shader.inputs["Base Color"].default_value
            shader.inputs["Base Color"].default_value = (
                min(0.22, max(0.035, color[0])),
                min(0.24, max(0.035, color[1])),
                min(0.28, max(0.035, color[2])),
                color[3],
            )
            shader.inputs["Roughness"].default_value = min(shader.inputs["Roughness"].default_value, 0.18)
            material.surface_render_method = "DITHERED"
            changed.add("glass")

for material in bpy.data.materials:
    if not tire_pattern.search(material.name) or re.search(r"trim", material.name, re.I) or not material.use_nodes:
        continue
    shader = material.node_tree.nodes.get("Principled BSDF")
    if shader:
        shader.inputs["Base Color"].default_value = (0.025, 0.029, 0.032, 1)
        shader.inputs["Metallic"].default_value = 0
        shader.inputs["Roughness"].default_value = 0.82
        changed.add("tyre material")

wheel_pattern = re.compile(r"wheel_(?:FL|FR|RL|RR)$", re.I)

def wheel_root(obj):
    current = obj
    while current:
        if wheel_pattern.fullmatch(current.name):
            return current
        current = current.parent
    return None

for obj in list(bpy.context.scene.objects):
    if obj.type != "MESH" or not wheel_root(obj):
        continue
    tire_slots = {
        index for index, slot in enumerate(obj.material_slots)
        if slot.material and tire_pattern.search(slot.material.name) and not re.search(r"trim", slot.material.name, re.I)
    }
    used_slots = {face.material_index for face in obj.data.polygons}
    tire_slots &= used_slots
    other_slots = used_slots - tire_slots
    if not tire_slots:
        continue
    for index in tire_slots:
        material = obj.material_slots[index].material
        if not material or not material.use_nodes:
            continue
        shader = material.node_tree.nodes.get("Principled BSDF")
        if shader:
            shader.inputs["Base Color"].default_value = (0.025, 0.029, 0.032, 1)
            shader.inputs["Metallic"].default_value = 0
            shader.inputs["Roughness"].default_value = 0.82
    if not other_slots:
        continue
    tire = obj.copy()
    tire.data = obj.data.copy()
    obj.users_collection[0].objects.link(tire)
    parent = wheel_root(obj)
    world = obj.matrix_world.copy()
    tire.parent = parent
    tire.matrix_world = world
    tire.name = obj.name + "_tyre"
    mesh = bmesh.new()
    mesh.from_mesh(tire.data)
    bmesh.ops.delete(mesh, geom=[face for face in mesh.faces if face.material_index not in tire_slots], context="FACES")
    bmesh.ops.delete(mesh, geom=[vertex for vertex in mesh.verts if not vertex.link_faces], context="VERTS")
    mesh.to_mesh(tire.data)
    mesh.free()
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    bmesh.ops.delete(mesh, geom=[face for face in mesh.faces if face.material_index in tire_slots], context="FACES")
    bmesh.ops.delete(mesh, geom=[vertex for vertex in mesh.verts if not vertex.link_faces], context="VERTS")
    mesh.to_mesh(obj.data)
    mesh.free()
    changed.add("wheel split")

if not changed:
    print("REFINED no applicable surfaces", flush=True)
    raise SystemExit(0)

bpy.ops.export_scene.gltf(
    filepath=output,
    export_format="GLB",
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=10,
    export_image_format="WEBP",
    export_yup=True,
)
print("REFINED", ", ".join(sorted(changed)) or "no applicable surfaces", flush=True)

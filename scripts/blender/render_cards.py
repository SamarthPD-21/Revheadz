"""
Renders each car's model.glb as the picture on its garage card: a three-quarter front view on a
transparent background, lit like a studio shot. Run through build-cards.sh.
"""
import sys, math, os, json, pathlib, bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
SRC, OUT = argv[0], argv[1]
PAINT = argv[2] if len(argv) > 2 else None
ANGLE = float(argv[3]) if len(argv) > 3 else -38

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
lo = Vector((1e9, 1e9, 1e9)); hi = -lo
for o in objs:
    for c in o.bound_box:
        w = o.matrix_world @ Vector(c)
        lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
mid = (lo + hi) / 2

scene = bpy.context.scene
scene.render.engine = "CYCLES"
# on the graphics card if there is one (OptiX on an RTX card, else CUDA), the processor otherwise
cprefs = bpy.context.preferences.addons["cycles"].preferences
for backend in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
    try:
        cprefs.compute_device_type = backend
    except TypeError:
        continue
    cprefs.get_devices()
    gpus = [d for d in cprefs.devices if d.type == backend]
    if gpus:
        for d in cprefs.devices:
            d.use = d.type == backend
        scene.cycles.device = "GPU"
        if backend == "OPTIX":
            scene.cycles.denoiser = "OPTIX"  # (denoise on the card too, not the processor)
        print("CYCLES on", backend, ", ".join(d.name for d in gpus))
        break
scene.cycles.samples = int(os.environ.get("CARD_SAMPLES", "48"))
scene.cycles.use_denoising = True
scene.render.resolution_x = int(os.environ.get("CARD_WIDTH", "960"))
scene.render.resolution_y = scene.render.resolution_x // 2
scene.render.film_transparent = True
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"

world = bpy.data.worlds.new("w"); scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.57, 0.6, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.35

vehicle_id = pathlib.Path(SRC).parent.name
supra_lighting = vehicle_id == "supra_mk4"

def light(name, kind, energy, loc, size=4):
    d = bpy.data.lights.new(name, kind); d.energy = energy
    if kind == "AREA": d.size = size
    o = bpy.data.objects.new(name, d); scene.collection.objects.link(o)
    o.location = mid + Vector(loc)
    o.rotation_euler = (mid - o.location).to_track_quat("-Z", "Y").to_euler()
light("key", "AREA", 300 if supra_lighting else 700, (3, -4, 5), 8 if supra_lighting else 5)
light("rim", "AREA", 220 if supra_lighting else 450, (-5, 4, 3), 6 if supra_lighting else 4)
light("top", "AREA", 50 if supra_lighting else 110, (0, 0, 6), 8 if supra_lighting else 6)

# the car in its own colour (the model's paint is a stand-in the game repaints too)
if PAINT:
    h = PAINT.lstrip("#")
    lin = [((int(h[i:i + 2], 16) / 255 + 0.055) / 1.055) ** 2.4 for i in (0, 2, 4)]
    for m in bpy.data.materials:
        if m.name.lower().startswith("paint") and m.use_nodes:
            bsdf = m.node_tree.nodes.get("Principled BSDF")
            if bsdf:
                bsdf.inputs["Base Color"].default_value = (*lin, 1)

# a shadow catcher under the car, so it sits on something
bpy.ops.mesh.primitive_plane_add(size=40, location=(mid.x, mid.y, lo.z))
floor = bpy.context.object
floor.is_shadow_catcher = True
sources = json.loads(pathlib.Path(__file__).with_name("replacement-sources.json").read_text())
floor.hide_render = not sources.get(vehicle_id, {}).get("cardShadow", True)

cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam = bpy.data.objects.new("cam", cam_data); scene.collection.objects.link(cam)
scene.camera = cam
# One viewing angle for every footprint. Use only the model bounds, keeping the
# same 5% margin on the limiting side of a fixed 2:1 canvas.
ang = math.radians(ANGLE)
direction = Vector((math.cos(ang), math.sin(ang), 0.23)).normalized()
cam.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
rotation = cam.rotation_euler.to_matrix()
right = rotation @ Vector((1, 0, 0))
up = rotation @ Vector((0, 1, 0))
xs = []; ys = []
for o in objs:
    for vertex in o.data.vertices:
        v = o.matrix_world @ vertex.co - mid
        xs.append(v.dot(right)); ys.append(v.dot(up))
aspect = scene.render.resolution_x / scene.render.resolution_y
cam_data.ortho_scale = max(max(ys) - min(ys), (max(xs) - min(xs)) / aspect) / 0.9
# Blender's ortho scale spans the width on a landscape frame.
cam_data.ortho_scale *= aspect
look = mid + right * ((min(xs) + max(xs)) / 2) + up * ((min(ys) + max(ys)) / 2)
cam.location = look + direction * max(20, (hi - lo).length * 4)
print("FRAME", pathlib.Path(SRC).parent.name, "span", round(cam_data.ortho_scale, 3))

scene.render.filepath = OUT
bpy.ops.render.render(write_still=True)
print("CARD", OUT)

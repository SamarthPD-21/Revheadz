"""
Turns a downloaded car model (any glTF/GLB, any scale or orientation) into the game's model.glb:

  blender --background --factory-startup --python scripts/blender/import_model.py -- \
      <in.glb> <out.glb> <real length m> [flip] [preview.png]

- lies the car flat with its length along +x (flip turns it round if the nose ends up at -x)
- splits it into its separate parts and finds the wheels: the low, outboard parts gathered at
  the four corners, each grouped under an empty wheel_FL / wheel_FR / wheel_RL / wheel_RR at
  its hub (what the game spins and steers)
- names the lamp materials head* / tail* so they light up, cuts it to about 90k triangles and
  shrinks its textures, then writes a compressed .glb
"""
import math, os, re, sys
import bmesh
import bpy
from mathutils import Vector, Matrix

args = sys.argv[sys.argv.index("--") + 1:]
SRC, OUT, LENGTH = args[0], args[1], float(args[2])
FLIP = len(args) > 3 and args[3] == "1"
PREVIEW = args[4] if len(args) > 4 else None
BIKE = os.environ.get("BIKE") == "1"
# heavy models can go lower to stay under the game's 2.5 MB per car: MAX_TRIS=60000 MAX_TEX=512
MAX_TRIS = int(os.environ.get("MAX_TRIS", 90000))
MAX_TEX = int(os.environ.get("MAX_TEX", 1024))
# all of a model's textures together, in pixels: a phone keeps every one of them in video memory
TEX_BUDGET = int(os.environ.get("TEX_BUDGET", 8 * 1024 * 1024))
# LAMPS=manual: the lamp lenses already carry the head_lamp / tail_lamp materials, so don't guess
MANUAL_LAMPS = os.environ.get("LAMPS") == "manual"
# a model in more loose pieces than this (a tyre modelled block by block) would take Blender hours to
# split into objects: its wheels must be named by a prep script instead (wheelsrc_FL ...)
MAX_PARTS = int(os.environ.get("MAX_PARTS", 6000))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
scene = bpy.context.scene


def meshes():
    return [o for o in scene.objects if o.type == "MESH"]


def bounds(objs):
    # (from the vertices themselves: an object's cached bound box lags behind mesh edits)
    lo = Vector((1e9,) * 3)
    hi = -lo
    for o in objs:
        mw = o.matrix_world
        for v in o.data.vertices:
            w = mw @ v.co
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    return lo, hi


# 1. one object in world space, then split into its loose parts
# (each part keeps only its first UV map, the one glTF textures use: joined, every part's extra maps
# would become maps of the whole car and roughly double the file)
for o in meshes():
    while len(o.data.uv_layers) > 1:
        o.data.uv_layers.remove(o.data.uv_layers[-1])
    if o.data.uv_layers:
        o.data.uv_layers[0].name = "UVMap"
# wheels a prep script has already gathered and named wheelsrc_FL ... are kept track of through the
# join in a vertex group each, and used as they are instead of being looked for
PRESET = {}
BRAKES = {}
for o in meshes():
    m = re.match(r"wheelsrc_(FL|FR|RL|RR)", o.name)
    if m:
        PRESET[m.group(1)] = "wheelsrc_" + m.group(1)
        o.vertex_groups.new(name=PRESET[m.group(1)]).add(range(len(o.data.vertices)), 1.0, "REPLACE")
for o in meshes():
    m = re.match(r"brakesrc_(FL|FR|RL|RR)", o.name)
    if m:
        name = "brakesrc_" + m.group(1)
        BRAKES[m.group(1)] = name
        o.vertex_groups.new(name=name).add(range(len(o.data.vertices)), 1.0, "REPLACE")
# exhaust exits a prep script marked with small meshes named exhaustsrc_<n>
PIPES = []
for o in meshes():
    if o.name.startswith("exhaustsrc_"):
        PIPES.append(o.name)
        o.vertex_groups.new(name=o.name).add(range(len(o.data.vertices)), 1.0, "REPLACE")
for o in scene.objects:
    o.select_set(o.type == "MESH")
bpy.context.view_layer.objects.active = meshes()[0]
bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
bpy.ops.object.join()
car = bpy.context.view_layer.objects.active
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
for o in list(scene.objects):
    if o.type != "MESH":
        bpy.data.objects.remove(o)

# 2. flat and along +x: longest side is the length, shortest the height
lo, hi = bounds([car])
size = hi - lo
axes = sorted(range(3), key=lambda i: size[i])  # [height, width, length]
basis = [Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))]
if BIKE:
    axes = [axes[1], axes[0], axes[2]]  # bikes are taller than they are wide
rot = Matrix((basis[axes[2]], basis[axes[1]], basis[axes[0]]))  # rows: new x, y, z
if rot.determinant() < 0:
    rot[1] = -rot[1]
if FLIP:
    rot = Matrix.Rotation(math.pi, 3, "Z") @ rot
car.data.transform(rot.to_4x4())
lo, hi = bounds([car])
car.data.transform(Matrix.Scale(LENGTH / (hi.x - lo.x), 4))
lo, hi = bounds([car])
car.data.transform(Matrix.Translation(Vector((-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z))))
lo, hi = bounds([car])
L, W, H = hi - lo



def in_group(obj, name):
    """Indices of the vertices in a vertex group."""
    gi = obj.vertex_groups[name].index
    return {v.index for v in obj.data.vertices if any(e.group == gi for e in v.groups)}


def split_faces(obj, keep, name):
    """Moves the faces where keep[i] is true into a new object called name (returned)."""
    c = obj.copy()
    c.data = obj.data.copy()
    scene.collection.objects.link(c)
    for ob, k in ((c, True), (obj, False)):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if keep[f.index] != k], context="FACES")
        bm.to_mesh(ob.data)
        bm.free()
    c.name = name
    return c


def islands(me):
    """How many loose pieces the mesh is in, counted without making an object of each."""
    root = list(range(len(me.vertices)))

    def find(i):
        while root[i] != i:
            root[i] = root[root[i]]
            i = root[i]
        return i
    for e in me.edges:
        a, b = find(e.vertices[0]), find(e.vertices[1])
        if a != b:
            root[a] = b
    return sum(1 for i in range(len(root)) if find(i) == i)


PRESET_OBJ = {}
pipe_tips = []
if PRESET or PIPES or BRAKES:
    # named wheels and exhausts come off by their vertex groups, and the rest stays one body
    for k, g in list(PRESET.items()) + [(n, n) for n in PIPES] + [("brake_" + k, g) for k, g in BRAKES.items()]:
        vs = in_group(car, g)
        keep = [all(i in vs for i in f.vertices) for f in car.data.polygons]
        if k.startswith("brake_"):
            split_faces(car, keep, k)
        elif k in PRESET:
            PRESET_OBJ[k] = split_faces(car, keep, "wheelpart_" + k)
        else:
            tip = split_faces(car, keep, g)
            a, b = bounds([tip])
            pipe_tips.append((a + b) / 2)
            bpy.data.objects.remove(tip)
if PRESET:
    parts = [car] + list(PRESET_OBJ.values())
else:
    # Weld coincident positions from glTF seams before finding connected parts.
    # UVs remain per face corner, so texture seams keep their coordinates.
    bpy.ops.object.select_all(action="DESELECT")
    car.select_set(True)
    bpy.context.view_layer.objects.active = car
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=0.00001)
    bpy.ops.object.mode_set(mode="OBJECT")
    n = islands(car.data)
    print("PARTS %d loose pieces" % n)
    if n > MAX_PARTS:
        print("ERROR %d loose pieces (over MAX_PARTS %d): name the wheels in a prep script (preplib wheel()) and build with LAMPS=manual" % (n, MAX_PARTS))
        sys.exit(3)
    bpy.ops.object.select_all(action="DESELECT")
    car.select_set(True)
    bpy.context.view_layer.objects.active = car
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    parts = meshes()
for p in parts:
    bpy.context.view_layer.objects.active = p
    p.select_set(True)
bpy.ops.object.origin_set(type="ORIGIN_GEOMETRY", center="BOUNDS")


# 3. the wheels: the tyres are the biggest low, round, outboard parts near each corner
_boxes = {}


def box(o):
    # (measured once per part: a big model splits into thousands of them)
    if o.name not in _boxes:
        a, b = bounds([o])
        _boxes[o.name] = (a, b, (a + b) / 2, b - a)
    return _boxes[o.name]


if PRESET:
    wheel_parts = {k: [PRESET_OBJ[k]] for k in PRESET}

    def named_hubs():
        out = {}
        for k, ps in wheel_parts.items():
            a, b = bounds(ps)
            out[k] = ((a + b) / 2, max(b.x - a.x, b.z - a.z) / 2)
        return out
    hubs = named_hubs()
    front = [h.x for k, (h, r) in hubs.items() if k[0] == "F"]
    rear = [h.x for k, (h, r) in hubs.items() if k[0] == "R"]
    if front and rear and sum(front) / len(front) < sum(rear) / len(rear):
        # the named front wheels ended up at the back: turn it round (it's centred, so it stays put)
        print("TURNED the nose was at -x")
        for o in parts:
            o.matrix_world = Matrix.Rotation(math.pi, 4, "Z") @ o.matrix_world
        bpy.context.view_layer.update()
        hubs = named_hubs()
    print("HUBS (named)", {k: (round(v[0].x, 2), round(v[0].y, 2), round(v[0].z, 2), round(v[1], 2)) for k, v in hubs.items()})
else:
    cands = []
    for p in parts:
        a, b, c, s = box(p)
        round_xz = s.z > 0.25 * H and abs(s.x - s.z) < 0.25 * max(s.x, s.z)
        near_ground = a.z < (0.16 if BIKE else 0.08) * H
        lateral = abs(c.y) < 0.32 * W if BIKE else abs(c.y) > 0.22 * W
        if round_xz and near_ground and lateral and s.z < 0.75 * H and s.y < 0.3 * W:
            cands.append((s.z * s.x, p, c, s))
    hubs = {}
    for _, p, c, s in sorted(cands, key=lambda t: -t[0]):
        if BIKE:
            key = "FL" if c.x > 0 else "RL"
        else:
            key = ("F" if c.x > 0 else "R") + ("L" if c.y > 0 else "R")
        if key not in hubs:
            hubs[key] = (Vector((c.x, c.y, c.z)), max(s.x, s.z) / 2)
    print("HUBS", {k: (round(v[0].x, 2), round(v[0].y, 2), round(v[0].z, 2), round(v[1], 2)) for k, v in hubs.items()})
    if len(hubs) < 4:
        print("WARN wheels found:", sorted(hubs))

    wheel_parts = {k: [] for k in hubs}
    for p in parts:
        a, b, c, s = box(p)
        for k, (hub, r) in hubs.items():
            # only what turns with the wheel: parts centred on the hub (tyre, rim, brake disc), or
            # small ones close round it (wheel nuts); calipers and arch liners sit off-centre and
            # stay with the body, or the wheel would wobble round the wrong centre
            # (anything lying wholly inside the tyre's circle: spokes, nuts, discs; an arch liner or a
            # mudflap reaches outside it, and grouped in it would set the wheel spinning off-centre)
            off = (Vector((c.x, c.z)) - Vector((hub.x, hub.z))).length
            if off + max(s.x, s.z) / 2 <= r * 1.03 and abs(c.y - hub.y) < 0.2:
                wheel_parts[k].append(p)
                break


expected_wheels = 2 if BIKE else 4
if len(hubs) != expected_wheels or any(not parts for parts in wheel_parts.values()):
    raise ValueError(f"Expected {expected_wheels} wheel assemblies, found {sorted(hubs)}")


def join(objs, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    return o


taken = {p.name for ps in wheel_parts.values() for p in ps}
rest = [p for p in parts if p.name not in taken]  # (before the joins below remove the wheel parts)
for k, ps in wheel_parts.items():
    if not ps:
        continue
    mesh = join(ps, "wheel_%s_mesh" % k)
    hub, r = hubs[k]
    empty = bpy.data.objects.new("wheel_" + k, None)
    scene.collection.objects.link(empty)
    empty.location = hub
    bpy.context.view_layer.update()  # (or its matrix is still the old one, and the wheel jumps)
    mesh.parent = empty
    mesh.matrix_parent_inverse = empty.matrix_world.inverted()


# lamps and exhausts, found by where they are and what they're made of, since few models name
# them the way the game wants: red lamps at the back light up as tail and brake lights, white
# and clear ones at the front as headlights and running lights; small round pipes low at the
# back are where the flames come out
def mat_info(p):
    names, red, white = [], False, False
    used = {f.material_index for f in p.data.polygons}  # (a split-off part keeps all its parent's slots)
    for i, slot in enumerate(p.material_slots):
        m = slot.material if i in used else None
        if not m:
            continue
        names.append(m.name.lower())
        bsdf = m.node_tree.nodes.get("Principled BSDF") if m.use_nodes else None
        if bsdf and not bsdf.inputs["Base Color"].is_linked:
            r, g, bl, _ = bsdf.inputs["Base Color"].default_value
            red = red or (r > 0.35 and g < 0.12 and bl < 0.12)
            white = white or min(r, g, bl) > 0.6
        if bsdf and "Emission Strength" in bsdf.inputs and bsdf.inputs["Emission Strength"].default_value > 0.5:
            white = white or not red
    return " ".join(names), red, white


def lamp_mat(name, color):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = color
    return m


head_m = lamp_mat("head_lamp", (0.95, 0.94, 0.9, 1))
tail_m = lamp_mat("tail_lamp", (0.45, 0.02, 0.02, 1))
LAMP = re.compile(r"light|lamp|led|drl|brake|stop|tail|indicator")
heads, exhausts, tails = [], [], []
if PRESET and MANUAL_LAMPS:
    # one body, not parts: the headlight beams start at the middle of each side's head_lamp faces
    mw = car.matrix_world
    hi_idx = {i for i, sl in enumerate(car.material_slots) if sl.material and sl.material.name == "head_lamp"}
    for side in (1, -1):
        cs = [mw @ f.center for f in car.data.polygons if f.material_index in hi_idx and (mw @ f.center).y * side > 0]
        if cs:
            heads.append(sum(cs, Vector()) / len(cs))
for p in ([] if PRESET else rest):
    a, b, c, s = box(p)
    names, red, white = mat_info(p)
    if MANUAL_LAMPS and "head_lamp" in names.split():
        heads.append(c)  # (named by hand: only its position is wanted, for the beams)
    if "glass" in names and not LAMP.search(names.replace("glass", "")):
        continue
    if any((Vector((c.x, c.z)) - Vector((h.x, h.z))).length < r * 1.15 for h, r in hubs.values()):
        continue  # (round the wheels: brake parts, not lamps)
    # (lamps are small and sit at lamp height: models often reuse a lamp's material on grilles,
    # intakes and trim, which mustn't light up with them)
    small = max(s) < 0.45
    # which way it faces: lamp lenses look straight out of the tail or the nose (a wing's top,
    # a badge set in the bonnet, or trim along the sides don't)
    fx = sum(f.normal.x * f.area for f in p.data.polygons) / max(1e-6, sum(f.area for f in p.data.polygons))
    # (no higher than the rear deck: a wing's red trim isn't a tail lamp)
    if not MANUAL_LAMPS and c.x < lo.x + 0.2 * L and 0.55 * H < c.z < 0.72 * H and small and fx < -0.25 and (BIKE or abs(c.y) > 0.15 * W) and (red or re.search(r"tail|brake|stop|rear.?light", names)):
        tails.append((p, c.z, list(p.data.materials)))
    elif not MANUAL_LAMPS and c.x > hi.x - 0.2 * L and 0.42 * H < c.z < 0.8 * H and small and (BIKE or abs(c.y) > 0.22 * W) and fx > 0.2 and (re.search(r"head|drl|front.?light|white.?light|lamp", names) or (white and LAMP.search(names))):
        p.data.materials.clear()
        p.data.materials.append(head_m)
        heads.append(c)
    elif re.search(r"exhaust|muffler|tailpipe|tip", names) or (
        c.x < lo.x + 0.1 * L and c.z < 0.4 * H and abs(s.y - s.z) < 0.3 * max(s.y, s.z) and 0.04 < max(s.y, s.z) < 0.2
    ):
        if c.x < lo.x + 0.15 * L:
            exhausts.append(Vector((a.x, c.y, c.z)))
# the tail lamps are one cluster at one height: anything well above it (a wing's red edge, a
# spoiler's trim) is left as it was
if tails:
    zs = sorted(z for _, z, _ in tails)
    floor = zs[len(zs) // 4]
    for p, z, mats in tails:
        if z < floor + 0.1:
            p.data.materials.clear()
            p.data.materials.append(tail_m)
for side in (1, -1):
    pts = [h for h in heads if h.y * side > 0]
    if pts:
        e = bpy.data.objects.new("headlight_" + ("L" if side > 0 else "R"), None)
        scene.collection.objects.link(e)
        e.location = sum(pts, Vector()) / len(pts)
exhausts += pipe_tips
# one flame per pipe (pieces of the same pipe sit within a few cm of each other)
tips = []
for t in sorted(exhausts, key=lambda v: v.y):
    if not tips or (t - tips[-1]).length > 0.08:
        tips.append(t)
# the flames come from the lowest pipe on each side (the real tailpipes, not trim or vents above)
tips = [min(side, key=lambda v: v.z) for side in ([t for t in tips if t.y > 0], [t for t in tips if t.y <= 0]) if side]
for i, t in enumerate(tips):
    e = bpy.data.objects.new("exhaust_%d" % i, None)
    scene.collection.objects.link(e)
    e.location = t
print("LAMPS head %d tail %d, exhausts %d" % (len(heads), sum(1 for _, z, _ in tails if z < floor + 0.1) if tails else 0, len(tips)))
body = join(rest, "body")

# 4. lighter: fewer triangles and smaller textures
objs = meshes()
tris = sum(sum(len(f.vertices) - 2 for f in o.data.polygons) for o in objs)
ratio = min(1.0, MAX_TRIS / max(1, tris))
if ratio < 1:
    for o in objs:
        m = o.modifiers.new("decimate", "DECIMATE")
        m.ratio = ratio if o is body else min(1.0, ratio * 1.6)  # (wheels keep their shape better)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)
for img in bpy.data.images:
    if img.size[0] > MAX_TEX or img.size[1] > MAX_TEX:
        k = MAX_TEX / max(img.size)
        img.scale(max(1, int(img.size[0] * k)), max(1, int(img.size[1] * k)))
# then halve the biggest until they fit the budget, data maps (normal, roughness) before colour ones
used = [i for i in bpy.data.images if i.users and i.size[0] > 0]
while sum(i.size[0] * i.size[1] for i in used) > TEX_BUDGET:
    big = max(used, key=lambda i: (i.size[0] * i.size[1], i.colorspace_settings.name == "Non-Color"))
    if max(big.size) <= 64:
        break
    big.scale(max(1, big.size[0] // 2), max(1, big.size[1] // 2))
print("TEXTURES %d, %.1f Mpx" % (len(used), sum(i.size[0] * i.size[1] for i in used) / 1e6))

# 5. only the lamp parts found above light up: a material whose name happens to start with
# head or tail (the game's markers for lamps) is renamed, or every part using it would glow
for m in bpy.data.materials:
    if m in (head_m, tail_m):
        continue
    if m.name.lower().startswith(("head", "tail")):
        m.name = "m_" + m.name
    # (nor does anything glow by itself: the model's own emissive bits, a badge or a third
    # brake light, would shine day and night whatever the car was doing)
    bsdf = m.node_tree.nodes.get("Principled BSDF") if m.use_nodes else None
    if bsdf and "Emission Strength" in bsdf.inputs:
        bsdf.inputs["Emission Strength"].default_value = 0

tris = sum(sum(len(f.vertices) - 2 for f in o.data.polygons) for o in meshes())
print("OUT %s %.2fx%.2fx%.2f m, %d tris, wheels %s" % (OUT, L, W, H, tris, sorted(k for k, v in wheel_parts.items() if v)))
sys.path.insert(0, os.path.dirname(__file__))
from model_fitment import fit
car_id = os.environ.get("VEHICLE_ID", os.path.basename(os.path.dirname(OUT)))
if os.path.exists(os.path.join(os.path.dirname(__file__), "../../public/vehicles", car_id, "config.json")):
    fit(car_id)
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_draco_mesh_compression_enable=True,
                          export_draco_mesh_compression_level=10, export_image_format="WEBP", export_yup=True)

if PREVIEW:
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.color_type = "MATERIAL"
    scene.render.resolution_x, scene.render.resolution_y = 640, 320
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = L * 1.15
    cam.location = Vector((0, -20, H / 2))
    cam.rotation_euler = (math.pi / 2, 0, 0)  # side on: +x (where the nose should be) on the right
    scene.render.filepath = PREVIEW
    bpy.ops.render.render(write_still=True)

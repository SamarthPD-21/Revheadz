"""Convert ctdabomb's 2013 Cycles LFA to portable PBR and four wheel assemblies.

Called by prepare_import.py. The caller must launch Blender with --disable-autoexec.
"""
from pathlib import Path
import math
import bpy
import bmesh
import numpy as np
from mathutils import Matrix


def prepare(src, out):
    bpy.ops.wm.open_mainfile(filepath=src, use_scripts=False)
    texture_dir = Path(src).parent / 'textures'
    # Render-visible meshes only: the studio and hidden blocker are not vehicle parts.
    for obj in list(bpy.context.scene.objects):
        if obj.type == 'MESH' and (obj.hide_render or obj.name == 'backdrop'):
            bpy.data.objects.remove(obj, do_unlink=True)
    objects = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    # Evaluate modifiers before removing lattice/mirror dependencies, one mesh at a time.
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        for modifier in obj.modifiers:
            if modifier.type == 'SUBSURF':
                modifier.levels = min(modifier.render_levels, 2)
        bpy.context.view_layer.update()
        mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph), depsgraph=depsgraph)
        mesh.transform(obj.matrix_world)
        obj.modifiers.clear()
        obj.data = mesh
        obj.parent = None
        obj.matrix_world = Matrix.Identity(4)
    for obj in list(bpy.context.scene.objects):
        if obj.type != 'MESH':
            bpy.data.objects.remove(obj, do_unlink=True)

    images = {}
    def image(name, data=False):
        key = (name, data)
        if key not in images:
            im = bpy.data.images.load(str(texture_dir / name), check_existing=False)
            if max(im.size) > 512:
                scale = 512 / max(im.size)
                im.scale(round(im.size[0] * scale), round(im.size[1] * scale))
            if data:
                im.colorspace_settings.name = 'Non-Color'
            images[key] = im
        return images[key]

    for mat in list(bpy.data.materials):
        name = mat.name
        mat.use_nodes = True
        nodes, links = mat.node_tree.nodes, mat.node_tree.links
        nodes.clear()
        shader = nodes.new('ShaderNodeBsdfPrincipled')
        output = nodes.new('ShaderNodeOutputMaterial')
        links.new(shader.outputs['BSDF'], output.inputs['Surface'])
        color, metal, rough, alpha = (.025, .025, .025, 1), 0.0, .55, 1.0
        if name == 'car_paint':
            mat.name = 'paint_body'
            color, metal, rough = (.91, .91, .88, 1), .15, .24
            shader.inputs['Coat Weight'].default_value = .4
            shader.inputs['Coat Roughness'].default_value = .14
        elif name in ('Chrome', 'headlights_mirror', 'headlights_miror_bmpS', 'headlights_miror_bmpL'):
            color, metal, rough = (.8, .8, .8, 1), 1, .18
        elif name == 'rims':
            color, metal, rough = (.1025, .1025, .1025, 1), .85, .3
        elif name == 'tire_rubber':
            color, rough = (.012, .012, .012, 1), .82
        elif name == 'brake disc':
            color, metal, rough = (.4, .4, .4, 1), .9, .35
        elif name == 'brake pad':
            color, metal, rough = (.006, .016, .24, 1), .35, .35
        elif name in ('glass', 'headlights_cover', 'headlights_glass', 'tailight glass bump s'):
            color, rough, alpha = (.12, .15, .17, 1), .09, .24 if name == 'glass' else .1
            mat.name = 'window_glass' if name == 'glass' else 'lens_clear_' + name
        elif name == 'taillights_glass_red':
            mat.name = 'lens_red'
            color, rough, alpha = (.42, .003, .006, 1), .18, .25
        elif name in ('glass_orange', 'glossy orange bump'):
            color, rough = (.6, .15, .002, 1), .22
            mat.name = 'indicator_lens_' + name
        elif name == 'headlights_light':
            mat.name = 'head_lamp'
            color, rough = (.95, .94, .85, 1), .18
        elif name.startswith('taillights_light'):
            color, rough = (.35, .005, .008, 1), .24
            mat.name = 'tail_lamp' if name.endswith('high') else 'rear_reflector_low'
        elif name == 'license plate':
            color = (.8, .8, .8, 1)
        elif 'light blocker' in name or name == 'body_bottom':
            color, rough = (.008, .008, .008, 1), .85
        shader.inputs['Base Color'].default_value = color
        shader.inputs['Metallic'].default_value = metal
        shader.inputs['Roughness'].default_value = rough
        shader.inputs['Alpha'].default_value = alpha
        if alpha < 1:
            mat.surface_render_method = 'DITHERED'
            mat.use_backface_culling = True
        def tex(filename, data=False):
            node = nodes.new('ShaderNodeTexImage')
            node.image = image(filename, data)
            return node
        # These supplied maps are tangent normals, despite the old displacement wiring.
        if name in ('headlights_miror_bmpS', 'glossy orange bump', 'tailight glass bump s', 'taillights_glass_red'):
            normal = nodes.new('ShaderNodeNormalMap')
            normal.inputs['Strength'].default_value = .55
            links.new(tex('normals2.png', True).outputs['Color'], normal.inputs['Color'])
            links.new(normal.outputs['Normal'], shader.inputs['Normal'])
        if name in ('grill mask', 'dark plastic(mask)', 'brake disc'):
            filename = {'grill mask':'grill mask2.jpg', 'dark plastic(mask)':'plastic.jpg', 'brake disc':'brakedisc_mask.jpg'}[name]
            links.new(tex(filename, True).outputs['Color'], shader.inputs['Alpha'])
            mat.surface_render_method = 'DITHERED'
        if name == 'tire_rubber':
            # Convert the sidewall height map to a tangent normal, preserving its UVs.
            height = image('mps3_sidewall.jpg', True)
            w, h = height.size
            pixels = np.array(height.pixels[:], dtype=np.float32).reshape(h, w, 4)
            gray = pixels[:, :, :3].mean(axis=2)
            dx = (np.roll(gray, -1, 1) - np.roll(gray, 1, 1)) * 2
            dy = (np.roll(gray, -1, 0) - np.roll(gray, 1, 0)) * 2
            normal = np.stack((-dx, -dy, np.ones_like(dx)), axis=2)
            normal /= np.linalg.norm(normal, axis=2, keepdims=True)
            pixels[:, :, :3] = normal * .5 + .5
            pixels[:, :, 3] = 1
            im = bpy.data.images.new('sidewall_normal', width=w, height=h)
            im.colorspace_settings.name = 'Non-Color'
            im.pixels.foreach_set(pixels.ravel())
            im.pack()
            node = nodes.new('ShaderNodeTexImage'); node.image = im
            normal_node = nodes.new('ShaderNodeNormalMap')
            links.new(node.outputs['Color'], normal_node.inputs['Color'])
            links.new(normal_node.outputs['Normal'], shader.inputs['Normal'])

    # The rear reversing lenses share the source's front emitter material.
    for obj in objects:
        if obj.name == 'tailights_cover.001':
            for slot in obj.material_slots:
                if slot.material and slot.material.name == 'head_lamp':
                    slot.material = slot.material.copy()
                    slot.material.name = 'reversing_lens'

    # Each source wheel mesh contains both sides of one axle after its mirror.
    groups = {k: [] for k in ('FL', 'FR', 'RL', 'RR')}
    brakes = {k: [] for k in groups}
    for obj in list(objects):
        if not obj.name.startswith('tire_'):
            continue
        front = sum(v.co.y for v in obj.data.vertices) / len(obj.data.vertices) < 0
        for left in (True, False):
            cp = obj.copy(); cp.data = obj.data.copy()
            bpy.context.scene.collection.objects.link(cp)
            bm = bmesh.new(); bm.from_mesh(cp.data)
            bmesh.ops.delete(bm, geom=[v for v in bm.verts if (v.co.x > 0) != left], context='VERTS')
            bm.to_mesh(cp.data); bm.free()
            if len(cp.data.vertices):
                key = ('F' if front else 'R') + ('L' if left else 'R')
                (brakes if 'brake pad' in obj.name else groups)[key].append(cp)
        bpy.data.objects.remove(obj, do_unlink=True)
    for collection, prefix in ((groups, 'wheelsrc_'), (brakes, 'brakesrc_')):
        for key, parts in collection.items():
            if not parts:
                raise ValueError('Missing ' + prefix + key)
            bpy.ops.object.select_all(action='DESELECT')
            for obj in parts:
                obj.select_set(True)
            bpy.context.view_layer.objects.active = parts[0]
            bpy.ops.object.join()
            bpy.context.object.name = prefix + key
    # Keep the smooth body silhouette, but simplify dense grille and tread geometry.
    for obj in [o for o in bpy.context.scene.objects if o.type == 'MESH']:
        tris = sum(len(f.vertices) - 2 for f in obj.data.polygons)
        target = 22000 if obj.name == 'body_main' else 6500 if obj.name.startswith('wheelsrc') else 3500
        if tris > target:
            bpy.context.view_layer.objects.active = obj
            mod = obj.modifiers.new('surface reduction', 'DECIMATE')
            mod.ratio = target / tris
            bpy.ops.object.modifier_apply(modifier=mod.name)
        for face in obj.data.polygons:
            face.use_smooth = True
        obj.data.set_sharp_from_angle(angle=math.radians(55))
    # Orient the nose before import so the separate calipers share its transform.
    for obj in bpy.context.scene.objects:
        if obj.type == 'MESH':
            obj.data.transform(Matrix.Rotation(math.pi, 4, 'Z'))
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_image_format='WEBP')
    print('PREPARED lexus_lfa', flush=True)


def register_surfaces():
    """Record the actual lamp islands and three central pipe mouths in glTF space."""
    import json
    from mathutils import Vector
    root = Path(__file__).resolve().parents[2]
    def components(material, predicate):
        result = []
        for obj in bpy.context.scene.objects:
            if obj.type != 'MESH':
                continue
            positions = [obj.matrix_world @ v.co for v in obj.data.vertices]
            faces = [f for f in obj.data.polygons
                     if obj.data.materials[f.material_index]
                     and obj.data.materials[f.material_index].name == material
                     and predicate(obj.matrix_world @ f.center)]
            adjacency = {}
            for face in faces:
                for vertex in face.vertices:
                    adjacency.setdefault(vertex, set()).update(face.vertices)
            while adjacency:
                todo = [next(iter(adjacency))]; seen = set()
                while todo:
                    vertex = todo.pop()
                    if vertex in seen:
                        continue
                    seen.add(vertex)
                    todo.extend(adjacency.pop(vertex, ()))
                result.append(np.array([positions[v] for v in seen]))
        return result
    def gltf(point):
        return [round(float(point[0]), 5), round(float(point[2]), 5), round(float(-point[1]), 5)]
    lamps = {}
    for kind, material, direction in [('head', 'head_lamp', 1), ('tail', 'tail_lamp', -1)]:
        rings = []
        centres = []
        for pts in components(material, lambda p: p.x * direction > 1.4):
            low, high = pts.min(0), pts.max(0)
            centre = (low + high) / 2
            radius = min(high[1] - low[1], high[2] - low[2]) * .38
            if radius < .001:
                continue
            centre[0] = (high[0] if direction > 0 else low[0]) + direction * .0006
            if any(np.linalg.norm(centre - previous) < radius * .5 for previous in centres):
                continue
            centres.append(centre.copy())
            ring = [gltf(centre)]
            for fraction in (.5, 1):
                for i in range(12):
                    angle = i * math.tau / 12
                    ring.append(gltf(centre + np.array([0, math.cos(angle), math.sin(angle)]) * radius * fraction))
            rings.append([v for point in ring for v in point])
        if not rings:
            raise ValueError('Missing ' + kind + ' lamp surfaces')
        lamps[kind] = rings
    outlets = []
    for pts in components('Chrome', lambda p: p.x < -2.05 and abs(p.y) < .2 and p.z < .55):
        lip = pts[pts[:, 0] < pts[:, 0].min() + .002]
        if len(lip) < 6:
            continue
        low, high = lip.min(0), lip.max(0)
        radius = min(high[1] - low[1], high[2] - low[2]) / 2
        if not .015 < radius < .06:
            continue
        centre = (low + high) / 2
        centre[0] = pts[:, 0].min() - .001
        position = gltf(centre)
        if any(np.linalg.norm(np.array(position) - entry['position']) < .01 for entry in outlets):
            continue
        outlets.append(dict(position=position, radius=round(float(radius), 5)))
    if len(outlets) != 3:
        raise ValueError(f'Expected three LFA pipe mouths, found {outlets}')
    for obj in list(bpy.context.scene.objects):
        if obj.name.startswith('exhaust_'):
            bpy.data.objects.remove(obj, do_unlink=True)
    for i, outlet in enumerate(outlets):
        obj = bpy.data.objects.new('exhaust_' + str(i), None)
        bpy.context.scene.collection.objects.link(obj)
        x, z, minus_y = outlet['position']
        obj.location = Vector((x, -minus_y, z))
    for filename, entry in [('lamp-surfaces.json', lamps), ('exhaust-outlets.json', outlets)]:
        path = root / 'lib/cruise' / filename
        doc = json.loads(path.read_text())
        doc['lexus_lfa'] = entry
        path.write_text(json.dumps(doc, indent=2) + '\n')
    print('LFA surfaces', {k: len(v) for k, v in lamps.items()}, 'outlets', outlets, flush=True)

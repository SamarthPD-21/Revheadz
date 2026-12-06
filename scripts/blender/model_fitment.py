"""Measurements in Blender's car space: +X forward, +Z up, Y across the axle."""
import math
import re
import json
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree


def wheel_nodes():
    pattern = re.compile(r"^wheel_?(fl|fr|rl|rr)", re.I)
    return sorted((o for o in bpy.context.scene.objects if pattern.match(o.name)
                   and not any(pattern.match(p.name) for p in ancestors(o))), key=lambda o: o.name)


def ancestors(obj):
    while obj.parent:
        obj = obj.parent
        yield obj


def points(objects):
    return np.array([tuple(o.matrix_world @ v.co) for o in objects if o.type == "MESH" for v in o.data.vertices])


def wheel_points(wheel):
    return points([wheel, *wheel.children_recursive])


def body_meshes():
    wheels = wheel_nodes()
    excluded = {o for w in wheels for o in [w, *w.children_recursive]}
    return [o for o in bpy.context.scene.objects if o.type == "MESH" and o not in excluded
            and not o.name.lower().startswith(("brake_", "caliper_"))]


def body_tree():
    verts, faces = [], []
    for o in body_meshes():
        offset = len(verts)
        verts.extend(o.matrix_world @ v.co for v in o.data.vertices)
        faces.extend(tuple(offset + i for i in p.vertices) for p in o.data.polygons)
    return BVHTree.FromPolygons(verts, faces)


def measure(enclosed=True):
    """Read local fender lips by lateral ray casts; never use mirrors or overall width.

    Arch samples are the first outboard skin above the hub at 17 longitudinal stations.
    The circle is an estimate for noncircular openings; raw samples stay in the report.
    Open-wheel vehicles have no body-side/arch measurement.
    """
    bpy.context.view_layer.update()
    body = points(body_meshes())
    all_pts = points([o for o in bpy.context.scene.objects if o.type == "MESH"])
    floor = float(all_pts[:, 2].min())
    mid_y = float((all_pts[:, 1].min() + all_pts[:, 1].max()) / 2)
    tree = body_tree() if enclosed else None
    result = []
    for w in wheel_nodes():
        pts = wheel_points(w)
        low, high = pts.min(axis=0), pts.max(axis=0)
        ctr = (low + high) / 2
        radius = (high[2] - low[2]) / 2
        side = 1 if ctr[1] > mid_y else -1
        row = dict(name=w.name, centre=ctr.tolist(), hub=list(w.matrix_world.translation),
                   radius=float(radius), width=float(high[1] - low[1]),
                   ground_mm=float((low[2] - floor) * 1000),
                   hub_error_mm=float(np.linalg.norm(np.array(w.matrix_world.translation) - ctr) * 1000))
        if enclosed:
            # Look only around the wheel's shoulder, below mirrors and above the rocker.
            near = body[(abs(body[:, 0] - ctr[0]) < radius * 0.6)
                        & (body[:, 2] > ctr[2] + radius * 0.5)
                        & (body[:, 2] < ctr[2] + radius * 1.7)
                        & ((body[:, 1] - mid_y) * side > 0)]
            width = float(np.quantile((near[:, 1] - mid_y) * side, 0.98)) if len(near) else 0
            samples, lips = [], []
            for x in np.linspace(ctr[0] - radius * 1.25, ctr[0] + radius * 1.25, 17):
                for z in np.arange(ctr[2], ctr[2] + radius * 1.8, 0.005):
                    hit, normal, _, _ = tree.ray_cast(Vector((x, mid_y + side * 5, z)), Vector((0, -side, 0)), 5)
                    if hit and (hit.y - mid_y) * side > width * 0.97:
                        samples.append([float(x), float(z)])
                        lips.append((hit.y - mid_y) * side)
                        break
            # The central upper lip measures offset; side samples below the hub are not an arch crown.
            crown = [(p, y) for p, y in zip(samples, lips) if abs(p[0] - ctr[0]) < radius * 0.45]
            lip = float(np.median([y for _, y in crown])) if crown else width
            outer = float(max((pts[:, 1] - mid_y) * side))
            row.update(body_side=float(mid_y + side * lip), poke_mm=float((outer - lip) * 1000),
                       arch_samples=samples)
            upper = np.array([p for p in samples if p[1] > ctr[2] + radius * 0.35])
            if len(upper) >= 5:
                a = np.c_[2 * upper[:, 0], 2 * upper[:, 1], np.ones(len(upper))]
                cx, cz, k = np.linalg.lstsq(a, (upper ** 2).sum(axis=1), rcond=None)[0]
                r = math.sqrt(max(0, k + cx * cx + cz * cz))
                residual = np.abs(np.hypot(upper[:, 0] - cx, upper[:, 1] - cz) - r).max()
                if radius * 0.6 < r < radius * 2 and residual < 0.035:
                    row.update(arch_centre=[float(cx), float(cz)], arch_radius=float(r),
                               arch_dx_mm=float((ctr[0] - cx) * 1000),
                               arch_dz_mm=float((ctr[2] - cz) * 1000),
                               arch_clearance_mm=float((r - radius) * 1000))
            if crown:
                top = max(p[1] for p, _ in crown)
                row['arch_top'] = float(top)
                row['top_gap_mm'] = float((top - high[2]) * 1000)
        result.append(row)
    return dict(wheels=result, triangles=sum(len(p.vertices) - 2 for o in bpy.context.scene.objects
                                            if o.type == "MESH" for p in o.data.polygons),
                bounds=[all_pts.min(axis=0).tolist(), all_pts.max(axis=0).tolist()])


def fit(car_id, inset=0.006, clearance=0.012):
    """Fit existing wheel assemblies without moving the body or its lamp calibrations.

    Uniform tyre resizing keeps the rim and sidewall proportions. Brakes follow the hub;
    empty wheel nodes keep unit scale and world-aligned axes for steering and rotation.
    Bikes and single-seaters only need ground contact, with no enclosed-arch rule.
    """
    cfg_path = Path(__file__).resolve().parents[2] / 'public/vehicles' / car_id / 'config.json'
    cfg = json.loads(cfg_path.read_text())
    enclosed = cfg['type'] != 'bike' and cfg['ui']['silhouette'] != 'formula'
    expected = 2 if cfg['type'] == 'bike' else 4
    if len(wheel_nodes()) != expected:
        raise ValueError(f"{car_id}: expected {expected} wheel assemblies")
    before = measure(enclosed)
    floor = before['bounds'][0][2]
    nodes = {w.name: w for w in wheel_nodes()}
    for iteration in range(10):
        current = measure(enclosed)
        if iteration and all(abs(w['ground_mm']) < 0.5 and
                             (not enclosed or abs(w['poke_mm'] + inset * 1000) < 0.5) and
                             w.get('top_gap_mm', clearance * 1000) >= (clearance * 1000 - 2)
                             for w in current['wheels']):
            break
        # A shared radius on either side of an axle avoids introducing roll or stagger.
        ratios = {}
        for row in current['wheels']:
            axle = re.search(r'(fl|fr|rl|rr)', row['name'], re.I).group(1)[0].lower()
            ratio = 1.0
            if enclosed and 'arch_top' in row:
                ratio = min(1.0, (row['arch_top'] - floor - clearance) / (2 * row['radius']))
                if ratio < 0.85:
                    raise ValueError(f"{car_id} {row['name']}: arch needs manual review (radius ratio {ratio:.3f})")
            ratios[axle] = min(ratios.get(axle, 1.0), ratio)
        for row in current['wheels']:
            wheel = nodes[row['name']]
            old = Vector(row['centre'])
            axle = re.search(r'(fl|fr|rl|rr)', row['name'], re.I).group(1)[0].lower()
            ratio = ratios[axle]
            if ratio > 0.998:
                ratio = 1.0
            new = old.copy()
            new.z = floor + row['radius'] * ratio
            if enclosed:
                side = 1 if old.y > 0 else -1
                new.y = row['body_side'] - side * (row['width'] * ratio / 2 + inset)
            transform = Matrix.Translation(new) @ Matrix.Scale(ratio, 4) @ Matrix.Translation(-old)
            children = {c: transform @ c.matrix_world for c in wheel.children}
            wheel.matrix_world = Matrix.Translation(new)
            bpy.context.view_layer.update()
            for child, matrix in children.items():
                child.matrix_world = matrix
            tag = re.search(r'(fl|fr|rl|rr)', row['name'], re.I).group(1)
            brake = bpy.data.objects.get('brake_' + tag.upper()) or bpy.data.objects.get('brake_' + tag.lower())
            if brake:
                brake.matrix_world = transform @ brake.matrix_world
            bpy.context.view_layer.update()
    after = measure(enclosed)
    for row in after['wheels']:
        if row['ground_mm'] > 1 or row['ground_mm'] < -1:
            raise ValueError(f"{car_id} {row['name']}: ground contact {row['ground_mm']:.1f} mm")
        if enclosed and not -12 <= row['poke_mm'] <= -2:
            raise ValueError(f"{car_id} {row['name']}: fender offset {row['poke_mm']:.1f} mm")
    return before, after

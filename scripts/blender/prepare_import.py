"""Prepare dense source meshes and named wheel/brake assemblies before import.

Blender --background --python scripts/blender/prepare_import.py -- <source.glb> <out.glb> <vehicle id>
"""
import bpy,sys,re,math,os,pathlib
import numpy as np
from mathutils import Vector,Matrix
src,out,kind=sys.argv[-3:]
if kind == 'lexus_lfa' and src.lower().endswith('.blend'):
 sys.path.insert(0, str(pathlib.Path(__file__).parent))
 from prepare_lfa import prepare
 prepare(src, out)
 raise SystemExit(0)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src);bpy.context.view_layer.update()
objects=[o for o in bpy.context.scene.objects if o.type=='MESH']
# Reduce the dense Corvette before copying or combining its meshes.
source_wheels=set();source_brakes=set()
if kind=='corvette_z06':
 triangle_target=int(os.environ.get('MAX_TRIS','110000'))
 texture_limit=int(os.environ.get('MAX_TEX','512'))
 for o in list(objects):
  if o.name.startswith('Roof_1_'):
   objects.remove(o);bpy.data.objects.remove(o,do_unlink=True)
 total=sum(len(o.data.polygons) for o in objects)
 source_ratio=min(1,triangle_target/total)
 for o in objects:
  parent=o.parent;names=[]
  while parent:
   names.append(parent.name.lower());parent=parent.parent
  if 'wheels' in names:source_wheels.add(o)
  if any(n=='caliper' for n in names):source_brakes.add(o)
  if len(o.data.polygons)>200:
   bpy.context.view_layer.objects.active=o
   mod=o.modifiers.new('surface reduction','DECIMATE');mod.ratio=max(source_ratio,min(1,100/len(o.data.polygons)))
   bpy.ops.object.modifier_apply(modifier=mod.name)
 for image in bpy.data.images:
  if image.size[0] and max(image.size)>texture_limit:
   ratio=texture_limit/max(image.size);image.scale(max(1,round(image.size[0]*ratio)),max(1,round(image.size[1]*ratio)))

# Bake transforms before separating the paired axle meshes.
for o in objects:
 o.data=o.data.copy();o.data.transform(o.matrix_world);o.parent=None;o.matrix_world=Matrix.Identity(4)
 if kind=='synth_v6':o.data.transform(Matrix.Scale(.01,4)@Matrix.Rotation(-math.pi/2,4,'X'))
for o in list(bpy.context.scene.objects):
 if o.type!='MESH':bpy.data.objects.remove(o,do_unlink=True)
def box(o):
 a=np.array([tuple(v.co) for v in o.data.vertices]);return a.min(0),a.max(0)
boxes={o:box(o) for o in objects}
wheel_parts={k:[] for k in ['FL','FR','RL','RR']}
brake_parts={k:[] for k in wheel_parts}
if kind=='v10_supercar':
 import bmesh
 for o in objects:
  names={m.name for m in o.data.materials if m}
  if not names.intersection({'31Mtl','Tire1Mtl'}):continue
  for front in [True,False]:
   for left in [True,False]:
    cp=o.copy();cp.data=o.data.copy();bpy.context.scene.collection.objects.link(cp)
    bm=bmesh.new();bm.from_mesh(cp.data)
    bmesh.ops.delete(bm,geom=[v for v in bm.verts if (v.co.y<61)!=front or (v.co.x>-106.8)!=left],context='VERTS')
    bm.to_mesh(cp.data);bm.free()
    if len(cp.data.vertices):wheel_parts[('F' if front else 'R')+('L' if left else 'R')].append(cp)
    else:bpy.data.objects.remove(cp,do_unlink=True)
  bpy.data.objects.remove(o,do_unlink=True)
 head=bpy.data.materials.new('head_lamp')
 for o in bpy.context.scene.objects:
  if o.type!='MESH':continue
  slots={i for i,m in enumerate(o.data.materials) if m and m.name=='L1Mtl'}
  if not slots:continue
  index=len(o.data.materials);o.data.materials.append(head)
  for face in o.data.polygons:
   if face.material_index in slots and face.center.y<56.5:face.material_index=index
 for m in bpy.data.materials:
  if m.name=='11Mtl':m.name='paint_body'
  if m.name=='L4Mtl':m.name='tail_lamp'
  if not m.use_nodes:continue
  shader=m.node_tree.nodes.get('Principled BSDF')
  if m.name=='paint_body':
   shader.inputs['Base Color'].default_value=(.38,.4,.42,1)
   shader.inputs['Metallic'].default_value=.35;shader.inputs['Roughness'].default_value=.32
  if m.name in ['31Mtl','F2Mtl','Meshpart2Mtl']:
   shader.inputs['Metallic'].default_value=.65;shader.inputs['Roughness'].default_value=.3
  if m.name=='Meshpart1Mtl':
   shader.inputs['Base Color'].default_value=(.10,.14,.18,1);shader.inputs['Alpha'].default_value=.18
   shader.inputs['Roughness'].default_value=.12;m.surface_render_method='DITHERED'
if kind=='synth_v6':
 import bmesh
 for o in objects:
  names={m.name for m in o.data.materials if m}
  if not names.intersection({'tire','material','brakedisk'}):continue
  for front in [True,False]:
   for left in [True,False]:
    cp=o.copy();cp.data=o.data.copy();bpy.context.scene.collection.objects.link(cp)
    bm=bmesh.new();bm.from_mesh(cp.data)
    bmesh.ops.delete(bm,geom=[v for v in bm.verts if (v.co.y<0)!=front or (v.co.x>0)!=left],context='VERTS')
    bm.to_mesh(cp.data);bm.free()
    if len(cp.data.vertices):(brake_parts if 'brakedisk' in names else wheel_parts)[('F' if front else 'R')+('L' if left else 'R')].append(cp)
    else:bpy.data.objects.remove(cp,do_unlink=True)
  bpy.data.objects.remove(o,do_unlink=True)
 head=bpy.data.materials.new('head_lamp')
 for o in bpy.context.scene.objects:
  if o.type!='MESH':continue
  lo,hi=box(o)
  if (lo[1]+hi[1])/2<-1.35 and lo[2]>.5:
   for slot in o.material_slots:
    if slot.material and slot.material.name=='clearglass':slot.material=head
 for m in bpy.data.materials:
  if m.name=='redglass':m.name='tail_lamp'
  if m.name=='carpaint':m.name='paint_body'
  if not m.use_nodes:continue
  shader=m.node_tree.nodes.get('Principled BSDF')
  if m.name=='paint_body':
   shader.inputs['Base Color'].default_value=(.3,.32,.34,1)
   shader.inputs['Metallic'].default_value=.35;shader.inputs['Roughness'].default_value=.32
  if m.name in ['tire','black']:
   shader.inputs['Base Color'].default_value=(.018,.02,.022,1)
   shader.inputs['Metallic'].default_value=0;shader.inputs['Roughness'].default_value=.8
  if m.name in ['material','chrome']:
   shader.inputs['Metallic'].default_value=.7;shader.inputs['Roughness'].default_value=.28
  if m.name=='windowglass':
   shader.inputs['Base Color'].default_value=(.08,.11,.14,1);shader.inputs['Alpha'].default_value=.25
   shader.inputs['Roughness'].default_value=.12;m.surface_render_method='DITHERED'
if kind=='twin_turbo_i6':
 for o,(lo,hi) in boxes.items():
  n=int(o.name.split('_')[1])
  c=(lo+hi)/2
  if 170<=n<=227 or 229<=n<=235:
   key=('F' if c[1]<0 else 'R')+('L' if c[0]>.06 else 'R')
   (brake_parts if 229<=n<=235 else wheel_parts)[key].append(o)
 for m in bpy.data.materials:
  if m.name in ['chrome_010.001','chrome_010.006']:m.name='head_lamp' if m.name=='chrome_010.001' else 'head_lamp_drl'
  if m.name=='r_glass_001':m.name='tail_lamp'
  if m.name=='body_001':m.name='paint_body'
  if not m.use_nodes:continue
  shader=m.node_tree.nodes.get('Principled BSDF')
  if m.name in ['glass_001','d_glass_002']:
   shader.inputs['Base Color'].default_value=(.10,.14,.18,1)
   shader.inputs['Alpha'].default_value=.15 if m.name=='glass_001' else .28
   shader.inputs['Roughness'].default_value=.12
   m.surface_render_method='DITHERED'
  if m.name=='paint_body':
   for slot in ['Normal','Base Color','Metallic','Roughness']:
    for link in list(shader.inputs[slot].links):m.node_tree.links.remove(link)
   shader.inputs['Base Color'].default_value=(.32,.38,.46,1)
   shader.inputs['Metallic'].default_value=.4;shader.inputs['Roughness'].default_value=.3
  if m.name in ['black_m_003','silver_002','silver_003']:
   for slot in ['Normal','Base Color','Metallic','Roughness']:
    for link in list(shader.inputs[slot].links):m.node_tree.links.remove(link)
   shader.inputs['Base Color'].default_value=(.16,.17,.18,1)
   shader.inputs['Metallic'].default_value=.65;shader.inputs['Roughness'].default_value=.3
 head=bpy.data.materials['head_lamp']
 for o in objects:
  for slot in o.material_slots:
   if slot.material and slot.material.name=='head_lamp_drl':slot.material=head
if kind=='corvette_z06':
 tyres=[o for o in objects if any(m and m.name=='Tire' for m in o.data.materials)]
 centres={o:(boxes[o][0]+boxes[o][1])/2 for o in tyres}
 for o in source_wheels:
  c=(boxes[o][0]+boxes[o][1])/2
  tyre=min(tyres,key=lambda t:(centres[t]-c).dot(centres[t]-c))
  hub=centres[tyre];key=('F' if hub[1]<0 else 'R')+('L' if hub[0]>0 else 'R')
  (brake_parts if o in source_brakes else wheel_parts)[key].append(o)
 # Separate front and rear emitters which share the source material.
 lamp_materials={}
 for o in objects:
  for slot in o.material_slots:
   m=slot.material
   if m and m.name=='Light_Source':
    name='head_lamp' if (boxes[o][0][1]+boxes[o][1][1])/2<0 else 'tail_lamp'
    if name not in lamp_materials:
     lamp_materials[name]=m.copy();lamp_materials[name].name=name
    slot.material=lamp_materials[name]
 for m in bpy.data.materials:
  if m.name=='Corvette_Yellow':
   m.name='paint_body'
   if m.use_nodes:
    shader=m.node_tree.nodes.get('Principled BSDF');shader.inputs['Roughness'].default_value=.32;shader.inputs['Metallic'].default_value=.35
if kind=='gt_racer':
 import bmesh
 for o in objects:
  names={m.name for m in o.data.materials if m}
  if not names.intersection({'Pneu','Jante','Jante_logo','Disk','Frein'}):continue
  for front in [True,False]:
   for left in [True,False]:
    cp=o.copy();cp.data=o.data.copy();bpy.context.scene.collection.objects.link(cp)
    bm=bmesh.new();bm.from_mesh(cp.data)
    bmesh.ops.delete(bm,geom=[v for v in bm.verts if (v.co.y<0)!=front or (v.co.x>0)!=left],context='VERTS')
    bm.to_mesh(cp.data);bm.free()
    if len(cp.data.vertices):(brake_parts if 'Frein' in names else wheel_parts)[('F' if front else 'R')+('L' if left else 'R')].append(cp)
  bpy.data.objects.remove(o,do_unlink=True)
 head=bpy.data.materials.get('Phare.001');head.name='head_lamp'
 for o in bpy.context.scene.objects:
  if o.type!='MESH':continue
  for slot in o.material_slots:
   if slot.material and slot.material.name=='Phare_optique':slot.material=head
 for old,new in [('Feux_rouge','tail_lamp'),('Body','paint_body')]:bpy.data.materials[old].name=new
 for name in ['Vitre','Phare_vitre.001']:
  m=bpy.data.materials.get(name)
  if m and m.use_nodes:
   shader=m.node_tree.nodes.get('Principled BSDF')
   for slot in ['Base Color','Alpha','Roughness','Transmission Weight']:
    for link in list(shader.inputs[slot].links):m.node_tree.links.remove(link)
   shader.inputs['Base Color'].default_value=(.12,.17,.20,1);shader.inputs['Alpha'].default_value=.24 if name=='Vitre' else .12
   shader.inputs['Roughness'].default_value=.12;shader.inputs['Metallic'].default_value=0
   m.surface_render_method='DITHERED'
 paint=bpy.data.materials['paint_body'];paint.use_nodes=True;b=paint.node_tree.nodes.get('Principled BSDF')
 for slot in ['Base Color','Metallic','Roughness']:
  for link in list(b.inputs[slot].links):paint.node_tree.links.remove(link)
 b.inputs['Base Color'].default_value=(.58,.008,.014,1);b.inputs['Metallic'].default_value=.25;b.inputs['Roughness'].default_value=.28
if kind=='bmw_m3_e46':
 for tyre in [o for o in objects if any(m and m.name=='tire-low' for m in o.data.materials)]:
  a,b=boxes[tyre];c=(a+b)/2;key=('F' if c[1]<0 else 'R')+('L' if c[0]>0 else 'R')
  for o,(lo,hi) in boxes.items():
   mid=(lo+hi)/2;s=hi-lo
   if abs(mid[0]-c[0])<.25 and abs(mid[1]-c[1])<.28 and abs(mid[2]-c[2])<.25 and max(s)<.85:
    (brake_parts if any('caliper' in m.name.lower() for m in o.data.materials if m) else wheel_parts)[key].append(o)
  if key[0]=='F':
   xy=np.array([tuple(v.co)[:2] for v in tyre.data.vertices]);ev,axes=np.linalg.eigh(np.cov(xy.T));axis=axes[:,0];angle=math.atan2(axis[1],axis[0]);angle=(angle+math.pi/2)%math.pi-math.pi/2
   t=Matrix.Translation(Vector(c))@Matrix.Rotation(-angle,4,'Z')@Matrix.Translation(-Vector(c))
   for o in wheel_parts[key]:o.data.transform(t)
elif kind=='hellcat':
 for o,(lo,hi) in boxes.items():
  c=(lo+hi)/2;s=hi-lo
  n=int(o.name.split('_')[1])
  if 100<=n<=130:
   key=('F' if c[1]<0 else 'R')+('L' if c[0]>0 else 'R');wheel_parts[key].append(o)
elif kind=='pagani_zonda':
 import bmesh
 for o in objects:
  if not any(x in o.name.lower() for x in ['tires','wheels','disk brake','disc brake','brake screws','brake calipers']):continue
  lo,hi=boxes[o];middle=(lo[0]+hi[0])/2
  for positive in [True,False]:
   cp=o.copy();cp.data=o.data.copy();bpy.context.scene.collection.objects.link(cp)
   bm=bmesh.new();bm.from_mesh(cp.data)
   bmesh.ops.delete(bm,geom=[v for v in bm.verts if (v.co.x>middle)!=positive],context='VERTS');bm.to_mesh(cp.data);bm.free()
   if len(cp.data.vertices):(brake_parts if 'caliper' in o.name.lower() else wheel_parts)[('F' if 'Front' in o.name else 'R')+('L' if positive else 'R')].append(cp)
  bpy.data.objects.remove(o,do_unlink=True)
if kind=='ferrari_f40':
 tyres=[]
 for o,(lo,hi) in boxes.items():
  c=(lo+hi)/2;size=hi-lo
  if abs(c[0])>.55 and .55<size[2]<.8 and size[0]<.45 and abs(size[1]-size[2])<.06:
   tyres.append((o,c,size[2]/2))
 for tyre,c,r in tyres:
  key=('F' if c[1]<0 else 'R')+('L' if c[0]>0 else 'R')
  if wheel_parts[key]:continue
  for o,(lo,hi) in boxes.items():
   mid=(lo+hi)/2;size=hi-lo
   if abs(mid[0]-c[0])<.2 and math.hypot(mid[1]-c[1],mid[2]-c[2])+max(size[1],size[2])/2<r*1.04:wheel_parts[key].append(o)
if kind=='lexus_lfa':
 import bmesh
 for o in objects:
  if not o.name.startswith('Circle'):continue
  lo,hi=boxes[o];middle=(lo[1]+hi[1])/2
  for positive in [True,False]:
   cp=o.copy();cp.data=o.data.copy();bpy.context.scene.collection.objects.link(cp)
   bm=bmesh.new();bm.from_mesh(cp.data)
   bmesh.ops.delete(bm,geom=[v for v in bm.verts if (v.co.y>middle)!=positive],context='VERTS');bm.to_mesh(cp.data);bm.free()
   if len(cp.data.vertices):wheel_parts[('F' if (lo[0]+hi[0])/2<0 else 'R')+('R' if positive else 'L')].append(cp)
  bpy.data.objects.remove(o,do_unlink=True)
if kind=='hellcat':
 import bmesh
 for o in objects:
  if not 18<=int(o.name.split('_')[1])<=32:continue
  lo,hi=boxes[o];middle=(lo[0]+hi[0])/2
  for positive in [True,False]:
   cp=o.copy();cp.data=o.data.copy();bpy.context.scene.collection.objects.link(cp)
   bm=bmesh.new();bm.from_mesh(cp.data)
   bmesh.ops.delete(bm,geom=[v for v in bm.verts if (v.co.x>middle)!=positive],context='VERTS');bm.to_mesh(cp.data);bm.free()
   if len(cp.data.vertices):brake_parts[('F' if (lo[1]+hi[1])/2<0 else 'R')+('L' if positive else 'R')].append(cp)
  bpy.data.objects.remove(o,do_unlink=True)
if kind=='gt_racer':
 for key,parts in brake_parts.items():
  tyres=[o for o in wheel_parts[key] if any(m and m.name=='Pneu' for m in o.data.materials)]
  if not tyres or not parts:continue
  lo,hi=box(tyres[0]);hub=(lo+hi)/2
  for o in parts:
   lo,hi=box(o);centre=(lo+hi)/2
   target=hub.copy();target[0]*=.90;target[1]+=.35
   o.data.transform(Matrix.Translation(Vector(target-centre)))
for key,parts in brake_parts.items():
 if not parts:continue
 bpy.ops.object.select_all(action='DESELECT')
 for o in parts:o.select_set(True)
 bpy.context.view_layer.objects.active=parts[0];bpy.ops.object.join();bpy.context.object.name='brakesrc_'+key
for key,parts in wheel_parts.items():
 if not parts:raise ValueError('missing '+key)
 bpy.ops.object.select_all(action='DESELECT')
 for o in parts:o.select_set(True)
 bpy.context.view_layer.objects.active=parts[0];bpy.ops.object.join();bpy.context.object.name='wheelsrc_'+key
if kind=='synth_v6':
 import bmesh
 panels=[o for o in bpy.context.scene.objects if o.type=='MESH' and any(m and m.name=='paint_body' for m in o.data.materials)]
 bpy.ops.object.select_all(action='DESELECT')
 for o in panels:o.select_set(True)
 bpy.context.view_layer.objects.active=panels[0];bpy.ops.object.join()
 panel=bpy.context.object
 bm=bmesh.new();bm.from_mesh(panel.data)
 bmesh.ops.remove_doubles(bm,verts=list(bm.verts),dist=.00001)
 bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces));bm.to_mesh(panel.data);bm.free()
 if panel.data.has_custom_normals:bpy.ops.mesh.customdata_custom_splitnormals_clear()
 for face in panel.data.polygons:face.use_smooth=True
 panel.data.set_sharp_from_angle(angle=math.radians(50))
# Reduce each mesh while it is small; joining the original dense parts can exhaust memory.
objects=[o for o in bpy.context.scene.objects if o.type=='MESH'];total=sum(len(o.data.polygons) for o in objects)
target = int(os.environ.get('MAX_TRIS', '110000')) if kind in {'corvette_z06', 'ferrari_f40', 'pagani_zonda', 'bmw_m3_e46', 'hellcat'} else 110000
ratio=min(1,target/total)
if kind == 'synth_v6':
    target = int(os.environ.get('MAX_TRIS', '200000'))
    preserved = sum(len(obj.data.polygons) for obj in objects if len(obj.data.polygons) <= 250)
    synth_reduction = min(1.0, max(0, target - preserved) / max(1, total - preserved))
if kind == 'twin_turbo_i6':
    # Keep fine exterior contours and preserve the existing exhaust outlet fitment.
    target = int(os.environ.get('MAX_TRIS', '200000'))
    fixed_ratios = {}
    weights = {}
    for obj in objects:
        materials = {material.name for material in obj.data.materials if material}
        if len(obj.data.polygons) <= 250:
            fixed_ratios[obj] = 1.0
        elif 'chrome_010.005' in materials:
            fixed_ratios[obj] = 0.16
        elif 'paint_body' in materials:
            weights[obj] = 4.5
        elif 'tail_lamp' in materials:
            weights[obj] = 3.0
        else:
            weights[obj] = 1.0
    reserved = sum(len(obj.data.polygons) * rate for obj, rate in fixed_ratios.items())
    weighted = sum(len(obj.data.polygons) * weight for obj, weight in weights.items())
    m4_ratio = max(0, target - reserved) / max(1, weighted)
for o in objects:
 # Keep the 458's authored split normals; its final reduction happens during import.
 if kind in ['gt_racer','v10_supercar']:continue
 if kind == 'twin_turbo_i6':
  reduction = fixed_ratios[o] if o in fixed_ratios else min(1.0, max(4 / len(o.data.polygons), m4_ratio * weights[o]))
  if reduction < 1:
   bpy.context.view_layer.objects.active = o
   mod = o.modifiers.new('surface reduction', 'DECIMATE')
   mod.ratio = reduction
   bpy.ops.object.modifier_apply(modifier=mod.name)
  continue
 if kind=='synth_v6':
  if len(o.data.polygons)>250 and synth_reduction < 1:
   bpy.context.view_layer.objects.active=o
   mod=o.modifiers.new('surface reduction','DECIMATE');mod.ratio=synth_reduction
   bpy.ops.object.modifier_apply(modifier=mod.name)
  if any(m and m.name=='paint_body' for m in o.data.materials):
   mod=o.modifiers.new('panel normals','WEIGHTED_NORMAL');mod.keep_sharp=True;mod.weight=50
   bpy.ops.object.modifier_apply(modifier=mod.name)
  continue
 import bmesh
 bm=bmesh.new();bm.from_mesh(o.data);bmesh.ops.remove_doubles(bm,verts=list(bm.verts),dist=0.00001);bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces));bm.to_mesh(o.data);bm.free()
 if len(o.data.polygons)>250:
  bpy.context.view_layer.objects.active=o;mod=o.modifiers.new('surface reduction','DECIMATE');mod.ratio=max(ratio,min(1,100/len(o.data.polygons)));bpy.ops.object.modifier_apply(modifier=mod.name)
 bpy.context.view_layer.objects.active=o
 if o.data.has_custom_normals:bpy.ops.mesh.customdata_custom_splitnormals_clear()
 for f in o.data.polygons:f.use_smooth=True
 o.data.set_sharp_from_angle(angle=math.radians(50))
for m in bpy.data.materials:
 if kind=='lexus_lfa' and m.name=='Material.126':m.name='head_lamp'
 if kind=='lexus_lfa' and m.name=='Material.125':m.name='tail_lamp'
 if kind=='lexus_lfa' and m.name=='Material.127':m.name='paint_body'
 if kind=='bmw_m3_e46' and m.name in ['Glass_-_Red_-_Bump','Glass_ext-red','Glass_-_Red_-_Rough_0.4']:m.name='tail_lamp'
 if kind=='bmw_m3_e46' and m.name=='Headlight_Metal':m.name='head_lamp'
 if kind=='ferrari_f40' and m.name=='Headlight_Glass':m.name='head_lamp'
 if kind=='ferrari_f40' and m.name=='material_7':m.name='tail_lamp'
 if kind=='ferrari_f40' and m.name=='material_9':
  m.name='tyre_rubber'
  m.use_nodes=True;b=m.node_tree.nodes.get('Principled BSDF')
  for slot in ['Base Color','Metallic','Roughness']:
   for link in list(b.inputs[slot].links):m.node_tree.links.remove(link)
  b.inputs['Base Color'].default_value=(.012,.012,.012,1);b.inputs['Metallic'].default_value=0;b.inputs['Roughness'].default_value=.8
 if (kind=='bmw_m3_e46' and m.name=='Car_Paint_-_All_Colors') or (kind=='ferrari_f40' and m.name in ['Body_Paint','Metallic','material_2']):
  m.name='paint_body';m.use_nodes=True;b=m.node_tree.nodes.get('Principled BSDF')
  for slot in ['Normal','Base Color','Metallic','Roughness']:
   for link in list(b.inputs[slot].links):m.node_tree.links.remove(link)
  b.inputs['Base Color'].default_value=(.32,.38,.46,1) if kind=='bmw_m3_e46' else (.65,.012,.018,1);b.inputs['Metallic'].default_value=.45;b.inputs['Roughness'].default_value=.3
 if kind=='hellcat' and m.name in ['EmissionWhite']:m.name='head_lamp'
 if kind=='hellcat' and m.name in ['Material.002','ClearRed']:m.name='tail_lamp'
 if kind=='pagani_zonda' and m.name=='lighting':m.name='head_lamp'
 if kind=='pagani_zonda' and m.name=='Tailight':m.name='tail_lamp'
# A baked, reduced intermediate keeps the main import step below the memory limit.
bpy.ops.export_scene.gltf(filepath=out,export_format='GLB')
print('PREPARED',kind,flush=True)

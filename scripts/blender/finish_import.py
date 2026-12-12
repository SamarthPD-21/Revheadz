"""Apply source-specific lamp materials and repair surface materials after import.

Blender --background --python scripts/blender/finish_import.py -- <source.glb> <out.glb> <vehicle id>
"""
import bpy,sys,pathlib
src,out,id=sys.argv[-3:]
bpy.ops.wm.read_factory_settings(use_empty=True);bpy.ops.import_scene.gltf(filepath=src)
def ancestors(obj):
 while obj.parent:
  obj=obj.parent
  yield obj

renames={
 'synth_v6':{'LIGHT':'head_lamp','REARLIGHT':'tail_lamp','BODY':'paint_body'},
 'ferrari_f40':{},
 'amg_c63':{'m_tail_light':'tail_lamp'},
 'muscle_v8':{
  'Mat_sabre_015__lights_png':'head_lamp',
  'Mat_sabre_016__vehiclelights_png':'head_lamp',
  'Mat_sabre_052__lights_alpha_png':'tail_lamp',
  'Mat_sabre_050__vehiclelights_png':'tail_lamp',
  'Mat_sabre_051__vehiclelights_png':'tail_lamp',
  'Mat_sabre_053__vehiclelights_png':'tail_lamp',
  'Mat_sabre_054__vehiclelights_png':'tail_lamp',
  'Mat_sabre_049__vehiclelights_png':'tail_lamp',
  'Mat_sabre_048__vehiclelights_png':'tail_lamp',
  'Mat_sabre_047__vehiclelights_png':'tail_lamp',
  'Mat_sabre_046__vehiclelights_png':'tail_lamp',
 },
 'v10_supercar':{'Union13Mtl':'tail_lamp','Union17Mtl':'head_lamp'},
 'jdm_i6_turbo':{'paint':'paint_body','material':'tail_lamp'},
 'hot_hatch':{'m_Headlight':'head_lamp','m_TailLight':'tail_lamp','Body':'paint_body'},
}
for m in bpy.data.materials:
 if m.name in renames.get(id,{}):m.name=renames[id][m.name]
if id=='muscle_v8':
 for m in bpy.data.materials:
  if m.name.startswith('Mat_sabre_') and '__nodamage_png' in m.name and '__nodamage_alpha_png' not in m.name:m.name='paint_body'
  if m.name.startswith('Mat_sabre__00b880b0_png'):m.name='tyre_rubber'
if id=='supra_mk4':
 for m in bpy.data.materials:
  if m.name=='Paint':m.name='paint_body'
  if m.name=='Metal.002' and m.use_nodes:
   shader=m.node_tree.nodes.get('Principled BSDF')
   if shader:
    shader.inputs['Metallic'].default_value=.45
    shader.inputs['Roughness'].default_value=.3
  if m.name in ['Bright_Red_Light','Trunk_Stoplight']:m.name='tail_lamp'
 head=bpy.data.materials.get('head_lamp') or bpy.data.materials.new('head_lamp')
 head.diffuse_color=(.95,.94,.9,1)
 for obj in bpy.context.scene.objects:
  if obj.type!='MESH':continue
  faces=[]
  for face in obj.data.polygons:
   if face.material_index>=len(obj.data.materials):continue
   material=obj.data.materials[face.material_index]
   if material and material.name=='Light_Chrome' and (obj.matrix_world@face.center).x>1.8:faces.append(face)
  if faces:
   index=len(obj.data.materials);obj.data.materials.append(head)
   for face in faces:face.material_index=index
if id=='jdm_i6_turbo':
 import bmesh,math
 for obj in bpy.context.scene.objects:
  if obj.type!='MESH' or any(parent.name.lower().startswith('wheel_') for parent in [obj,*ancestors(obj)]):continue
  mesh=bmesh.new();mesh.from_mesh(obj.data)
  bmesh.ops.remove_doubles(mesh,verts=list(mesh.verts),dist=.00002)
  bmesh.ops.recalc_face_normals(mesh,faces=list(mesh.faces));mesh.to_mesh(obj.data);mesh.free()
  bpy.context.view_layer.objects.active=obj
  if obj.data.has_custom_normals:bpy.ops.mesh.customdata_custom_splitnormals_clear()
  for face in obj.data.polygons:face.use_smooth=True
  obj.data.set_sharp_from_angle(angle=math.radians(45))
  modifier=obj.modifiers.new('panel normals','WEIGHTED_NORMAL');modifier.keep_sharp=True;modifier.weight=50
  bpy.ops.object.modifier_apply(modifier=modifier.name)
 for m in bpy.data.materials:
  if not m.use_nodes:continue
  shader=m.node_tree.nodes.get('Principled BSDF')
  if m.name=='paint_body':
   shader.inputs['Roughness'].default_value=.38;shader.inputs['Metallic'].default_value=.25
  if m.name=='rims':
   shader.inputs['Metallic'].default_value=.45;shader.inputs['Roughness'].default_value=.35
  if m.name=='plate':
   for link in list(shader.inputs['Base Color'].links):m.node_tree.links.remove(link)
   shader.inputs['Base Color'].default_value=(.75,.75,.75,1)
  if m.name=='windows':
   shader.inputs['Base Color'].default_value=(.015,.02,.025,1);shader.inputs['Alpha'].default_value=1
if id=='gt_racer':
 # Lower rocker inserts use the source's bright cabin aluminium material.
 for obj in bpy.context.scene.objects:
  if obj.type!='MESH' or obj.name.startswith('wheel'):continue
  paint=next((i for i,m in enumerate(obj.data.materials) if m and m.name=='paint_body'),None)
  if paint is None:continue
  for face in obj.data.polygons:
   centre=obj.matrix_world@face.center
   if obj.data.materials[face.material_index].name=='Metal_alu' and abs(centre.y)>.75 and centre.z<.25:
    face.material_index=paint
if id=='corvette_z06':
 import bmesh
 # The source's decal layer intersects the reduced roof and hood surfaces.
 for obj in bpy.context.scene.objects:
  if obj.type!='MESH':continue
  slots={i for i,m in enumerate(obj.data.materials) if m and m.name=='C7.R'}
  if not slots:continue
  mesh=bmesh.new();mesh.from_mesh(obj.data)
  bmesh.ops.delete(mesh,geom=[face for face in mesh.faces if face.material_index in slots],context='FACES')
  mesh.to_mesh(obj.data);mesh.free()
 for m in bpy.data.materials:
  if m.name not in ['Metallic_Black','Black','Carbon'] or not m.use_nodes:continue
  shader=m.node_tree.nodes.get('Principled BSDF')
  shader.inputs['Roughness'].default_value=.65
  shader.inputs['Metallic'].default_value=.05
  shader.inputs['Specular IOR Level'].default_value=.15
  if m.name=='Carbon':
   for slot in ['Base Color','Normal','Metallic','Roughness']:
    for link in list(shader.inputs[slot].links):m.node_tree.links.remove(link)
   shader.inputs['Base Color'].default_value=(.018,.018,.018,1)
if id=='ferrari_f40':
 for m in bpy.data.materials:
  if m.name not in ['material_21','material_22']:continue
  m.use_nodes=True;b=m.node_tree.nodes.get('Principled BSDF')
  for slot in ['Base Color','Normal','Metallic','Roughness']:
   for link in list(b.inputs[slot].links):m.node_tree.links.remove(link)
  b.inputs['Base Color'].default_value=(.12,.12,.12,1);b.inputs['Metallic'].default_value=.6;b.inputs['Roughness'].default_value=.45
if id=='lexus_lfa':
 sys.path.insert(0, str(pathlib.Path(__file__).parent))
 from prepare_lfa import register_surfaces
 register_surfaces()
if id=='twin_turbo_i6':
 import json
 pipes={key:[] for key in [(1,False),(1,True),(-1,False),(-1,True)]}
 for obj in bpy.context.scene.objects:
  if obj.type!='MESH':continue
  slots={i for i,m in enumerate(obj.data.materials) if m and m.name=='chrome_010.005'}
  vertices={v for face in obj.data.polygons if face.material_index in slots for v in face.vertices}
  for v in vertices:
   point=obj.matrix_world@obj.data.vertices[v].co
   pipes[(1 if point.y>0 else -1,abs(point.y)>.337)].append(point)
 outlets=[]
 for points in pipes.values():
  if not points:raise ValueError('missing exhaust mouth')
  lo=[min(p[i] for p in points) for i in range(3)];hi=[max(p[i] for p in points) for i in range(3)]
  outlets.append(dict(position=[round(lo[0]-.001,5),round((lo[2]+hi[2])/2,5),round(-(lo[1]+hi[1])/2,5)],radius=round((hi[2]-lo[2])*.42,5)))
 registry=pathlib.Path(__file__).resolve().parents[2]/'lib/cruise/exhaust-outlets.json'
 data=json.loads(registry.read_text());data[id]=outlets;registry.write_text(json.dumps(data,indent=2)+'\n')
if id in ['synth_v6','v10_supercar']:
 import json
 material='chrome' if id=='synth_v6' else 'Meshpart2Mtl'
 mouths=[]
 for obj in bpy.context.scene.objects:
  if obj.type!='MESH':continue
  slots={i for i,m in enumerate(obj.data.materials) if m and m.name==material}
  adjacency={}
  for face in obj.data.polygons:
   if face.material_index not in slots:continue
   for vertex in face.vertices:adjacency.setdefault(vertex,set()).update(face.vertices)
  while adjacency:
   todo=[next(iter(adjacency))];seen=set()
   while todo:
    vertex=todo.pop()
    if vertex in seen:continue
    seen.add(vertex);todo.extend(adjacency.pop(vertex,()))
   points=[obj.matrix_world@obj.data.vertices[v].co for v in seen]
   lo=[min(p[i] for p in points) for i in range(3)];hi=[max(p[i] for p in points) for i in range(3)]
   if lo[0]<-1.9 and hi[2]<.55 and .04<hi[1]-lo[1]<.2 and .04<hi[2]-lo[2]<.2:
    mouths.append((lo,hi))
 outlets=[]
 for side in [-1,1]:
  candidates=[(lo,hi) for lo,hi in mouths if (lo[1]+hi[1])*side>0]
  if not candidates:raise ValueError('missing exhaust mouth')
  lo,hi=min(candidates,key=lambda bounds:bounds[0][0])
  outlets.append(dict(position=[round(lo[0]-.001,5),round((lo[2]+hi[2])/2,5),round(-(lo[1]+hi[1])/2,5)],radius=round((hi[2]-lo[2])*.42,5)))
 registry=pathlib.Path(__file__).resolve().parents[2]/'lib/cruise/exhaust-outlets.json'
 data=json.loads(registry.read_text());data[id]=outlets;registry.write_text(json.dumps(data,indent=2)+'\n')
if id in ['ninja_h2','panigale_v4','superbike_i4','vtwin_cruiser']:
 import math
 objects=[obj for obj in bpy.context.scene.objects if obj.type=='MESH']
 lo=[min((obj.matrix_world@v.co)[i] for obj in objects for v in obj.data.vertices) for i in range(3)]
 hi=[max((obj.matrix_world@v.co)[i] for obj in objects for v in obj.data.vertices) for i in range(3)]
 names={m.name.lower() for m in bpy.data.materials}
 for kind,at_front in [('head_lamp',True),('tail_lamp',False)]:
  if not any(name.startswith(kind) for name in names):
   material=bpy.data.materials.new(kind)
   material.use_nodes=True
   shader=material.node_tree.nodes.get('Principled BSDF')
   shader.inputs['Base Color'].default_value=(.9,.9,.8,1) if at_front else (.9,.02,.015,1)
   shader.inputs['Emission Color'].default_value=(1,.95,.7,1) if at_front else (1,.03,.02,1)
   shader.inputs['Emission Strength'].default_value=3
   index=len(bpy.data.materials)-1
   assigned=False
   for obj in objects:
    if obj.data.vertices:
     slot=len(obj.data.materials)
     obj.data.materials.append(material)
     for face in obj.data.polygons:
      centre=obj.matrix_world@face.center
      side=centre.x>hi[0]-.18*(hi[0]-lo[0]) if at_front else centre.x<lo[0]+.18*(hi[0]-lo[0])
      if side and .35*(hi[2]-lo[2])<centre.z-lo[2]<.82*(hi[2]-lo[2]):
       face.material_index=slot
       assigned=True
   if not assigned:
    obj=objects[0]
    obj.data.materials.append(material)
    obj.data.polygons[0].material_index=len(obj.data.materials)-1
bpy.ops.export_scene.gltf(filepath=out,export_format='GLB',export_draco_mesh_compression_enable=True,export_draco_mesh_compression_level=10,export_image_format='WEBP')

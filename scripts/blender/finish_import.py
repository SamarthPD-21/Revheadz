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
 'v10_supercar':{'Union13Mtl':'tail_lamp','Union17Mtl':'head_lamp'},
 'jdm_i6_turbo':{'paint':'paint_body','material':'tail_lamp'},
 'hot_hatch':{'m_Headlight':'head_lamp','m_TailLight':'tail_lamp','Body':'paint_body'},
}
for m in bpy.data.materials:
 if m.name in renames.get(id,{}):m.name=renames[id][m.name]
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
bpy.ops.export_scene.gltf(filepath=out,export_format='GLB',export_draco_mesh_compression_enable=True,export_draco_mesh_compression_level=10,export_image_format='WEBP')

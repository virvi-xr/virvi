# Virvi Manager beacon.glb + thumbnail.png, from the Virvi symbol (apps/web/public/virvi-symbol.svg).
# Run: Blender -b --factory-startup -P creator-hub-item/art/make_beacon.py -- creator-hub-item/virvi_manager
import bpy, sys, math, os
from mathutils import Vector

out = sys.argv[sys.argv.index('--') + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

def mat(name, hexrgb, emit=0.0, rough=0.45):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    h = hexrgb.lstrip('#')
    lin = lambda c: (c / 255) ** 2.2
    rgb = tuple(lin(int(h[i:i + 2], 16)) for i in (0, 2, 4)) + (1.0,)
    b.inputs['Base Color'].default_value = rgb
    b.inputs['Roughness'].default_value = rough
    if emit:
        b.inputs['Emission Color'].default_value = rgb
        b.inputs['Emission Strength'].default_value = emit
    return m

NAVY, WHITE, CYAN = mat('VirviNavy', '#071323'), mat('VirviWhite', '#F4F7FA'), mat('VirviCyan', '#08DDEB', emit=0.6)

# Upright rounded tile, 0.8 m, on a low round base: the symbol faces -Y (Decentraland's front)
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.62))
tile = bpy.context.object
tile.name = 'Tile'
tile.scale = (0.8, 0.12, 0.8)
bpy.ops.object.transform_apply(scale=True)
bev = tile.modifiers.new('bevel', 'BEVEL'); bev.width = 0.1; bev.segments = 3
tile.data.materials.append(NAVY)

bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.32, depth=0.08, location=(0, 0, 0.04))
base = bpy.context.object; base.name = 'Base'; base.data.materials.append(NAVY)
bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.05, depth=0.2, location=(0, 0, 0.14))
stem = bpy.context.object; stem.name = 'Stem'; stem.data.materials.append(NAVY)

# The V (symbol frame 1254 units → tile face 0.8 m): two rounded strokes from (327,554.5)→(627,980)→(927,554.5)
k = 0.56 / 1254
def P(x, y):  # symbol coords → tile face (x right, z up), centred
    return Vector(((x - 627) * k, -0.07, 0.62 + (627 - y) * k))
stroke = 215 * k
def bar(a, b, name):
    d = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=stroke / 2, depth=d.length, location=(a + b) / 2)
    o = bpy.context.object; o.name = name
    o.rotation_mode = 'QUATERNION'
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d.normalized())
    o.scale = (1, 0.35, 1)  # flatten towards the tile
    o.data.materials.append(WHITE)
    return o
left = bar(P(327, 554.5), P(627, 980), 'VLeft')
right = bar(P(927, 554.5), P(627, 980), 'VRight')
for xy, n in (((327, 554.5), 'CapL'), ((627, 980), 'CapB'), ((927, 554.5), 'CapR')):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, radius=stroke / 2, location=P(*xy))
    c = bpy.context.object; c.name = n; c.scale = (1, 0.35, 1); c.data.materials.append(WHITE)
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=132 * k, location=P(627, 373) + Vector((0, -0.01, 0)))
dot = bpy.context.object; dot.name = 'Dot'; dot.scale = (1, 0.5, 1); dot.data.materials.append(CYAN)

# Join into one mesh, apply modifiers, smooth
for o in scene.objects: o.select_set(True)
bpy.context.view_layer.objects.active = tile
bpy.ops.object.convert(target='MESH')
bpy.ops.object.join()
beacon = bpy.context.object; beacon.name = 'VirviManagerBeacon'
bpy.ops.object.shade_auto_smooth() if hasattr(bpy.ops.object, 'shade_auto_smooth') else bpy.ops.object.shade_smooth()
print('tris', sum(len(p.vertices) - 2 for p in beacon.data.polygons))

# glTF uses Y-up; Blender's exporter converts. Decentraland's front is +Z in glTF = -Y in Blender: rotate so the face looks -Y→ glTF +Z? Keep Blender -Y facing (exports as +Z).
bpy.ops.export_scene.gltf(filepath=os.path.join(out, 'beacon.glb'), export_format='GLB', use_selection=True, export_apply=True, export_normals=True, export_texcoords=False)

# Thumbnail: 300x300, transparent, three-quarter view like the catalog's
cam_data = bpy.data.cameras.new('Cam'); cam_data.type = 'ORTHO'; cam_data.ortho_scale = 1.55
cam = bpy.data.objects.new('Cam', cam_data); scene.collection.objects.link(cam)
cam.location = (1.6, -2.6, 1.9)
cam.rotation_euler = (Vector((0, 0, 0.5)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
scene.camera = cam
sun = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN')); sun.data.energy = 3.5
sun.rotation_euler = (math.radians(50), 0, math.radians(30)); scene.collection.objects.link(sun)
fill = bpy.data.objects.new('Fill', bpy.data.lights.new('Fill', 'SUN')); fill.data.energy = 1.2
fill.rotation_euler = (math.radians(70), 0, math.radians(-120)); scene.collection.objects.link(fill)
world = bpy.data.worlds.new('W'); scene.world = world; world.use_nodes = True
world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.55, 0.6, 0.65, 1); world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.6
scene.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in [i.identifier for i in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else 'BLENDER_EEVEE'
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = 300
scene.render.image_settings.file_format = 'PNG'; scene.render.image_settings.color_mode = 'RGBA'
scene.view_settings.view_transform = 'Standard'
scene.render.filepath = os.path.join(out, 'thumbnail.png')
bpy.ops.render.render(write_still=True)
print('done')

#!/usr/bin/env python3
"""Headless-рендер GLB-модели для маркера:
ортографический вид сверху, светлый фон, мягкий солнечный свет.

Запуск:
  blender -b -P scripts/render-marker.py -- --model X.glb --out Y.png [опции]
"""
import argparse
import math
import sys

import bpy
import mathutils


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Render GLB top-down orthographic marker image')
    parser.add_argument('--model', required=True, help='path to .glb file')
    parser.add_argument('--out', required=True, help='output PNG path')
    parser.add_argument('--size', type=int, default=2048, help='render size (square), px')
    parser.add_argument('--engine', choices=['eevee', 'cycles'], default='eevee')
    parser.add_argument('--samples', type=int, default=64, help='samples for Cycles')
    parser.add_argument('--margin', type=float, default=0.15,
                        help='запас по краям кадра, доля от габарита модели')
    return parser.parse_args(argv)


def clear_scene():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)

    scene = bpy.context.scene
    if scene.world is None:
        scene.world = bpy.data.worlds.new('MarkerWorld')
    world = scene.world
    world.use_nodes = True
    tree = world.node_tree
    tree.nodes.clear()
    bg = tree.nodes.new('ShaderNodeBackground')
    out = tree.nodes.new('ShaderNodeOutputWorld')
    tree.links.new(bg.outputs['Background'], out.inputs['Surface'])
    bg.inputs['Color'].default_value = (0.93, 0.93, 0.93, 1.0)
    bg.inputs['Strength'].default_value = 0.9


def import_model(path):
    bpy.ops.import_scene.gltf(filepath=str(path))
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    if not meshes:
        raise RuntimeError(f'no meshes imported from {path}')
    return meshes


def compute_bounds(objs):
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    mins = [math.inf] * 3
    maxs = [-math.inf] * 3
    for obj in objs:
        ev = obj.evaluated_get(deps)
        matrix = ev.matrix_world
        for corner in ev.bound_box:
            world = matrix @ mathutils.Vector(corner)
            for i in range(3):
                mins[i] = min(mins[i], world[i])
                maxs[i] = max(maxs[i], world[i])
    return mins, maxs


def add_light():
    data = bpy.data.lights.new('MarkerSun', type='SUN')
    data.energy = 3.0
    try:
        data.angle = 0.35
    except AttributeError:
        pass
    obj = bpy.data.objects.new('MarkerSun', data)
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = (math.radians(55), 0, math.radians(35))


def add_camera(mins, maxs, margin):
    center = tuple((mins[i] + maxs[i]) / 2 for i in range(3))
    span = max(maxs[0] - mins[0], maxs[1] - mins[1], 1e-6)

    data = bpy.data.cameras.new('MarkerCam')
    data.type = 'ORTHO'
    data.ortho_scale = span * (1 + 2 * margin)
    data.clip_start = 0.1
    data.clip_end = 10000

    obj = bpy.data.objects.new('MarkerCam', data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = (center[0], center[1], center[2] + 2000)
    obj.rotation_euler = (0, 0, 0)
    bpy.context.scene.camera = obj


def set_engine(scene, engine):
    if engine == 'cycles':
        scene.render.engine = 'CYCLES'
        return
    for name in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
        try:
            scene.render.engine = name
            return
        except TypeError:
            continue
    raise RuntimeError('EEVEE render engine is not available')


def configure_scene(engine, samples, size, out_path):
    scene = bpy.context.scene
    set_engine(scene, engine)
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.film_transparent = False
    scene.render.filepath = str(out_path)
    if engine == 'cycles':
        scene.cycles.samples = samples
        try:
            scene.cycles.use_denoising = True
        except AttributeError:
            pass


def main():
    args = parse_args(sys.argv[sys.argv.index('--') + 1:])
    clear_scene()
    meshes = import_model(args.model)
    mins, maxs = compute_bounds(meshes)
    add_light()
    add_camera(mins, maxs, args.margin)
    configure_scene(args.engine, args.samples, args.size, args.out)
    bpy.ops.render.render(write_still=True)
    print(f'Rendered: {args.out}')


if __name__ == '__main__':
    main()

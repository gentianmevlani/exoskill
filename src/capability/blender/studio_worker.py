"""Isolated headless Blender 3D studio worker executed inside offline Docker.

Usage:
  blender --background --factory-startup --python-exit-code 1 \
    --python studio_worker.py -- /job/request.json /job/response.json
"""
import json
import math
import os
import sys
import traceback

import bpy
import bmesh
from mathutils import Euler, Vector


def _ensure_object_mode():
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')


def _world_bbox(obj):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    mesh = eval_obj.to_mesh()
    try:
        if not mesh.vertices:
            return [0.0, 0.0, 0.0], list(obj.location)
        xs, ys, zs = [], [], []
        mw = eval_obj.matrix_world
        for v in mesh.vertices:
            co = mw @ v.co
            xs.append(co.x)
            ys.append(co.y)
            zs.append(co.z)
        dims = [round(max(xs) - min(xs), 6), round(max(ys) - min(ys), 6), round(max(zs) - min(zs), 6)]
        center = [round((max(xs) + min(xs)) / 2.0, 6), round((max(ys) + min(ys)) / 2.0, 6), round((max(zs) + min(zs)) / 2.0, 6)]
        return dims, center
    finally:
        eval_obj.to_mesh_clear()


def _normalize_mesh_to_dimensions(mesh, target_dims):
    """Recenter local vertices around origin and scale to exact [dx, dy, dz]."""
    if not mesh.vertices:
        return
    xs = [v.co.x for v in mesh.vertices]
    ys = [v.co.y for v in mesh.vertices]
    zs = [v.co.z for v in mesh.vertices]
    cx, cy, cz = (max(xs) + min(xs)) / 2.0, (max(ys) + min(ys)) / 2.0, (max(zs) + min(zs)) / 2.0
    cur_x = max(xs) - min(xs)
    cur_y = max(ys) - min(ys)
    cur_z = max(zs) - min(zs)
    sx = (target_dims[0] / cur_x) if cur_x > 1e-9 else 1.0
    sy = (target_dims[1] / cur_y) if cur_y > 1e-9 else 1.0
    sz = (target_dims[2] / cur_z) if cur_z > 1e-9 else 1.0
    for v in mesh.vertices:
        v.co.x = (v.co.x - cx) * sx
        v.co.y = (v.co.y - cy) * sy
        v.co.z = (v.co.z - cz) * sz
    mesh.update()


def _build_primitive_mesh(name, shape, dims, opts):
    bm = bmesh.new()
    try:
        if shape == 'box':
            bmesh.ops.create_cube(bm, size=1.0)
            bevel = float(opts.get('bevel', 0.0))
            if bevel > 0.0:
                # profile=0.5 rounds the edge outward; bmesh's default (0) notches it inward.
                bmesh.ops.bevel(bm, geom=bm.edges[:], offset=min(bevel, 0.12), segments=2, profile=0.5, affect='EDGES', clamp_overlap=True)
        elif shape == 'cylinder':
            segs = int(opts.get('segments', 48))
            bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=max(12, min(segs, 96)), radius1=0.5, radius2=0.5, depth=1.0)
        elif shape == 'cone':
            segs = int(opts.get('segments', 48))
            top_ratio = float(opts.get('top_ratio', 0.25))
            bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=max(12, min(segs, 96)), radius1=0.5, radius2=max(0.0, min(top_ratio, 0.5)), depth=1.0)
        elif shape == 'sphere':
            bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=0.5)
        elif shape in ('hollow_cylinder', 'collar', 'tube'):
            segs = max(16, min(int(opts.get('segments', 48)), 96))
            wall = max(0.05, min(float(opts.get('wall_ratio', 0.25)), 0.45))
            r_out = 0.5
            r_in = 0.5 * (1.0 - wall)
            bot_out, bot_in, top_out, top_in = [], [], [], []
            for i in range(segs):
                a = 2.0 * math.pi * i / segs
                ca, sa = math.cos(a), math.sin(a)
                bot_out.append(bm.verts.new((r_out * ca, r_out * sa, -0.5)))
                bot_in.append(bm.verts.new((r_in * ca, r_in * sa, -0.5)))
                top_out.append(bm.verts.new((r_out * ca, r_out * sa, 0.5)))
                top_in.append(bm.verts.new((r_in * ca, r_in * sa, 0.5)))
            for i in range(segs):
                j = (i + 1) % segs
                bm.faces.new((bot_out[i], bot_out[j], top_out[j], top_out[i]))
                bm.faces.new((top_in[i], top_in[j], bot_in[j], bot_in[i]))
                bm.faces.new((top_out[i], top_out[j], top_in[j], top_in[i]))
                bm.faces.new((bot_in[i], bot_in[j], bot_out[j], bot_out[i]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        elif shape == 'gear':
            teeth = max(8, min(int(opts.get('teeth', 16)), 48))
            bore_ratio = max(0.1, min(float(opts.get('bore_ratio', 0.28)), 0.6))
            r_tip = 0.5
            r_root = 0.41
            r_bore = 0.5 * bore_ratio
            n_pts = teeth * 4
            bot_out, bot_in, top_out, top_in = [], [], [], []
            for i in range(n_pts):
                a = 2.0 * math.pi * i / n_pts
                phase = i % 4
                r = r_tip if phase in (1, 2) else r_root
                ca, sa = math.cos(a), math.sin(a)
                bot_out.append(bm.verts.new((r * ca, r * sa, -0.5)))
                bot_in.append(bm.verts.new((r_bore * ca, r_bore * sa, -0.5)))
                top_out.append(bm.verts.new((r * ca, r * sa, 0.5)))
                top_in.append(bm.verts.new((r_bore * ca, r_bore * sa, 0.5)))
            for i in range(n_pts):
                j = (i + 1) % n_pts
                bm.faces.new((bot_out[i], bot_out[j], top_out[j], top_out[i]))
                bm.faces.new((top_in[i], top_in[j], bot_in[j], bot_in[i]))
                bm.faces.new((top_out[i], top_out[j], top_in[j], top_in[i]))
                bm.faces.new((bot_in[i], bot_in[j], bot_out[j], bot_out[i]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        elif shape == 'torus':
            major_segs = 40
            minor_segs = 20
            major_r = 0.38
            minor_r = 0.12
            rings = []
            for i in range(major_segs):
                theta = 2.0 * math.pi * i / major_segs
                ct, st = math.cos(theta), math.sin(theta)
                ring = []
                for j in range(minor_segs):
                    phi = 2.0 * math.pi * j / minor_segs
                    r = major_r + minor_r * math.cos(phi)
                    z = minor_r * math.sin(phi)
                    ring.append(bm.verts.new((r * ct, r * st, z)))
                rings.append(ring)
            for i in range(major_segs):
                ni = (i + 1) % major_segs
                for j in range(minor_segs):
                    nj = (j + 1) % minor_segs
                    bm.faces.new((rings[i][j], rings[ni][j], rings[ni][nj], rings[i][nj]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        else:
            raise ValueError(f'Unsupported shape: {shape}')

        mesh = bpy.data.meshes.new(name + '_Mesh')
        bm.to_mesh(mesh)
        _normalize_mesh_to_dimensions(mesh, dims)
        smooth = shape in ('cylinder', 'cone', 'sphere', 'torus', 'hollow_cylinder', 'collar', 'tube')
        for poly in mesh.polygons:
            poly.use_smooth = smooth
        if smooth:
            # Keep curved walls smooth but caps and rims crisp: edges sharper
            # than 40 deg (cap/wall, rim/bore) are split instead of averaged.
            mesh.use_auto_smooth = True
            mesh.auto_smooth_angle = math.radians(40.0)
        return mesh
    finally:
        bm.free()


def _configure_render(scene, width=640, height=360, samples=16, fps=24, frame_start=1, frame_end=24):
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = int(samples)
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.render.resolution_x = int(width)
    scene.render.resolution_y = int(height)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.fps = int(fps)
    scene.frame_start = int(frame_start)
    scene.frame_end = int(frame_end)


def _add_area_light(name, location, energy, size, target, color=(1.0, 1.0, 1.0)):
    light_data = bpy.data.lights.new(name=name + '_Data', type='AREA')
    light_data.energy = energy
    light_data.size = size
    light_data.color = color
    light_obj = bpy.data.objects.new(name=name, object_data=light_data)
    light_obj.location = Vector(location)
    bpy.context.collection.objects.link(light_obj)
    direction = Vector(target) - light_obj.location
    light_obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    return light_obj


def op_create_scene(req, project_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0

    width = int(req.get('width', 640))
    height = int(req.get('height', 360))
    samples = int(req.get('samples', 16))
    fps = int(req.get('fps', 24))
    frame_start = int(req.get('frame_start', 1))
    frame_end = int(req.get('frame_end', 24))
    _configure_render(scene, width=width, height=height, samples=samples, fps=fps, frame_start=frame_start, frame_end=frame_end)

    world = bpy.data.worlds.new('StudioWorld')
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    bg_color = req.get('background_color', [0.14, 0.16, 0.20])
    if bg:
        bg.inputs[0].default_value = (bg_color[0], bg_color[1], bg_color[2], 1.0)
        bg.inputs[1].default_value = 0.85
    scene.world = world

    target = req.get('focus_target', [0.0, 0.0, 0.06])
    _add_area_light('Key_Light', (0.7, -0.7, 0.9), energy=65.0, size=0.6, target=target, color=(1.0, 0.98, 0.95))
    _add_area_light('Fill_Light', (-0.8, -0.5, 0.5), energy=30.0, size=0.8, target=target, color=(0.88, 0.93, 1.0))
    _add_area_light('Rim_Light', (0.0, 0.9, 0.7), energy=45.0, size=0.6, target=target, color=(1.0, 0.96, 0.90))

    cam_data = bpy.data.cameras.new('Main_Camera_Data')
    cam_data.lens = float(req.get('camera_lens_mm', 50.0))
    cam_obj = bpy.data.objects.new('Main_Camera', cam_data)
    cam_obj.location = Vector((0.55, -0.55, 0.38))
    bpy.context.collection.objects.link(cam_obj)
    direction = Vector(target) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    scene.camera = cam_obj

    bpy.ops.wm.save_as_mainfile(filepath=project_path)
    return {
        'operation': 'create_scene',
        'blender_version': bpy.app.version_string,
        'engine': scene.render.engine,
        'resolution': [width, height],
        'fps': fps,
        'frame_range': [frame_start, frame_end],
    }


def op_create_materials(req, project_path):
    bpy.ops.wm.open_mainfile(filepath=project_path)
    created = []
    for spec in req['materials']:
        name = spec['name']
        mat = bpy.data.materials.get(name) or bpy.data.materials.new(name=name)
        mat.use_fake_user = True
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        if not bsdf:
            bsdf = mat.node_tree.nodes.new('ShaderNodeBsdfPrincipled')
        c = spec['base_color']
        bsdf.inputs['Base Color'].default_value = (float(c[0]), float(c[1]), float(c[2]), 1.0)
        bsdf.inputs['Metallic'].default_value = float(spec.get('metallic', 0.0))
        bsdf.inputs['Roughness'].default_value = float(spec.get('roughness', 0.4))
        if 'clearcoat' in spec and 'Clearcoat' in bsdf.inputs:
            bsdf.inputs['Clearcoat'].default_value = float(spec['clearcoat'])
        if 'emission_color' in spec and 'Emission' in bsdf.inputs:
            ec = spec['emission_color']
            bsdf.inputs['Emission'].default_value = (float(ec[0]), float(ec[1]), float(ec[2]), 1.0)
            bsdf.inputs['Emission Strength'].default_value = float(spec.get('emission_strength', 1.0))
        created.append({'name': mat.name, 'base_color': [float(c[0]), float(c[1]), float(c[2])],
                        'metallic': float(spec.get('metallic', 0.0)), 'roughness': float(spec.get('roughness', 0.4))})
    bpy.ops.wm.save_as_mainfile(filepath=project_path)
    return {'operation': 'create_materials', 'materials': created}


def op_add_components(req, project_path):
    bpy.ops.wm.open_mainfile(filepath=project_path)
    _ensure_object_mode()
    added = []
    for spec in req['components']:
        name = spec['name']
        if name in bpy.data.objects:
            old = bpy.data.objects[name]
            bpy.data.objects.remove(old, do_unlink=True)
        shape = spec['shape']
        dims = [float(x) for x in spec['dimensions']]
        loc = [float(x) for x in spec['location']]
        rot_deg = [float(x) for x in spec.get('rotation_deg', [0.0, 0.0, 0.0])]
        mesh = _build_primitive_mesh(name, shape, dims, spec)
        obj = bpy.data.objects.new(name, mesh)
        obj.location = Vector(loc)
        obj.rotation_euler = Euler([math.radians(a) for a in rot_deg], 'XYZ')
        bpy.context.collection.objects.link(obj)
        mat_name = spec.get('material')
        if mat_name:
            mat = bpy.data.materials.get(mat_name)
            if not mat:
                raise ValueError(f'Unknown material: {mat_name}')
            obj.data.materials.append(mat)
        parent_name = spec.get('parent')
        if parent_name:
            parent_obj = bpy.data.objects.get(parent_name)
            if not parent_obj:
                raise ValueError(f'Unknown parent object: {parent_name}')
            obj.parent = parent_obj
        bpy.context.view_layer.update()
        actual_dims, actual_center = _world_bbox(obj)
        added.append({
            'name': obj.name,
            'shape': shape,
            'dimensions': actual_dims,
            'center': actual_center,
            'material': mat_name or None,
        })
    bpy.ops.wm.save_as_mainfile(filepath=project_path)
    return {'operation': 'add_components', 'added': added, 'total_meshes': sum(1 for o in bpy.data.objects if o.type == 'MESH')}


def _framing_report(scene, cam, max_frames=49):
    """Where every renderable mesh lands in the camera frame, on every frame of
    the scene range (sampled evenly when the range is longer than max_frames).
    Same projection as bpy_extras world_to_camera_view; (0,0) is the bottom-left
    corner of the frame and (1,1) the top-right. `fit_lens_mm` is the longest
    focal length that keeps every mesh inside the frame on all checked frames,
    with the camera path unchanged (projected offsets scale linearly with lens)."""
    if cam is None or cam.type != 'CAMERA' or cam.data.type not in ('PERSP', 'ORTHO'):
        return None
    start, end = scene.frame_start, scene.frame_end
    span = max(0, end - start)
    if span + 1 <= max_frames:
        frames = list(range(start, end + 1))
    else:
        frames = sorted(set(int(round(start + i * span / (max_frames - 1))) for i in range(max_frames)))
    persp = cam.data.type == 'PERSP'
    fit_lens_valid = persp and cam.data.shift_x == 0 and cam.data.shift_y == 0
    fit_scale = math.inf
    cut = {}
    original_frame = scene.frame_current
    try:
        for f in frames:
            scene.frame_set(f)
            depsgraph = bpy.context.evaluated_depsgraph_get()
            cam_eval = cam.evaluated_get(depsgraph)
            inv = cam_eval.matrix_world.normalized().inverted()
            corners = cam_eval.data.view_frame(scene=scene)
            min_x, max_x = corners[2].x, corners[1].x
            min_y, max_y = corners[1].y, corners[0].y
            depth = -corners[0].z
            for obj in scene.objects:
                if obj.type != 'MESH' or obj.hide_render:
                    continue
                obj_eval = obj.evaluated_get(depsgraph)
                m = inv @ obj_eval.matrix_world
                mesh = obj_eval.to_mesh()
                xs, ys, behind = [], [], False
                try:
                    for v in mesh.vertices:
                        p = m @ v.co
                        if persp:
                            z = -p.z
                            if z <= 1e-9:
                                behind = True
                                break
                            xs.append(p.x * depth / z)
                            ys.append(p.y * depth / z)
                        else:
                            xs.append(p.x)
                            ys.append(p.y)
                finally:
                    obj_eval.to_mesh_clear()
                if behind:
                    rec = cut.setdefault(obj.name, {'object': obj.name, 'edges': set(), 'frames': [], 'worst_inside_pct': 100})
                    rec['edges'].add('behind_camera')
                    rec['frames'].append(f)
                    rec['worst_inside_pct'] = 0
                    fit_lens_valid = False
                    continue
                if not xs:
                    continue
                x0, x1 = (min(xs) - min_x) / (max_x - min_x), (max(xs) - min_x) / (max_x - min_x)
                y0, y1 = (min(ys) - min_y) / (max_y - min_y), (max(ys) - min_y) / (max_y - min_y)
                reach_x = max(abs(x0 - 0.5), abs(x1 - 0.5))
                reach_y = max(abs(y0 - 0.5), abs(y1 - 0.5))
                if reach_x > 0:
                    fit_scale = min(fit_scale, 0.5 / reach_x)
                if reach_y > 0:
                    fit_scale = min(fit_scale, 0.5 / reach_y)
                edges = [e for e, bad in (('left', x0 < 0), ('right', x1 > 1), ('bottom', y0 < 0), ('top', y1 > 1)) if bad]
                if not edges:
                    continue
                fx = max(0.0, min(x1, 1.0) - max(x0, 0.0)) / max(1e-9, x1 - x0)
                fy = max(0.0, min(y1, 1.0) - max(y0, 0.0)) / max(1e-9, y1 - y0)
                rec = cut.setdefault(obj.name, {'object': obj.name, 'edges': set(), 'frames': [], 'worst_inside_pct': 100})
                rec['edges'].update(edges)
                rec['frames'].append(f)
                rec['worst_inside_pct'] = min(rec['worst_inside_pct'], int(fx * fy * 100))
    finally:
        scene.frame_set(original_frame)

    lens = float(cam.data.lens)
    fit_lens = math.floor(lens * fit_scale * 10) / 10 if fit_lens_valid and math.isfinite(fit_scale) else None
    cut_list = [{
        'object': r['object'],
        'edges': sorted(r['edges']),
        'frames': [r['frames'][0], r['frames'][-1]],
        'frame_count': len(r['frames']),
        'worst_inside_pct': r['worst_inside_pct'],
    } for r in sorted(cut.values(), key=lambda r: r['object'])]
    if not cut_list:
        advice = 'Every mesh stays fully inside the frame on all checked frames.'
    elif fit_lens is not None and fit_lens >= 14:
        advice = f'{len(cut_list)} mesh(es) leave the frame. Use lens_mm <= {fit_lens} (a few mm less leaves breathing room) or move the camera farther away.'
    else:
        advice = f'{len(cut_list)} mesh(es) leave the frame. Move the camera farther away (larger orbit radius or height).'
    return {
        'frames_checked': len(frames),
        'frame_range': [start, end],
        'lens_mm': round(lens, 3),
        'all_inside': not cut_list,
        'fit_lens_mm': fit_lens,
        'cut': cut_list,
        'advice': advice,
    }


def op_animate_camera(req, project_path):
    bpy.ops.wm.open_mainfile(filepath=project_path)
    scene = bpy.context.scene
    cam = scene.camera or bpy.data.objects.get('Main_Camera')
    if not cam:
        cam_data = bpy.data.cameras.new('Main_Camera_Data')
        cam = bpy.data.objects.new('Main_Camera', cam_data)
        bpy.context.collection.objects.link(cam)
        scene.camera = cam

    if 'lens_mm' in req:
        cam.data.lens = float(req['lens_mm'])

    target_loc = Vector([float(x) for x in req.get('target', [0.0, 0.0, 0.06])])
    target_empty = bpy.data.objects.get('Camera_Target')
    if not target_empty:
        target_empty = bpy.data.objects.new('Camera_Target', None)
        bpy.context.collection.objects.link(target_empty)
    target_empty.location = target_loc

    # Clear existing animation & constraints on camera
    cam.animation_data_clear()
    for c in list(cam.constraints):
        cam.constraints.remove(c)
    track = cam.constraints.new(type='TRACK_TO')
    track.target = target_empty
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'

    frame_start = int(req.get('frame_start', scene.frame_start))
    frame_end = int(req.get('frame_end', scene.frame_end))
    scene.frame_start = frame_start
    scene.frame_end = frame_end

    mode = req.get('mode', 'orbit')
    keyframes = []
    if mode == 'orbit':
        radius = float(req.get('radius', 0.65))
        start_deg = float(req.get('start_angle_deg', -45.0))
        end_deg = float(req.get('end_angle_deg', 135.0))
        h_start = float(req.get('height_start', 0.35))
        h_end = float(req.get('height_end', 0.28))
        span = frame_end - frame_start
        if span <= 0:
            raise ValueError('Orbit needs frame_end greater than frame_start')
        # At most one keyframe per integer frame: more steps than frames used to
        # round two keyframes onto one frame and make the path jump.
        steps = max(1, min(int(req.get('keyframe_steps', 8)), 48, span))
        frames = sorted(set(int(round(frame_start + i * span / steps)) for i in range(steps + 1)))
        for frame in frames:
            t = (frame - frame_start) / span
            angle = math.radians(start_deg + t * (end_deg - start_deg))
            loc = (
                target_loc.x + radius * math.cos(angle),
                target_loc.y + radius * math.sin(angle),
                target_loc.z + h_start + t * (h_end - h_start),
            )
            keyframes.append({'frame': frame, 'location': list(loc)})
    elif mode == 'keyframes':
        keyframes = req['keyframes']
    else:
        raise ValueError(f'Unsupported animation mode: {mode}')

    for kf in keyframes:
        frame = int(kf['frame'])
        cam.location = Vector([float(x) for x in kf['location']])
        cam.keyframe_insert(data_path='location', frame=frame)

    if cam.animation_data and cam.animation_data.action:
        for fc in cam.animation_data.action.fcurves:
            for kp in fc.keyframe_points:
                kp.interpolation = 'LINEAR'

    mid = (frame_start + frame_end) // 2
    samples = {}
    for f in sorted(set([frame_start, mid, frame_end])):
        scene.frame_set(f)
        bpy.context.view_layer.update()
        loc = cam.matrix_world.translation
        samples[str(f)] = [round(loc.x, 5), round(loc.y, 5), round(loc.z, 5)]

    bpy.ops.wm.save_as_mainfile(filepath=project_path)
    return {
        'operation': 'animate_camera',
        'camera': cam.name,
        'frame_range': [frame_start, frame_end],
        'keyframe_count': len(keyframes),
        'sampled_positions': samples,
        'framing': _framing_report(scene, cam),
    }


def _image_stats(filepath):
    img = bpy.data.images.load(filepath, check_existing=False)
    try:
        w, h = img.size[0], img.size[1]
        px = img.pixels[:]
        step = max(1, (len(px) // 4) // 4000)
        lums = []
        r_vals, g_vals, b_vals = [], [], []
        for idx in range(0, len(px), 4 * step):
            r, g, b = px[idx], px[idx + 1], px[idx + 2]
            lums.append(0.2126 * r + 0.7152 * g + 0.0722 * b)
            r_vals.append(r)
            g_vals.append(g)
            b_vals.append(b)
        mean = sum(lums) / len(lums) if lums else 0.0
        var = sum((x - mean) ** 2 for x in lums) / len(lums) if lums else 0.0
        return {
            'width': w,
            'height': h,
            'bytes': os.path.getsize(filepath),
            'mean_luminance': round(mean, 5),
            'luminance_stddev': round(math.sqrt(var), 5),
        }
    finally:
        bpy.data.images.remove(img)


def op_render(req, project_path):
    bpy.ops.wm.open_mainfile(filepath=project_path)
    scene = bpy.context.scene
    if 'width' in req:
        scene.render.resolution_x = int(req['width'])
    if 'height' in req:
        scene.render.resolution_y = int(req['height'])
    if 'samples' in req:
        scene.cycles.samples = int(req['samples'])
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'

    outputs = []
    for item in req['renders']:
        frame = int(item['frame'])
        out_path = item['output_path']
        scene.frame_set(frame)
        scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)
        if not os.path.isfile(out_path):
            raise RuntimeError(f'Render failed to create {out_path}')
        outputs.append({'frame': frame, 'output': item['output'], **_image_stats(out_path)})
    return {'operation': 'render', 'renders': outputs}


def op_inspect_project(req, project_path):
    bpy.ops.wm.open_mainfile(filepath=project_path)
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    meshes = []
    for obj in sorted(bpy.data.objects, key=lambda o: o.name):
        if obj.type != 'MESH':
            continue
        dims, center = _world_bbox(obj)
        meshes.append({
            'name': obj.name,
            'dimensions': dims,
            'center': center,
            'location': [round(obj.location.x, 6), round(obj.location.y, 6), round(obj.location.z, 6)],
            'rotation_deg': [round(math.degrees(a), 3) for a in obj.rotation_euler],
            'vertices': len(obj.data.vertices),
            'materials': [m.name for m in obj.data.materials if m],
        })
    materials = []
    for mat in sorted(bpy.data.materials, key=lambda m: m.name):
        bsdf = mat.node_tree.nodes.get('Principled BSDF') if mat.use_nodes and mat.node_tree else None
        if bsdf:
            c = bsdf.inputs['Base Color'].default_value
            materials.append({
                'name': mat.name,
                'base_color': [round(c[0], 4), round(c[1], 4), round(c[2], 4)],
                'metallic': round(float(bsdf.inputs['Metallic'].default_value), 4),
                'roughness': round(float(bsdf.inputs['Roughness'].default_value), 4),
            })
        else:
            materials.append({'name': mat.name, 'base_color': None, 'metallic': None, 'roughness': None})

    cam_info = None
    cam = scene.camera or next((o for o in bpy.data.objects if o.type == 'CAMERA'), None)
    if cam:
        kf_frames = []
        if cam.animation_data and cam.animation_data.action:
            frames = set()
            for fc in cam.animation_data.action.fcurves:
                for kp in fc.keyframe_points:
                    frames.add(int(round(kp.co.x)))
            kf_frames = sorted(frames)
        mid = (scene.frame_start + scene.frame_end) // 2
        sampled = {}
        for f in sorted(set([scene.frame_start, mid, scene.frame_end])):
            scene.frame_set(f)
            bpy.context.view_layer.update()
            loc = cam.matrix_world.translation
            sampled[str(f)] = [round(loc.x, 5), round(loc.y, 5), round(loc.z, 5)]
        constraints = []
        for c in cam.constraints:
            tgt = getattr(c, 'target', None)
            constraints.append({
                'type': c.type,
                'enabled': not c.mute,
                'target': tgt.name if tgt else None,
                'target_location': [round(v, 5) for v in tgt.matrix_world.translation] if tgt else None,
            })
        cam_info = {
            'name': cam.name,
            'lens_mm': round(float(cam.data.lens), 3),
            'parent': cam.parent.name if cam.parent else None,
            'constraints': constraints,
            'keyframe_frames': kf_frames,
            'sampled_positions': sampled,
        }

    return {
        'operation': 'inspect_project',
        'blender_version': bpy.app.version_string,
        'engine': scene.render.engine,
        'resolution': [scene.render.resolution_x, scene.render.resolution_y],
        'fps': scene.render.fps,
        'frame_range': [scene.frame_start, scene.frame_end],
        'mesh_count': len(meshes),
        'meshes': meshes,
        'material_count': len(materials),
        'materials': materials,
        'camera': cam_info,
        'framing': _framing_report(scene, cam) if cam else None,
    }


def main():
    argv = sys.argv
    if '--' not in argv:
        raise RuntimeError('Expected -- <request.json> <response.json>')
    idx = argv.index('--')
    req_path, res_path = argv[idx + 1], argv[idx + 2]
    try:
        with open(req_path, 'r', encoding='utf-8') as f:
            req = json.load(f)
        op = req['operation']
        project_path = req['project_path']
        handlers = {
            'create_scene': op_create_scene,
            'create_materials': op_create_materials,
            'add_components': op_add_components,
            'animate_camera': op_animate_camera,
            'render': op_render,
            'inspect_project': op_inspect_project,
        }
        if op not in handlers:
            raise ValueError(f'Unsupported studio operation: {op}')
        result = handlers[op](req, project_path)
        with open(res_path, 'w', encoding='utf-8') as f:
            json.dump({'ok': True, 'result': result}, f, indent=2)
    except Exception as exc:
        with open(res_path, 'w', encoding='utf-8') as f:
            json.dump({'ok': False, 'error': str(exc), 'traceback': traceback.format_exc()[-2000:]}, f, indent=2)
        sys.exit(1)


if __name__ == '__main__':
    main()

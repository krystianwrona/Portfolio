"""Build public/crow-3d.bin, the particle bird in the homepage hero, from a 3D scan.

  python scripts/make_crow_points.py path/to/common_raven.glb [public/crow-3d.bin]

Source scan: "Common raven" (Corvus corax), Virtual Museums of Malopolska, published on
Sketchfab under CC0 Public Domain (specimen MP 040, Natural Science Museum in Ciezkowice).
The .glb (about 60 MB) is not kept in this repository; download the 1k-texture GLB to rebuild.

What the script does:
  1. welds the scan and turns the bird so its body runs along +X (beak at +X), lowest point at y = 0;
  2. tells the perch from the bird by texture colour (warm and bright against dark feathers)
     and keeps only the top of the perch;
  3. samples the surface evenly, with normals smoothed over the surface and a tone taken from the texture;
     the perch is sampled denser than the bird, and the beak and the legs get a second layer of their own,
     because the page draws those three by their outline;
  4. decimates the same surface into a light "occluder" mesh that the page draws to the depth buffer only,
     so particles on the far side of the bird stay hidden;
  5. writes everything as one little-endian binary file (layout at the bottom of this file).

Needs: pip install trimesh scipy numpy pillow fast_simplification
"""
import sys, struct, pathlib
import numpy as np, trimesh, scipy.sparse as sp
from scipy.spatial import cKDTree

COUNT = 44000            # particles on the bird; about half face away from the viewer at any time
PERCH_TOP = 0.38         # m above the ground: everything higher is bird (used to find the body axis)
PERCH_FLOOR = 0.13       # m above the ground: the perch below this is dropped
NECK = (0.22, 0.60)      # x, y of the neck pivot in the aligned scan, read off the side view
OCCLUDER_FACES = 16000
PERCH_DENSITY = 2.5      # perch particles per unit of surface, against the bird's
BEAK_COUNT = 900         # second layer on the beak
BEAK_FROM = 0.052        # m from the head's centre along the beak: where that layer starts
LEGS_COUNT = 3500        # second layer on the legs and feet

def load(path):
    scene = trimesh.load(path, process=False)
    m = scene.to_geometry() if isinstance(scene, trimesh.Scene) else scene
    m = trimesh.Trimesh(np.asarray(m.vertices), np.asarray(m.faces), process=False)
    m.merge_vertices(merge_tex=True, merge_norm=True)
    m.update_faces(m.nondegenerate_faces()); m.remove_unreferenced_vertices()
    return scene, m

def vertex_colours(scene, verts):
    V, C = [], []
    for node in scene.graph.nodes_geometry:
        T, gname = scene.graph[node]; g = scene.geometry[gname]
        img = np.asarray(g.visual.material.baseColorTexture.convert('RGB'), dtype=np.float32); H, W = img.shape[:2]
        uv = g.visual.uv
        x = np.clip((uv[:, 0] % 1.0) * (W - 1), 0, W - 1).astype(int); y = np.clip((1 - uv[:, 1] % 1.0) * (H - 1), 0, H - 1).astype(int)
        V.append(trimesh.transformations.transform_points(g.vertices, T)); C.append(img[y, x])
    _, i = cKDTree(np.vstack(V)).query(verts)
    return np.vstack(C)[i]

def align(m):
    v = np.asarray(m.vertices, dtype=np.float64); v[:, 1] -= v[:, 1].min()
    up = v[v[:, 1] > PERCH_TOP]; c = up[:, [0, 2]].mean(0)
    _, U = np.linalg.eigh(np.cov((up[:, [0, 2]] - c).T)); ax = U[:, -1]
    head = v[v[:, 1] > v[:, 1].max() - 0.10]; proj = (head[:, [0, 2]] - c) @ ax
    if abs(proj.min()) > abs(proj.max()): ax = -ax                      # the beak is at the far end of the head
    a = np.arctan2(ax[1], ax[0]); co, si = np.cos(a), np.sin(a)
    v = v @ np.array([[co, 0, si], [0, 1, 0], [-si, 0, co]]).T
    lo, hi = v.min(0), v.max(0); v[:, 0] -= (lo[0] + hi[0]) / 2; v[:, 2] -= (lo[2] + hi[2]) / 2
    b = v[v[:, 1] > PERCH_TOP][:, [0, 1]]; b = b - b.mean(0)
    _, U = np.linalg.eigh(np.cov(b.T)); s = U[:, -1]; s = s if s[0] > 0 else -s
    return trimesh.Trimesh(v, m.faces, process=False), np.array([s[0], s[1], 0.0])

def pad4(b): return b + b'\0' * (-len(b) % 4)

if __name__ == '__main__':
    src = sys.argv[1]; out = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else 'public/crow-3d.bin')
    scene, raw = load(src); col = vertex_colours(scene, raw.vertices)
    m, spine = align(raw); v = np.asarray(m.vertices)
    e = m.edges_unique; n_v = len(v)
    A = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n_v, n_v)); A = (A + A.T).tocsr()
    deg = np.maximum(np.asarray(A.sum(1)).ravel(), 1)

    lum, warm = col.mean(1), col[:, 0] - col[:, 2]
    zone = (v[:, 1] < 0.47) & (v[:, 0] > -0.13); lab = ((warm > 11) & (lum > 70) & zone).astype(float)
    for _ in range(12): lab = 0.5 * lab + 0.5 * (A @ lab) / deg
    perch = ((lab > 0.5) & zone) | ((v[:, 1] < 0.22) & (v[:, 0] > 0.05))

    nrm = np.asarray(m.vertex_normals).copy()
    for _ in range(8): nrm = 0.5 * nrm + 0.5 * (A @ nrm) / deg[:, None]; nrm /= np.linalg.norm(nrm, axis=1)[:, None]
    tone = lum.copy()
    for _ in range(2): tone = 0.5 * tone + 0.5 * (A @ tone) / deg

    def sample(mesh, count, seed):
        p, fi = trimesh.sample.sample_surface_even(mesh, count, seed=seed); tri = mesh.faces[fi]
        bc = trimesh.triangles.points_to_barycentric(v[tri], p)
        pn = (nrm[tri] * bc[:, :, None]).sum(1); pn /= np.linalg.norm(pn, axis=1)[:, None]
        return p, pn, (tone[tri] * bc).sum(1)

    is_perch = perch[m.faces].sum(1) >= 2
    bird = trimesh.Trimesh(v, m.faces[~is_perch], process=False)
    pts, pn, pt = sample(bird, COUNT, 7)
    lo_t, hi_t = np.percentile(pt, [2, 98]); pt = np.clip((pt - lo_t) / (hi_t - lo_t), 0, 1)
    kind = np.zeros(len(pts), np.uint8)

    pf = m.faces[is_perch]; pf = pf[v[pf].mean(1)[:, 1] > PERCH_FLOOR]
    pm = trimesh.Trimesh(v, pf, process=False)
    pp, ppn, _ = sample(pm, int(PERCH_DENSITY * COUNT * pm.area / bird.area), 9)
    pts = np.vstack([pts, pp]); pn = np.vstack([pn, ppn]); pt = np.r_[pt, np.full(len(pp), 0.75)]; kind = np.r_[kind, np.full(len(pp), 2, np.uint8)]

    bp = pts[kind == 0]; c = (bp.min(0) + bp.max(0)) / 2                 # the bird, without its perch, is centred on the origin
    pts = pts - c; bp = pts[kind == 0]

    of = np.vstack([bird.faces, pf]); used = np.unique(of); remap = -np.ones(n_v, int); remap[used] = np.arange(len(used))
    occ = trimesh.Trimesh(v[used] - c, remap[of], process=False).simplify_quadric_decimation(face_count=OCCLUDER_FACES)
    occ_ext = float(np.abs(occ.vertices).max()); assert len(occ.vertices) < 65536

    pivot0 = np.array([NECK[0], NECK[1], 0.0]) - c
    head = bp[(bp - pivot0) @ spine > 0.065]
    pivot = pivot0.copy(); pivot[2] = float(head[:, 2].mean())
    centre = head.mean(0); beak = head[np.argmax(head[:, 0])] - centre; beak /= np.linalg.norm(beak)
    size = np.ptp(bp, axis=0)

    # Second layers, added last so that every particle before them keeps its place in the file,
    # and with it the random numbers the page deals out in file order.
    cen = v[bird.faces].mean(1)
    # the beak: everything past BEAK_FROM along its axis
    xp, xn, _ = sample(trimesh.Trimesh(v, bird.faces[(cen - c - centre) @ beak > BEAK_FROM], process=False), BEAK_COUNT, 5)
    # legs and feet, read off the side view of the aligned scan: below the belly and in front of the tail,
    # without the belly feathers above the thighs
    legs = (cen[:, 1] < 0.405) & (cen[:, 0] > -0.06) & ((cen[:, 1] < 0.365) | (cen[:, 0] > 0.02))
    lp, ln, _ = sample(trimesh.Trimesh(v, bird.faces[legs], process=False), LEGS_COUNT, 6)
    for extra, en, k in ((xp, xn, 3), (lp, ln, 4)):
        pts = np.vstack([pts, extra - c]); pn = np.vstack([pn, en]); pt = np.r_[pt, np.full(len(extra), 0.3)]; kind = np.r_[kind, np.full(len(extra), k, np.uint8)]
    ext = float(np.abs(pts).max())

    head_f = [ext, occ_ext, size[0], size[1], *spine, *pivot, *centre, *beak, PERCH_FLOOR - c[1], 0.30 - c[1]]
    blob = b'CRW1' + struct.pack('<3I', len(pts), len(occ.vertices), len(occ.faces)) + struct.pack(f'<{len(head_f)}f', *head_f)
    assert len(blob) % 4 == 0 and len(head_f) == 18
    blob += pad4(np.round(pts / ext * 32767).astype('<i2').tobytes())
    blob += pad4(np.round(pn * 127).astype('i1').tobytes())
    blob += pad4(np.round(pt * 255).astype('u1').tobytes())
    blob += pad4(kind.tobytes())
    blob += pad4(np.round(occ.vertices / occ_ext * 32767).astype('<i2').tobytes())
    blob += pad4(occ.faces.astype('<u2').tobytes())
    out.parent.mkdir(parents=True, exist_ok=True); out.write_bytes(blob)
    print(f'{len(pts)} particles ({int((kind == 0).sum())} bird, {int((kind == 2).sum())} perch, {int((kind == 3).sum())} beak, {int((kind == 4).sum())} legs), occluder {len(occ.faces)} triangles, bird {size.round(3)} m, {len(blob) / 1024:.0f} kB -> {out}')

# File layout (little-endian, every block padded to 4 bytes):
#   char[4]  "CRW1"
#   uint32   particles, occluder vertices, occluder triangles
#   float32  x18: position scale, occluder scale, bird width, bird height, spine xyz, neck pivot xyz,
#                 head centre xyz, beak direction xyz, perch fade bottom y, perch fade top y
#   int16    particles x 3   position / 32767 * position scale
#   int8     particles x 3   normal / 127
#   uint8    particles       texture tone, 0 dark .. 255 light
#   uint8    particles       kind: 0 bird, 2 perch, 3 second layer on the beak, 4 second layer on the legs
#   int16    vertices x 3    occluder position / 32767 * occluder scale
#   uint16   triangles x 3   occluder indices

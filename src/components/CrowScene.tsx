"use client";

import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame, useLoader, useThree } from "@react-three/fiber";
import * as THREE from "three";

/* ─── The bird ───────────────────────────────────────────────────────────────
   A real 3D raven made of particles. The points and their normals come from a
   museum scan (CC0, see scripts/make_crow_points.py, which builds
   public/crow-3d.bin); the shader decides which of them are drawn, so the bird
   shades itself again whenever it turns. It can be dragged round, its body
   and head follow the cursor, the cursor is its lamp, feathers lift where the
   cursor strokes it, a click ruffles them, now and then it puffs up or shakes
   itself out, and scrolling blows it apart exactly as the flat bird did. */

/* ─── GLSL ───────────────────────────────────────────────────────────────── */

// The head turns as one piece round a pivot on the neck. The neck bends by a
// share of the angle (not a blend of two positions, which squashed it).
const HEAD_GLSL = /* glsl */ `
  uniform vec3 uHeadAxis;
  uniform float uHeadAngle;
  uniform vec3 uPivot;
  uniform vec3 uSpine;
  float headWeight(vec3 p) { return smoothstep(-0.05, 0.07, dot(p - uPivot, uSpine)); }
  vec3 turn(vec3 v, float a) {
    float c = cos(a), s = sin(a);
    return v * c + cross(uHeadAxis, v) * s + uHeadAxis * dot(uHeadAxis, v) * (1.0 - c);
  }
  vec3 headMove(vec3 p, float w) { return turn(p - uPivot, uHeadAngle * w) + uPivot; }
  vec3 headTurn(vec3 n, float w) { return turn(n, uHeadAngle * w); }

  // A gesture of the body: a shiver about its long axis. The feet stay where
  // they are (it fades to nothing towards them), and so does the perch.
  uniform vec3 uBodyC, uBodyAxis, uFeet;
  uniform float uShiver;
  vec3 bodyMove(vec3 p, vec3 rest, float perch) {
    float a = uShiver * smoothstep(0.05, 0.17, distance(rest, uFeet)) * (1.0 - perch);
    float c = cos(a), s = sin(a);
    vec3 v = p - uBodyC;
    return v * c + cross(uBodyAxis, v) * s + uBodyAxis * dot(uBodyAxis, v) * (1.0 - c) + uBodyC;
  }
`;

const vertexShader = /* glsl */ `
  ${HEAD_GLSL}
  uniform float uTime, uAssembly, uSize, uMotion, uHover, uKeep, uCloud, uScroll, uRuffleT, uRuffleBody, uStroke, uPuff;
  uniform vec3 uLight, uRayO, uRayD, uHeadC, uBeak, uRuffleO, uRuffleD;
  uniform vec2 uMesh, uPerchY;
  attribute float aTone, aKind;
  attribute vec4 aSeed;
  varying float vAlpha;

  void main() {
    float w = headWeight(position);
    float onPerch = step(1.5, aKind) * step(aKind, 2.5);
    vec3 p = bodyMove(headMove(position, w), position, onPerch), n = headTurn(normal, w);
    float alpha = 1.0;

    // Feathers at the tail let go and drift back (held still, mid-drift, when
    // uTime stops under reduced motion)
    float tail = smoothstep(-0.13, -0.41, position.x);
    if (aSeed.y < 0.55 * tail) {
      float ph = fract(aSeed.z + uTime * (0.035 + 0.03 * aSeed.w));
      p += vec3(-1.0, 0.22 * (aSeed.w - 0.35), 0.5 * (aSeed.z - 0.5)) * ph * (0.16 + 0.3 * aSeed.x) * tail;
      p.y += 0.012 * sin(ph * 9.0 + aSeed.x * 30.0) * tail;
      alpha *= (1.0 - ph) * smoothstep(0.0, 0.08, ph);
    }

    // Idle micro-motion: the flat bird's own amounts, as shares of the mesh width
    // (frozen when uTime stops under reduced motion). The perch, the beak layer
    // and the legs layer are thin shapes drawn by their outline: they get a
    // quarter of it, or the outline blurs away.
    float jit = 2.0 + aSeed.x * 2.0;
    p += vec3(
      sin(uTime * jit + aSeed.x * 100.0) * 0.003,
      cos(uTime * jit * 0.8 + aSeed.x * 100.0) * 0.003,
      sin(uTime * jit * 1.2 + aSeed.x * 100.0) * 0.005
    ) * uMesh.x * mix(1.0, 0.25, step(1.5, aKind));

    // Cursor repel: the flat bird's formula, kept minimal. Reach 0.022 of the
    // mesh width (the flat bird: 0.18), push 0.005 (0.015). This bird is larger
    // on screen, so the flat bird's shares cleared a circle a third of the
    // viewport wide; now the cursor only nudges the dots right under it.
    vec3 rel = p - uRayO;
    vec3 perp = rel - dot(rel, uRayD) * uRayD;
    float push = smoothstep(0.022, 0.0, length(perp) / uMesh.x) * uHover;
    p += (normalize(perp + 1e-4) * 0.005 - uRayD * 0.0025) * push * uMesh.x;

    // A cursor that moves strokes the feathers: they lift under it, the faster
    // it goes the more, and settle when it stops
    p += n * smoothstep(0.085, 0.0, length(perp) / uMesh.x) * uStroke * uHover * (0.004 + 0.024 * aSeed.w);

    // Puffed up (a gesture): every feather a little off the body
    p += n * uPuff * (0.003 + 0.012 * aSeed.w) * (1.0 - onPerch);

    // A click ruffles the feathers: one wave of lifted dots that starts under
    // the cursor, crosses the bird and settles (uRuffleT is seconds since the
    // click; it never starts under reduced motion). The bird's own shake uses
    // the same wave, slower, from the middle of its body, and leaves the perch
    // alone (uRuffleBody).
    vec3 fromClick = p - uRuffleO;
    float ruffleAt = uRuffleT - length(fromClick - dot(fromClick, uRuffleD) * uRuffleD) / uMesh.x * 0.6;
    p += n * smoothstep(0.0, 0.07, ruffleAt) * exp(-max(ruffleAt, 0.0) * 4.2) * (0.006 + 0.03 * aSeed.w) * (1.0 - uRuffleBody * onPerch);

    // Assembly: particles fly in from a loose cloud
    float k = clamp(uAssembly * 1.6 - aSeed.z * 0.6, 0.0, 1.0);
    k = 1.0 - pow(1.0 - k, 3.0);
    vec3 from = p + normalize(aSeed.xyz - 0.5) * (0.12 + 0.42 * aSeed.w);
    p = mix(from, p, k);
    alpha *= smoothstep(0.0, 0.35, k);

    vec4 wp = modelMatrix * vec4(p, 1.0);
    vec3 nW = normalize(mat3(modelMatrix) * n);
    float facing = dot(nW, normalize(cameraPosition - wp.xyz));

    // Stipple shading: fewer dots where the light falls, more in shadow, in the
    // texture's creases and along the outline. uKeep is solved once so that the
    // number of dots on screen is the one the design calls for.
    float shade = 1.0 - (dot(nW, uLight) * 0.5 + 0.5);
    float density = 0.27 + 0.74 * pow(shade, 1.15) + 0.45 * pow(1.0 - aTone, 2.0) + 0.55 * pow(1.0 - abs(facing), 4.0);
    density += 0.45 * smoothstep(0.035, 0.07, dot(position - uHeadC, uBeak)); // the beak stays solid
    density *= uKeep;

    // The perch (kind 2) and the second layers on the beak (3) and the legs (4)
    // are drawn by their outline instead: dense where the surface turns away
    // from the viewer, sparse where it faces them. They are not part of the
    // solved dot count, only scaled down with it on phones.
    float isLeg = step(3.5, aKind);
    float isBeak = step(2.5, aKind) * (1.0 - isLeg);
    float isPerch = step(1.5, aKind) * step(aKind, 2.5);
    float isExtra = max(isBeak, isLeg); // a second layer: never part of a cloud
    float rim = pow(1.0 - abs(facing), 1.5);
    float thin = min(uKeep, 1.0);
    float perchFade = smoothstep(uPerchY.x, uPerchY.y, position.y); // the perch fades out downwards
    density = mix(density, (0.1 + 0.12 * shade + 1.15 * rim) * thin * perchFade, isPerch);
    density = mix(density, (0.12 + 0.15 * shade + 1.15 * rim) * thin, isLeg);
    density = mix(density, (0.24 + 0.26 * shade + 0.35 * pow(1.0 - abs(facing), 3.0)) * thin, isBeak);

    // Scroll explode, the flat bird's formula: every dot flies straight out
    // from the bird's centre by the same distance (skipped under reduced motion)
    float boom = uScroll * uScroll * 2.5 * 45.0 * uMotion;
    float cloud = smoothstep(0.0, 0.06, boom);
    float on = smoothstep(density, density - 0.07, aSeed.x) * mix(smoothstep(-0.06, 0.14, facing), 1.0, cloud);
    float loose = max(1.0 - k, step(aSeed.y, 0.55 * tail)); // particles off the surface always show
    on = mix(on, 1.0, clamp(loose * 3.0, 0.0, 1.0) * step(aSeed.x, uCloud * 1.6) * (1.0 - isPerch) * (1.0 - isExtra));
    on = mix(on, step(aSeed.x, uCloud) * (1.0 - isExtra), cloud); // as a cloud, the same number of dots again

    vec4 mv = viewMatrix * wp;
    vec3 centre = (viewMatrix * modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    // Depth: dots nearer the viewer are larger, the farthest smaller and paler
    // (+1 nearest, -1 farthest; not once the bird is a cloud)
    float near = clamp((mv.z - centre.z) / 0.3, -1.0, 1.0) * (1.0 - cloud);
    vec3 outward = normalize(vec3((mv.xy - centre.xy) / uMesh, (aSeed.x - 0.5) * 0.5));
    mv.xyz += outward * vec3(uMesh, uMesh.x * 0.25) * boom;
    gl_Position = projectionMatrix * mv;

    float size = uSize * on * (1.0 + 0.28 * near);
    vAlpha = alpha * min(size, 1.0) * (1.0 + 0.4 * min(near, 0.0)) * clamp(1.0 - uScroll * 1.5, 0.0, 1.0);
    gl_PointSize = max(size, 1.0);
    if (size < 0.15 || vAlpha < 0.02) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  varying float vAlpha;
  void main() {
    float edge = smoothstep(0.5, 0.34, length(gl_PointCoord - 0.5));
    float alpha = edge * vAlpha;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(0.067, 0.067, 0.067, alpha);
  }
`;

// The occluder: the bird's own surface, drawn to the depth buffer only, so the
// particles on its far side stay hidden. It moves its head, and shivers, with
// the particles.
const occluderVertexShader = /* glsl */ `
  ${HEAD_GLSL}
  uniform float uAssembly, uScroll, uMotion;
  uniform vec2 uPerchY;
  void main() {
    float w = headWeight(position);
    // The file does not say which of this surface's corners are perch: whatever
    // lies below the perch's top and is not tail counts
    float onPerch = step(position.y, uPerchY.y + 0.012) * step(-0.12, position.x);
    vec3 p = bodyMove(headMove(position, w), position, onPerch) - headTurn(normal, w) * 0.004; // sits just under the surface
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    // No body while the bird is still a cloud, on the way in or on the way out
    if (uAssembly < 0.75 || uScroll * uMotion > 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;
const occluderFragmentShader = /* glsl */ `void main() { gl_FragColor = vec4(0.0); }`;

/* ─── DATA ───────────────────────────────────────────────────────────────── */

type CrowData = {
  count: number;
  pos: Float32Array;
  nrm: Float32Array;
  tone: Float32Array;
  kind: Float32Array;
  seed: Float32Array;
  occPos: Float32Array;
  occIdx: Uint16Array;
  width: number;
  height: number;
  spine: THREE.Vector3;
  pivot: THREE.Vector3;
  headCentre: THREE.Vector3;
  beak: THREE.Vector3;
  perchY: THREE.Vector2;
  bodyCentre: THREE.Vector3;
  bodyAxis: THREE.Vector3;
  feet: THREE.Vector3;
};

const HEADER_FLOATS = 18;

/** Small seeded generator: the per-particle randoms must be the same on every load. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reads public/crow-3d.bin. The layout is documented in scripts/make_crow_points.py. */
function parseCrow(buffer: ArrayBuffer): CrowData {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x31575243) throw new Error("crow-3d.bin: unexpected header"); // "CRW1"
  const count = view.getUint32(4, true);
  const occVerts = view.getUint32(8, true);
  const occTris = view.getUint32(12, true);
  const f = new Float32Array(buffer, 16, HEADER_FLOATS);
  let off = 16 + HEADER_FLOATS * 4;
  const block = (bytes: number) => { const at = off; off += bytes + ((4 - (bytes % 4)) % 4); return at; };

  const posI = new Int16Array(buffer, block(count * 6), count * 3);
  const nrmI = new Int8Array(buffer, block(count * 3), count * 3);
  const toneI = new Uint8Array(buffer, block(count), count);
  const kindI = new Uint8Array(buffer, block(count), count);
  const occI = new Int16Array(buffer, block(occVerts * 6), occVerts * 3);
  const occIdx = new Uint16Array(buffer, block(occTris * 6), occTris * 3);

  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  for (let i = 0; i < count * 3; i++) { pos[i] = (posI[i] / 32767) * f[0]; nrm[i] = nrmI[i] / 127; }
  const tone = new Float32Array(count);
  const kind = new Float32Array(count);
  for (let i = 0; i < count; i++) { tone[i] = toneI[i] / 255; kind[i] = kindI[i]; }
  const occPos = new Float32Array(occVerts * 3);
  for (let i = 0; i < occVerts * 3; i++) occPos[i] = (occI[i] / 32767) * f[1];
  const seed = new Float32Array(count * 4);
  const random = mulberry32(11);
  for (let i = 0; i < count * 4; i++) seed[i] = random();

  // For the gestures, found from the points themselves: the middle of the body
  // (kind 0), its long axis (the principal axis in the plane the bird is seen
  // side-on in, pointing towards the head), and where the feet are (the lowest
  // third of the legs layer, kind 4).
  let n = 0, cx = 0, cy = 0, cz = 0, sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < count; i++) if (kind[i] === 0) { cx += pos[i * 3]; cy += pos[i * 3 + 1]; cz += pos[i * 3 + 2]; n++; }
  cx /= n; cy /= n; cz /= n;
  for (let i = 0; i < count; i++) if (kind[i] === 0) {
    const x = pos[i * 3] - cx, y = pos[i * 3 + 1] - cy;
    sxx += x * x; sxy += x * y; syy += y * y;
  }
  const axisAngle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const towardsHead = Math.sign(Math.cos(axisAngle) * f[4] + Math.sin(axisAngle) * f[5]) || 1;
  const legYs: number[] = [];
  for (let i = 0; i < count; i++) if (kind[i] === 4) legYs.push(pos[i * 3 + 1]);
  legYs.sort((a, b) => a - b);
  const feetBelow = legYs.length ? legYs[Math.floor(legYs.length * 0.3)] : -Infinity;
  const feet = new THREE.Vector3();
  let feetN = 0;
  for (let i = 0; i < count; i++) if (kind[i] === 4 && pos[i * 3 + 1] <= feetBelow) {
    feet.x += pos[i * 3]; feet.y += pos[i * 3 + 1]; feet.z += pos[i * 3 + 2]; feetN++;
  }
  if (feetN) feet.divideScalar(feetN); else feet.set(cx, f[17], cz);

  return {
    count, pos, nrm, tone, kind, seed, occPos, occIdx,
    bodyCentre: new THREE.Vector3(cx, cy, cz),
    bodyAxis: new THREE.Vector3(Math.cos(axisAngle) * towardsHead, Math.sin(axisAngle) * towardsHead, 0),
    feet,
    width: f[2], height: f[3],
    spine: new THREE.Vector3(f[4], f[5], f[6]),
    pivot: new THREE.Vector3(f[7], f[8], f[9]),
    headCentre: new THREE.Vector3(f[10], f[11], f[12]),
    beak: new THREE.Vector3(f[13], f[14], f[15]),
    perchY: new THREE.Vector2(f[16], f[17]),
  };
}

/* ─── TUNING ─────────────────────────────────────────────────────────────── */

// Dots on screen in the start view. The flat bird drew 11 991 on desktop and
// 3 685 on phones; this one carries 40% more ink, by eye. The phone's count
// grew again when the bird on phones did (STACKED_W_OF_HERO 0.92 to 1.1), to
// keep the dots as close together as they were.
const DOTS_DESKTOP = 16787;
const DOTS_PHONE = 6900;
// The flat bird's dense body was 0.707 of its mesh width. Its idle, repel and
// explode amounts are all shares of that width, so the same reference is kept.
const BODY_OF_MESH = 0.707;

// Start view: beak to the left, head a little towards the viewer
const HOME_YAW = THREE.MathUtils.degToRad(210);
const HOME_PITCH = THREE.MathUtils.degToRad(4);
const PITCH_MIN = -0.35;
const PITCH_MAX = 0.6;
// Radians of turn per CSS px of drag
const DRAG_YAW = 0.006;
const DRAG_PITCH = 0.003;

// How far the head may turn from its rest pose. Past this the scan's own neck
// stops looking like a neck.
const HEAD_MAX_TURN = THREE.MathUtils.degToRad(30);
// Follow rate, 1/s: settles in about half a second, no jumps
const HEAD_FOLLOW = 3.2;

// The light when the cursor is away, and how fast the lamp follows it (1/s).
// With the cursor over the hero the light comes from the cursor's side: that
// side of the bird thins out, the far side fills in.
const LIGHT_REST = new THREE.Vector3(-0.62, 0.5, 0.6).normalize();
const LIGHT_REACH = 1.7;
const LIGHT_FRONT = 0.75; // never from behind, never fully side-on
const LIGHT_FOLLOW = 5;

// Left alone, the bird sways a few degrees either way, so its depth shows
// without anyone having to grab it. Starts this long after it was last touched.
const SWAY = THREE.MathUtils.degToRad(8);
const SWAY_PERIOD = 14;
const SWAY_WAIT_MS = 1500;

// A press that neither moved nor lasted is a click, and ruffles the feathers
const CLICK_MAX_PX = 6;
const CLICK_MAX_MS = 400;

// The whole bird turns a little towards the cursor, about wherever it was left:
// the plainest sign that it has noticed. Unhurried (LEAN_FOLLOW is 1/s, so it
// takes about a second to come round); a faster turn read as nervous.
const LEAN_YAW = THREE.MathUtils.degToRad(14);
const LEAN_PITCH = THREE.MathUtils.degToRad(7);
const LEAN_FOLLOW = 1.6;

// Feathers lift under a moving cursor: in full at this speed (screen heights a
// second), rising and settling at these rates (1/s)
const STROKE_FULL_SPEED = 2.2;
const STROKE_RISE = 6;
const STROKE_FALL = 2;

// Gestures: every so often the bird does something of its own, slowly. Two
// were kept of the seven tried on the prototype: puffing its feathers up, and
// shaking them out. Moving the head (shake, tilt, look away) or the wings and
// tail read as unnatural and were dropped; the scan has no wings of its own.
const GESTURE_FIRST_S: [number, number] = [6, 10];
const GESTURE_GAP_S: [number, number] = [8, 16];
// Puff: feathers lift over `rise` seconds, hold, and are let down by `duration`
const PUFF = { duration: 4, rise: 1.2, holdUntil: 2.2 };
// Rouse: a shiver about the body's long axis and a ruffle wave from its middle
// at under half the pace of a click's, with the feathers half puffed meanwhile
const ROUSE = { duration: 2, shiver: THREE.MathUtils.degToRad(2.6), shiverHz: 4, wavePace: 0.45, puff: 0.5 };
const between = ([a, b]: [number, number]) => a + Math.random() * (b - a);
const pulse = (x: number) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 2);

// ── Placement ───────────────────────────────────────────────────────────────
const CAMERA_FOV = 17;
// Row layout: the bird's share of the hero's width, capped by a share of its
// height, with its centre this far right of the hero's centre and a little low.
// The height share leaves room under the fixed navbar (7vh) for the head to
// look up: at 0.835 the crown reached the navbar on a wide, short screen.
const ROW_W_OF_HERO = 0.68;
const ROW_H_OF_HERO = 0.78;
const ROW_SHIFT_X = 0.12;
const ROW_SHIFT_Y = 0.035;
// In the start view the body reaches this far either side of the bird's centre,
// as shares of the model's width (the bird sits at an angle, so it is narrower
// on screen than it is long)
const BODY_LEFT_ARM = 0.37;
const BODY_RIGHT_ARM = 0.38;
// The head may lean this far over the copy's column, as a share of the model's
// width: the copy sits at the bottom of its column and the head is at the top.
// Not on a short hero (the site's own "compact" height), where the copy fills
// the column and there is no room above it.
const ROW_COPY_OVERLAP = 0.16;
const COMPACT_MAX_HEIGHT = 480;
// Stacked layout: in its own grid cell, a little right of its centre. The width
// share is of the model's width, and the bird sits at an angle: at 1.1 the body
// itself spans about 0.82 of the screen, and only the feathers drifting off the
// tail run past the edge. The shift keeps the beak off the left edge when the
// head turns that way. A short cell still caps the size by height.
const STACKED_W_OF_HERO = 1.1;
const STACKED_H_OF_CELL = 0.86;
const STACKED_SHIFT_X = 0.025;
// Stacked layout: the scroll that blows the bird apart is measured in screens,
// not in shares of the whole page. A phone's page is many screens long, so by
// the page's own progress the hero had scrolled away before the bird had
// visibly burst. Over this many screens the burst runs its full course; the
// bird is well apart after a quarter of a screen.
const STACKED_EXPLODE_SCREENS = 2.5;
// The stacked/column split is the hero grid's own condition — the same query,
// so the crow can never disagree with the layout it is sitting in
const ROW_LAYOUT_QUERY = "(orientation: landscape) and (min-width: 640px)";

// Assembly runs this long once started (shader staggers particles within it)
const ASSEMBLY_DURATION = 2.2;
// Preloader covers the screen for 1800ms + 500ms fade — on a hard load, hold
// the assembly until it starts lifting so the flight is actually seen
const PRELOADER_MS = 1750;

/** Tracks the hero grid's own layout query, so the fit follows the layout. */
function useRowLayout() {
  const [isRow, setIsRow] = useState(
    () => typeof window !== "undefined" && window.matchMedia(ROW_LAYOUT_QUERY).matches
  );
  useEffect(() => {
    const mq = window.matchMedia(ROW_LAYOUT_QUERY);
    const apply = () => setIsRow(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return isRow;
}

/* ─── R3F BIRD ───────────────────────────────────────────────────────────── */

function CrowBird({ cellRef, scrollRef, isHoveringRef }: {
  cellRef: { current: HTMLElement | null };
  scrollRef: { current: number };
  isHoveringRef: { current: boolean };
}) {
  const { camera, gl, size, invalidate } = useThree();
  const buffer = useLoader(THREE.FileLoader, "/crow-3d.bin", (loader) => {
    loader.setResponseType("arraybuffer");
  }) as ArrayBuffer;
  const data = useMemo(() => parseCrow(buffer), [buffer]);

  const groupRef = useRef<THREE.Group>(null);
  const reducedMotion = useRef(
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  // Decided once, like the dot size: a phone gets the phone's dot count
  const [isPhone] = useState(() => typeof window !== "undefined" && window.innerWidth < 768);

  const pointsGeometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(data.pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(data.nrm, 3));
    g.setAttribute("aTone", new THREE.BufferAttribute(data.tone, 1));
    g.setAttribute("aKind", new THREE.BufferAttribute(data.kind, 1));
    g.setAttribute("aSeed", new THREE.BufferAttribute(data.seed, 4));
    // The shader moves particles well outside their resting box
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    return g;
  }, [data]);

  const occluderGeometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(data.occPos, 3));
    g.setIndex(new THREE.BufferAttribute(data.occIdx, 1));
    g.computeVertexNormals();
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    return g;
  }, [data]);

  useEffect(() => () => { pointsGeometry.dispose(); occluderGeometry.dispose(); }, [pointsGeometry, occluderGeometry]);

  const meshW = data.width / BODY_OF_MESH;
  const uniforms = useMemo(() => ({
    uHeadAxis:  { value: new THREE.Vector3(0, 1, 0) },
    uHeadAngle: { value: 0 },
    uPivot:     { value: data.pivot.clone() },
    uSpine:     { value: data.spine.clone() },
    uHeadC:     { value: data.headCentre.clone() },
    uBeak:      { value: data.beak.clone() },
    uPerchY:    { value: data.perchY.clone() },
    uMesh:      { value: new THREE.Vector2(meshW, meshW / 2) },
    uLight:     { value: LIGHT_REST.clone() },
    uRayO:      { value: new THREE.Vector3() },
    uRayD:      { value: new THREE.Vector3(0, 0, -1) },
    uRuffleO:   { value: new THREE.Vector3() },
    uRuffleD:   { value: new THREE.Vector3(0, 0, -1) },
    uRuffleT:   { value: 99 },
    uRuffleBody: { value: 0 },
    uStroke:    { value: 0 },
    uPuff:      { value: 0 },
    uShiver:    { value: 0 },
    uBodyC:     { value: data.bodyCentre.clone() },
    uBodyAxis:  { value: data.bodyAxis.clone() },
    uFeet:      { value: data.feet.clone() },
    uTime:      { value: 0 },
    uScroll:    { value: 0 },
    uHover:     { value: 0 },
    uAssembly:  { value: 0 },
    uMotion:    { value: 1 },
    uSize:      { value: 2.3 },
    uKeep:      { value: 1 },
    uCloud:     { value: 0.3 },
  }), [data, meshW]);

  // Track reduced-motion preference live; static users skip assembly entirely
  useEffect(() => {
    // The flat bird's dots: 2.3 px times the device pixel ratio, a flat 2
    // device px on phones
    // eslint-disable-next-line react-hooks/immutability -- Shader uniforms are GPU inputs Three.js reads on draw; writing them in place is how they are updated.
    uniforms.uSize.value = isPhone ? 2.0 : 2.3 * gl.getPixelRatio();
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      reducedMotion.current = mq.matches;
      uniforms.uMotion.value = mq.matches ? 0 : 1;
      if (mq.matches) uniforms.uAssembly.value = 1;
      invalidate(); // one frame in the new mode; motion keeps itself going
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [gl, uniforms, isPhone, invalidate]);

  // ── Fit ────────────────────────────────────────────────────────────────────
  // The canvas covers the whole hero section. The bird sits at the world's
  // origin and never moves: the camera is what places it. Row layout aims at
  // the hero itself (a share of its width, right of centre); stacked centres
  // the bird in the grid cell above the copy. The cell can change size while
  // the section does not (the language toggle reflows the hero copy, a late
  // webfont changes its height), so the cell is watched and the fit re-run.
  const isRowLayout = useRowLayout();
  const [fitTick, refit] = useState(0);
  useEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;
    const ro = new ResizeObserver(() => refit((n) => n + 1));
    ro.observe(cell);
    return () => ro.disconnect();
  }, [cellRef]);

  const matchedDots = useRef(0);
  useEffect(() => {
    if (!size.width || !size.height) return;
    const cam = camera as THREE.PerspectiveCamera;
    const aspect = size.width / size.height;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV / 2));
    let visibleW: number;
    let camX: number;
    let camY: number;

    const canvasRect = gl.domElement.getBoundingClientRect();
    const cellRect = cellRef.current?.getBoundingClientRect() ?? canvasRect;
    if (isRowLayout) {
      visibleW = Math.max(data.width / ROW_W_OF_HERO, (data.height / ROW_H_OF_HERO) * aspect);
      // The grid cell is the column beside the copy. The body has to fit in the
      // room from the cell's left edge to the hero's right one, plus the lean
      // it is allowed over the copy; on a narrow or short hero that, not the
      // share of the hero above, is what sets the size.
      const cellLeft = cellRect.left - canvasRect.left;
      const room = Math.max(1, size.width - cellLeft);
      const overlap = size.height <= COMPACT_MAX_HEIGHT ? 0 : ROW_COPY_OVERLAP;
      const maxModelPx = (0.96 * room) / (BODY_LEFT_ARM + BODY_RIGHT_ARM - 0.96 * overlap);
      visibleW = Math.max(visibleW, (data.width * size.width) / maxModelPx);
      const modelPx = (data.width / visibleW) * size.width;
      // Aim right of the hero's centre, then keep the beak off the copy and the body on the page
      let centrePx = size.width * (0.5 + ROW_SHIFT_X);
      centrePx = Math.min(centrePx, size.width - BODY_RIGHT_ARM * modelPx);
      centrePx = Math.max(centrePx, cellLeft - overlap * modelPx + BODY_LEFT_ARM * modelPx);
      camX = -(centrePx - size.width / 2) * (visibleW / size.width);
      camY = (visibleW / aspect) * ROW_SHIFT_Y;
    } else {
      const cellH = Math.max(1, cellRect.height);
      visibleW = Math.max(
        data.width / STACKED_W_OF_HERO,
        (data.height / STACKED_H_OF_CELL) * aspect * (size.height / cellH)
      );
      const worldPerPx = visibleW / size.width;
      camX = -(cellRect.left + cellRect.width / 2 + size.width * STACKED_SHIFT_X - (canvasRect.left + canvasRect.width / 2)) * worldPerPx;
      camY = (cellRect.top + cellRect.height / 2 - (canvasRect.top + canvasRect.height / 2)) * worldPerPx;
    }

    const distance = visibleW / aspect / (2 * tanHalf);
    // eslint-disable-next-line react-hooks/immutability -- The R3F camera is a Three.js object that is placed imperatively; moving it is what the fit is for.
    cam.fov = CAMERA_FOV;
    cam.near = Math.max(0.1, distance - 6);
    cam.far = distance + 60;
    cam.position.set(camX, camY, distance);
    cam.lookAt(camX, camY, 0);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    // ── Dot count ────────────────────────────────────────────────────────────
    // Solve, once, for the density factor that puts the wanted number of dots on
    // screen in the start view: the same test the shader runs, on the CPU.
    const target = isPhone ? DOTS_PHONE : DOTS_DESKTOP;
    if (matchedDots.current !== target) {
      matchedDots.current = target;
      const e = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(HOME_PITCH, HOME_YAW, 0, "YXZ")).elements;
      const L = LIGHT_REST; // the resting light, wherever the lamp is right now
      const hc = data.headCentre;
      const bk = data.beak;
      const base: number[] = [];
      const rnd: number[] = [];
      let birdCount = 0;
      for (let i = 0; i < data.count; i++) {
        if (data.kind[i] !== 0) continue;
        birdCount++;
        const x = data.pos[i * 3], y = data.pos[i * 3 + 1], z = data.pos[i * 3 + 2];
        const a = data.nrm[i * 3], b = data.nrm[i * 3 + 1], c = data.nrm[i * 3 + 2];
        const wx = e[0] * x + e[4] * y + e[8] * z, wy = e[1] * x + e[5] * y + e[9] * z, wz = e[2] * x + e[6] * y + e[10] * z;
        const nx = e[0] * a + e[4] * b + e[8] * c, ny = e[1] * a + e[5] * b + e[9] * c, nz = e[2] * a + e[6] * b + e[10] * c;
        const vx = camX - wx, vy = camY - wy, vz = distance - wz;
        const facing = (nx * vx + ny * vy + nz * vz) / Math.hypot(vx, vy, vz);
        if (facing < 0.04) continue;
        const shade = 1 - ((nx * L.x + ny * L.y + nz * L.z) * 0.5 + 0.5);
        const beak = THREE.MathUtils.smoothstep((x - hc.x) * bk.x + (y - hc.y) * bk.y + (z - hc.z) * bk.z, 0.035, 0.07);
        base.push(0.27 + 0.74 * Math.pow(shade, 1.15) + 0.45 * Math.pow(1 - data.tone[i], 2) + 0.55 * Math.pow(1 - Math.abs(facing), 4) + 0.45 * beak);
        rnd.push(data.seed[i * 4]);
      }
      const drawn = (keep: number) => { let n = 0; for (let i = 0; i < base.length; i++) if (rnd[i] < base[i] * keep - 0.035) n++; return n; };
      let lo = 0.02, hi = 4;
      for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (drawn(mid) < target) lo = mid; else hi = mid; }
      // eslint-disable-next-line react-hooks/immutability -- Shader uniforms are GPU inputs Three.js reads on draw; writing them in place is how they are updated.
      uniforms.uKeep.value = hi;
      uniforms.uCloud.value = Math.min(1, target / Math.max(1, birdCount));
    }
    invalidate();
  }, [camera, gl, size.width, size.height, isRowLayout, fitTick, cellRef, data, uniforms, isPhone, invalidate]);

  // ── Render budget ──────────────────────────────────────────────────────────
  // The Canvas renders on demand. The frame loop below asks for the next frame
  // only while the hero is on screen and something can move: always, while
  // motion is allowed (assembly, idle sway, cursor); under reduced motion only
  // until uScroll has caught up with the page or a drag has come to rest.
  const inViewRef = useRef(true);
  useEffect(() => {
    const canvas = gl.domElement;
    const io = new IntersectionObserver(([entry]) => {
      inViewRef.current = entry.isIntersecting;
      if (entry.isIntersecting) invalidate();
    });
    io.observe(canvas);
    // Scrolling moves uScroll's target; a second frame lands after the page's
    // own scroll handler has written scrollRef, whichever runs first.
    const wake = () => { if (inViewRef.current) invalidate(2); };
    window.addEventListener("scroll", wake, { passive: true });
    document.addEventListener("visibilitychange", wake);
    return () => {
      io.disconnect();
      window.removeEventListener("scroll", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [gl, invalidate]);

  // ── Pointer ────────────────────────────────────────────────────────────────
  // The canvas is transparent to the pointer (it covers the hero's controls),
  // so the bird listens elsewhere: the cursor's position on the window, and
  // drags on its own grid cell, which is the empty box beside the copy. The
  // bird stays where it is turned to: it never swings back on its own (the
  // idle sway turns about wherever it was left).
  const pointer = useRef({ x: 0, y: 0 });
  const turn = useRef({
    yaw: HOME_YAW, pitch: HOME_PITCH, addYaw: 0, addPitch: 0, spinYaw: 0, spinPitch: 0,
    dragging: false, lastX: 0, lastY: 0,
    downX: 0, downY: 0, downAt: 0, touchedAt: -1e9, ruffle: false,
    swayAmp: 0, swayPhase: 0, swayYaw: 0,
    leanYaw: 0, leanPitch: 0,
  });
  // The gesture in hand, if any; seconds until the next (set on the first frame); the pace of the ruffle wave
  const gesture = useRef({ name: null as null | "puff" | "rouse", last: null as null | "puff" | "rouse", at: 0, next: -1, wavePace: 1 });
  // Whether a mouse is over the hero, as its own moves report it. The section's
  // enter and leave (isHoveringRef) say the same, but only once the cursor has
  // crossed the section's edge: one that was over the hero from the start could
  // move about with nothing reacting to it. Either is enough.
  const mouseOver = useRef(false);
  useEffect(() => {
    const canvas = gl.domElement;
    const cell = cellRef.current;
    const t = turn.current;

    const track = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      if (r.width && r.height) {
        pointer.current.x = ((e.clientX - r.left) / r.width) * 2 - 1;
        pointer.current.y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      }
      // The canvas covers the hero, so a mouse inside it is a mouse over the hero
      if (e.pointerType === "mouse") {
        mouseOver.current = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      }
    };
    const onGone = () => { mouseOver.current = false; };
    const onMove = (e: PointerEvent) => {
      track(e);
      if (t.dragging) {
        const dx = e.clientX - t.lastX, dy = e.clientY - t.lastY;
        t.lastX = e.clientX; t.lastY = e.clientY;
        t.addYaw += dx * DRAG_YAW; t.addPitch += dy * DRAG_PITCH;
        t.spinYaw = dx * DRAG_YAW; t.spinPitch = dy * DRAG_PITCH;
        invalidate();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      track(e); // a finger lands without a move before it
      t.dragging = true; t.lastX = e.clientX; t.lastY = e.clientY; t.spinYaw = 0; t.spinPitch = 0;
      t.downX = e.clientX; t.downY = e.clientY; t.downAt = performance.now();
      // The sway so far becomes part of the turn, so nothing jumps
      t.yaw += t.swayYaw; t.swayAmp = 0; t.swayPhase = 0; t.swayYaw = 0;
      cell?.setPointerCapture(e.pointerId);
      if (cell) cell.style.cursor = "grabbing";
    };
    const onUp = (e: PointerEvent) => {
      if (!t.dragging) return;
      const now = performance.now();
      if (e.type === "pointerup" && Math.hypot(e.clientX - t.downX, e.clientY - t.downY) < CLICK_MAX_PX && now - t.downAt < CLICK_MAX_MS) t.ruffle = true;
      t.dragging = false;
      t.touchedAt = now;
      if (cell) cell.style.cursor = "grab";
      invalidate();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    document.documentElement.addEventListener("mouseleave", onGone); // the cursor has left the window
    if (cell) {
      cell.addEventListener("pointerdown", onDown);
      cell.style.cursor = "grab";
      // A finger moving sideways turns the bird; moving up or down still scrolls the page
      cell.style.touchAction = "pan-y";
    }
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.documentElement.removeEventListener("mouseleave", onGone);
      if (cell) {
        cell.removeEventListener("pointerdown", onDown);
        cell.style.cursor = "";
        cell.style.touchAction = "";
      }
    };
  }, [gl, cellRef, invalidate]);

  // ── Frame ──────────────────────────────────────────────────────────────────
  const assemblyDelay = useRef<number | null>(null); // computed on first frame
  const scratch = useMemo(() => ({
    raycaster: new THREE.Raycaster(),
    ndc: new THREE.Vector2(),
    inverse: new THREE.Matrix4(),
    headWorld: new THREE.Vector3(),
    forward: new THREE.Vector3(),
    target: new THREE.Vector3(),
    qNow: new THREE.Quaternion(),
    qGoal: new THREE.Quaternion(),
    qFull: new THREE.Quaternion(),
    qRest: new THREE.Quaternion(),
    origin: new THREE.Vector3(),
    centre: new THREE.Vector3(),
    lastPointer: new THREE.Vector2(),
    lightGoal: new THREE.Vector3(),
  }), []);

  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.05); // cap — prevents spike after tab switch
    const group = groupRef.current;
    if (!group) return;
    const u = uniforms;
    const s = scratch;
    const t = turn.current;
    const over = isHoveringRef.current || mouseOver.current;

    const scrollGoal = isRowLayout
      ? scrollRef.current
      : Math.min(1, window.scrollY / (window.innerHeight * STACKED_EXPLODE_SCREENS));
    // eslint-disable-next-line react-hooks/immutability -- Per-frame shader uniform updates inside the R3F frame loop; Three.js reads them on draw.
    u.uScroll.value += (scrollGoal - u.uScroll.value) * 0.14;
    // Still easing towards the page's scroll position (see "Render budget").
    const settling = Math.abs(scrollGoal - u.uScroll.value) > 0.0005;
    // Skip the draw entirely once the bird has fully exploded/faded on scroll
    group.visible = u.uScroll.value < 0.99;

    // Turn: what the drag asked for since the last frame, then the spin it was
    // let go with, dying away
    t.yaw += t.addYaw;
    t.pitch += t.addPitch;
    t.addYaw = 0; t.addPitch = 0;
    if (!t.dragging) {
      t.yaw += t.spinYaw;
      t.pitch += t.spinPitch;
      t.spinYaw *= 0.94; t.spinPitch *= 0.9;
      if (Math.abs(t.spinYaw) < 1e-4) t.spinYaw = 0;
      if (Math.abs(t.spinPitch) < 1e-4) t.spinPitch = 0;
    }
    t.pitch = THREE.MathUtils.clamp(t.pitch, PITCH_MIN, PITCH_MAX);
    const turning = t.dragging || t.spinYaw !== 0 || t.spinPitch !== 0;

    // Idle sway, about wherever the bird was left (none under reduced motion)
    const resting = !reducedMotion.current && !turning && performance.now() - t.touchedAt > SWAY_WAIT_MS;
    t.swayAmp += ((resting ? 1 : 0) - t.swayAmp) * (1 - Math.exp(-dt * 0.9));
    if (resting) t.swayPhase += (dt * Math.PI * 2) / SWAY_PERIOD;
    t.swayYaw = t.swayAmp * SWAY * Math.sin(t.swayPhase);

    // Lean: towards the cursor, measured from the bird's own place on screen
    // (as of the last frame). Not under reduced motion, and not without a
    // cursor over the hero (so never on touch). While the bird is held, by a
    // click or a drag, the lean stays as it is: folding it into the turn
    // instead made every click leave the bird a few degrees further round.
    const leaning = !reducedMotion.current && over;
    if (!t.dragging) {
      const leanX = leaning ? THREE.MathUtils.clamp((pointer.current.x - s.centre.x) * 1.1, -1, 1) : 0;
      const leanY = leaning ? THREE.MathUtils.clamp((pointer.current.y - s.centre.y) * 1.1, -1, 1) : 0;
      const leanStep = 1 - Math.exp(-dt * LEAN_FOLLOW);
      t.leanYaw += (leanX * LEAN_YAW - t.leanYaw) * leanStep;
      t.leanPitch += (-leanY * LEAN_PITCH - t.leanPitch) * leanStep;
    }

    group.rotation.set(t.pitch + t.leanPitch, t.yaw + t.swayYaw + t.leanYaw, 0, "YXZ");
    group.updateMatrixWorld();
    s.centre.set(0, 0, 0).applyMatrix4(group.matrixWorld).project(state.camera);

    if (reducedMotion.current) {
      // static assembled state: only a drag or the scroll fade asks for frames
      t.ruffle = false;
      if ((settling || turning) && inViewRef.current) invalidate();
      return;
    }

    u.uTime.value += dt;

    if (assemblyDelay.current === null) {
      // On a hard load the preloader still covers the screen — hold the
      // assembly until it starts lifting; on soft navigation start at once
      assemblyDelay.current = Math.max(0, (PRELOADER_MS - performance.now()) / 1000);
    }
    if (assemblyDelay.current > 0) {
      assemblyDelay.current -= dt;
    } else if (u.uAssembly.value < 1) {
      u.uAssembly.value = Math.min(1, u.uAssembly.value + dt / ASSEMBLY_DURATION);
    }

    const hovering = over && !t.dragging;
    u.uHover.value += ((hovering ? 1 : 0) - u.uHover.value) * 0.1;

    // The cursor as a ray in the bird's own space, for the repel
    s.inverse.copy(group.matrixWorld).invert();
    s.ndc.set(pointer.current.x, pointer.current.y);
    s.raycaster.setFromCamera(s.ndc, state.camera);
    u.uRayO.value.copy(s.raycaster.ray.origin).applyMatrix4(s.inverse);
    u.uRayD.value.copy(s.raycaster.ray.direction).transformDirection(s.inverse);

    // Stroke: how fast the cursor is moving, in screen heights a second
    const aspectNow = (state.camera as THREE.PerspectiveCamera).aspect;
    const speed = Math.hypot((pointer.current.x - s.lastPointer.x) * aspectNow, pointer.current.y - s.lastPointer.y) / Math.max(dt, 1e-3);
    s.lastPointer.set(pointer.current.x, pointer.current.y);
    const stroke = hovering ? Math.min(1, speed / STROKE_FULL_SPEED) : 0;
    u.uStroke.value += (stroke - u.uStroke.value) * (1 - Math.exp(-dt * (stroke > u.uStroke.value ? STROKE_RISE : STROKE_FALL)));

    // Gestures: one at a time, never while the bird is being turned, is still
    // gathering, or the page is scrolling it apart (and never under reduced
    // motion: this point is not reached then)
    const gs = gesture.current;
    let shiver = 0, puff = 0;
    if (gs.next < 0) gs.next = between(GESTURE_FIRST_S);
    if (gs.name === "puff") {
      gs.at += dt;
      if (gs.at >= PUFF.duration) gs.name = null;
      else puff = THREE.MathUtils.smoothstep(gs.at, 0, PUFF.rise) - THREE.MathUtils.smoothstep(gs.at, PUFF.holdUntil, PUFF.duration);
    } else if (gs.name === "rouse") {
      gs.at += dt;
      if (gs.at >= ROUSE.duration) gs.name = null;
      else {
        const swell = pulse(gs.at / ROUSE.duration);
        shiver = ROUSE.shiver * Math.sin(2 * Math.PI * ROUSE.shiverHz * gs.at) * swell;
        puff = ROUSE.puff * swell;
      }
    } else if (u.uAssembly.value >= 1 && !turning && u.uScroll.value < 0.002) {
      gs.next -= dt;
      if (gs.next <= 0) {
        // the first is a toss-up, after that they take turns
        gs.name = gs.last === "puff" ? "rouse" : gs.last === "rouse" ? "puff" : Math.random() < 0.5 ? "puff" : "rouse";
        gs.last = gs.name;
        gs.at = 0;
        gs.next = between(GESTURE_GAP_S);
        if (gs.name === "rouse") {
          // its wave starts in the middle of the body and spreads along it
          u.uRuffleO.value.copy(data.bodyCentre);
          u.uRuffleD.value.set(0, 0, 1);
          u.uRuffleT.value = 0;
          u.uRuffleBody.value = 1;
          gs.wavePace = ROUSE.wavePace;
        }
      }
    }
    u.uShiver.value = shiver;
    u.uPuff.value = puff;

    // Ruffle: the wave starts on the ray the click was made on
    if (t.ruffle) {
      t.ruffle = false;
      u.uRuffleO.value.copy(u.uRayO.value);
      u.uRuffleD.value.copy(u.uRayD.value);
      u.uRuffleT.value = 0;
      u.uRuffleBody.value = 0;
      gs.wavePace = 1;
    } else {
      u.uRuffleT.value += dt * gs.wavePace;
    }

    // Lamp: the light leans towards the cursor, measured from the bird's centre
    // on screen; with the cursor away it goes back to its resting place
    s.lightGoal.copy(LIGHT_REST);
    if (over) {
      s.origin.set(0, 0, 0).applyMatrix4(group.matrixWorld).project(state.camera);
      const aspect = (state.camera as THREE.PerspectiveCamera).aspect;
      s.lightGoal
        .set((pointer.current.x - s.origin.x) * aspect * LIGHT_REACH, (pointer.current.y - s.origin.y) * LIGHT_REACH, 0)
        .clampLength(0, 1).setZ(LIGHT_FRONT).normalize();
    }
    u.uLight.value.lerp(s.lightGoal, 1 - Math.exp(-dt * LIGHT_FOLLOW)).normalize();

    // Head: looks at the cursor while it is over the hero, otherwise takes a
    // slow look around. The target is a point on a plane a little in front of
    // the bird, so the head turns towards the viewer as well as sideways.
    const time = state.clock.getElapsedTime();
    if (!hovering) {
      s.ndc.set(-0.55 + 0.3 * Math.sin(time * 0.21), 0.1 + 0.28 * Math.sin(time * 0.13 + 1));
      s.raycaster.setFromCamera(s.ndc, state.camera);
    }
    s.headWorld.copy(data.headCentre).applyMatrix4(group.matrixWorld);
    state.camera.getWorldDirection(s.forward);
    const reach = (state.camera.position.distanceTo(s.headWorld) - 0.3) / Math.max(0.2, s.raycaster.ray.direction.dot(s.forward));
    s.target.copy(s.raycaster.ray.origin).addScaledVector(s.raycaster.ray.direction, reach)
      .applyMatrix4(s.inverse).sub(data.headCentre).normalize();
    s.qFull.setFromUnitVectors(data.beak, s.target);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(s.qFull.w)));
    s.qGoal.slerpQuaternions(s.qRest, s.qFull, 0.9 * Math.min(1, HEAD_MAX_TURN / Math.max(angle, 1e-4)));
    s.qNow.slerp(s.qGoal, 1 - Math.exp(-dt * HEAD_FOLLOW));
    const half = Math.sqrt(Math.max(1e-8, 1 - s.qNow.w * s.qNow.w));
    const headAngle = 2 * Math.acos(THREE.MathUtils.clamp(s.qNow.w, -1, 1));
    u.uHeadAngle.value = headAngle > Math.PI ? headAngle - 2 * Math.PI : headAngle;
    if (half > 1e-4) u.uHeadAxis.value.set(s.qNow.x / half, s.qNow.y / half, s.qNow.z / half);

    // Keep animating while the hero is on screen; the IntersectionObserver and
    // the scroll listener wake the loop again when it comes back.
    if (inViewRef.current) invalidate();
  });

  return (
    <group ref={groupRef}>
      <mesh geometry={occluderGeometry} renderOrder={-1} frustumCulled={false}>
        <shaderMaterial
          vertexShader={occluderVertexShader}
          fragmentShader={occluderFragmentShader}
          uniforms={uniforms}
          colorWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      <points geometry={pointsGeometry} frustumCulled={false}>
        <shaderMaterial vertexShader={vertexShader} fragmentShader={fragmentShader} uniforms={uniforms} transparent depthWrite={false} />
      </points>
    </group>
  );
}

/* ─── CROW SCENE — Canvas wrapper, lazy-loaded from page.tsx ────────────────── */

export function CrowScene({ cellRef, scrollRef, isHoveringRef }: {
  cellRef: { current: HTMLElement | null };
  scrollRef: { current: number };
  isHoveringRef: { current: boolean };
}) {
  return (
    <CrowSceneBoundary>
    <Suspense fallback={<div className="absolute inset-0 bg-[#F5F5F4]" />}>
      <Canvas
        // Draw only when asked: see "Render budget" in CrowBird.
        frameloop="demand"
        // The canvas covers the hero's controls, so it stays out of the
        // pointer's way entirely: the bird listens on the window and on its
        // own grid cell instead.
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
        camera={{ position: [0, 0, 5], fov: CAMERA_FOV }}
        dpr={[1, 2]}
        gl={{ alpha: true, antialias: false }}
      >
        <CrowBird cellRef={cellRef} scrollRef={scrollRef} isHoveringRef={isHoveringRef} />
      </Canvas>
    </Suspense>
    </CrowSceneBoundary>
  );
}

/**
 * Contains a scene failure to the scene. react-three-fiber re-throws WebGL
 * errors (no context, context creation refused, a shader that will not
 * compile) out of <Canvas>; without a boundary one missing GPU feature takes
 * the whole homepage down. On failure the bird is simply not drawn — the hero
 * copy never depended on it.
 */
class CrowSceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("[crow] Scene disabled:", error instanceof Error ? error.message : error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

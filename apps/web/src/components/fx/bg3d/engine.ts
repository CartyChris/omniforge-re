/**
 * Animated 3D app backgrounds (three.js). Loaded with a dynamic import only when a 3D background is chosen, so none of this (or
 * three.js) is in the main bundle.
 *
 * Renderer: WebGPU (three/webgpu's WebGPURenderer) when navigator.gpu exists and an adapter is obtained, else WebGL 2 (WebGLRenderer),
 * else `null` and the caller shows the CSS gradient instead. The canvas records which one ran in data-renderer and counts rendered
 * frames in data-frames. Device pixel ratio is capped at 1.5; the loop pauses while the tab is hidden; with `animate` false exactly one
 * still frame is drawn (and redrawn only when the size or colours change). dispose() frees geometry, materials, textures, the
 * renderer and (WebGL) the context, and removes the canvas.
 *
 * Colours: everything is drawn with the background colour and three palette colours (and mixtures of them), never brighter or darker,
 * so what the scrim in front of the canvas may let through can be bounded (see lib/backgrounds safeReveal). No additive blending.
 */
import {
  BoxGeometry, CircleGeometry, Color, DataTexture, DoubleSide, Group, IcosahedronGeometry, InstancedMesh, LinearFilter, Mesh, MeshBasicMaterial,
  Object3D, OctahedronGeometry, PerspectiveCamera, PlaneGeometry, RGBAFormat, RingGeometry, Scene, Shape, ShapeGeometry, ShaderMaterial, Vector3, WebGLRenderer,
  BufferAttribute, type Material,
} from "three";
import type { ThreeKind } from "@/lib/backgrounds";

export interface BgPalette { bg: string; colors: [string, string, string] }
export interface StartOptions { kind: ThreeKind; palette: BgPalette; animate: boolean; /** false skips WebGPU (tests, or a caller that already saw it fail) */ allowWebGPU?: boolean }
export interface BgEngine { renderer: "webgpu" | "webgl"; canvas: HTMLCanvasElement; setPalette(p: BgPalette): void; setAnimate(a: boolean): void; dispose(): void }

export const DPR_MAX = 1.5;
/** Scene time used for still frames (reduced motion / motion off): a pose that reads well. */
const STILL_T = 14;

interface RendererLike { setPixelRatio(n: number): void; setSize(w: number, h: number, updateStyle?: boolean): void; setClearColor(c: Color, a?: number): void; render(s: Scene, c: PerspectiveCamera): unknown; dispose(): void }
interface SceneDef { scene: Scene; camera: PerspectiveCamera; update(t: number): void; setPalette(p: BgPalette): void; dispose(): void }
type Tsl = typeof import("three/tsl");
type Nodes = typeof import("three/webgpu");
interface Ctx { webgpu: boolean; tsl?: Tsl; nodes?: Nodes }

const newCanvas = (host: HTMLElement) => { const c = document.createElement("canvas"); c.setAttribute("aria-hidden", "true"); c.dataset.frames = "0"; host.appendChild(c); return c; };
function hasWebGL2(): boolean {
  try { const gl = document.createElement("canvas").getContext("webgl2"); gl?.getExtension("WEBGL_lose_context")?.loseContext(); return !!gl; } catch { return false; }
}

/**
 * three.js's WebGPU backend pops a GPU error scope after creating each render pipeline and does not handle that promise rejecting.
 * Some Chromium builds reject it with "Instance dropped in popErrorScope" although the pipeline was created and renders (seen with
 * Chrome 153 + SwiftShader; a bare three.js WebGPU page shows the same), and a renderer disposed while pipelines are pending does the
 * same. While a WebGPU background is alive (and for a few seconds after), exactly that rejection is marked handled, in the capture
 * phase so it never reaches the app's error log. Every other rejection passes through untouched.
 */
let guardHolders = 0;
const popScopeGuard = (e: PromiseRejectionEvent) => {
  const r = e.reason as { name?: string; message?: string } | undefined;
  if (r?.name === "OperationError" && /popErrorScope/.test(r.message ?? "")) { e.preventDefault(); e.stopImmediatePropagation(); }
};
function holdPopScopeGuard(): () => void {
  if (guardHolders++ === 0) window.addEventListener("unhandledrejection", popScopeGuard, { capture: true });
  let held = true;
  return () => { if (!held) return; held = false; setTimeout(() => { if (--guardHolders === 0) window.removeEventListener("unhandledrejection", popScopeGuard, { capture: true }); }, 5000); };
}

async function webgpuRenderer(host: HTMLElement): Promise<{ r: RendererLike; canvas: HTMLCanvasElement; tsl: Tsl; nodes: Nodes; release: () => void } | null> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return null;
  try { if (!(await gpu.requestAdapter())) return null; } catch { return null; }
  const [nodes, tsl] = await Promise.all([import("three/webgpu"), import("three/tsl")]);
  const canvas = newCanvas(host); const release = holdPopScopeGuard();
  const r = new nodes.WebGPURenderer({ canvas, antialias: true, powerPreference: "low-power" });
  try {
    await r.init();
    if (!(r.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) throw new Error("not WebGPU"); // it fell back to its own WebGL backend
    return { r: r as unknown as RendererLike, canvas, tsl, nodes, release };
  } catch { r.dispose(); canvas.remove(); release(); return null; }
}

export async function startBackground(host: HTMLElement, opts: StartOptions): Promise<BgEngine | null> {
  let kind: "webgpu" | "webgl"; let r: RendererLike; let canvas: HTMLCanvasElement; let ctx: Ctx; let release = () => {};
  const gpu = opts.allowWebGPU === false ? null : await webgpuRenderer(host);
  if (gpu) { kind = "webgpu"; r = gpu.r; canvas = gpu.canvas; ctx = { webgpu: true, tsl: gpu.tsl, nodes: gpu.nodes }; release = gpu.release; }
  else {
    if (!hasWebGL2()) return null;
    canvas = newCanvas(host);
    try { r = new WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" }); } catch { canvas.remove(); return null; }
    kind = "webgl"; ctx = { webgpu: false };
  }
  canvas.dataset.renderer = kind;

  const def = SCENES[opts.kind](ctx);
  let palette = opts.palette; let animate = opts.animate; let disposed = false;
  const bg = new Color();
  const applyPalette = () => { bg.set(palette.bg); r.setClearColor(bg, 1); def.setPalette(palette); };
  applyPalette();

  let t = STILL_T, last = 0, raf = 0, frames = 0;
  const draw = () => { def.update(t); r.render(def.scene, def.camera); frames++; canvas.dataset.frames = String(frames); };
  const loop = (now: number) => {
    if (disposed || !animate || document.hidden) { raf = 0; return; }
    t += Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now; draw();
    raf = requestAnimationFrame(loop);
  };
  const stop = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };
  const start = () => { if (disposed || raf) return; if (!animate) { t = STILL_T; draw(); return; } if (document.hidden) return; last = performance.now(); raf = requestAnimationFrame(loop); };
  const resize = () => {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, DPR_MAX)); r.setSize(w, h, false);
    def.camera.aspect = w / h; def.camera.updateProjectionMatrix();
    if (!animate && !disposed) draw();
  };
  const onVisibility = () => { if (document.hidden) stop(); else if (animate) start(); };
  const ro = new ResizeObserver(resize);
  resize(); ro.observe(host); document.addEventListener("visibilitychange", onVisibility);
  start();

  return {
    renderer: kind, canvas,
    setPalette(p) { palette = p; applyPalette(); if (!animate) draw(); },
    setAnimate(a) { if (a === animate) return; animate = a; stop(); start(); },
    dispose() {
      if (disposed) return; disposed = true; stop(); ro.disconnect(); document.removeEventListener("visibilitychange", onVisibility);
      def.dispose(); r.dispose();
      if (kind === "webgl") (r as unknown as WebGLRenderer).getContext().getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove(); release();
    },
  };
}

/* ------------------------------------------------------------------ scenes ------------------------------------------------------------------ */

const SCENES: Record<ThreeKind, (ctx: Ctx) => SceneDef> = { aurora, particles, starfield, waves, galaxy, clouds, beach, mountains, cyber };

/** Dispose every geometry, material and texture under a scene. */
function disposeScene(scene: Scene) {
  scene.traverse((o) => {
    const m = o as Mesh; m.geometry?.dispose();
    const mats = (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as Material[];
    for (const mat of mats) { for (const v of Object.values(mat)) if (v && typeof v === "object" && (v as { isTexture?: boolean }).isTexture) (v as { dispose(): void }).dispose(); mat.dispose(); }
    if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
  });
}
/** Deterministic pseudo-random numbers (so every load and every still frame looks the same). */
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** Aurora: three translucent curtains whose shape and position drift; the curtain's fade and rays come from an alpha map. */
function aurora(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 100);
  camera.position.set(0, -0.5, 12); camera.lookAt(0, 1.5, 0);
  const W = 256, H = 64, data = new Uint8Array(W * H * 4); const rand = rng(7);
  const rays = Array.from({ length: W }, () => 0.55 + 0.45 * rand());
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = y / (H - 1), u = x / (W - 1);
    const ramp = Math.min(1, v / 0.12) * Math.pow(1 - v, 1.4); // sharp lower edge, long fade upward
    const ray = 0.5 + 0.5 * Math.sin(u * Math.PI * 2 * 11 + Math.sin(u * Math.PI * 2 * 3) * 2.2);
    const a = Math.round(255 * Math.min(1, ramp * (0.35 + 0.65 * ray) * rays[x]! * 1.15));
    data.set([a, a, a, 255], (y * W + x) * 4);
  }
  const tex = new DataTexture(data, W, H, RGBAFormat); tex.magFilter = LinearFilter; tex.minFilter = LinearFilter; tex.needsUpdate = true;
  const ribbons = [0, 1, 2].map((i) => {
    const g = new PlaneGeometry(36, 7, 180, 1); const m = new MeshBasicMaterial({ transparent: true, opacity: 0.9, alphaMap: tex, side: DoubleSide, depthWrite: false });
    const mesh = new Mesh(g, m); mesh.position.set(0, -1.2 + i * 1.3, -i * 2.8); mesh.frustumCulled = false; scene.add(mesh);
    return { g, m, base: Float32Array.from(g.getAttribute("position").array as Float32Array), phase: i * 1.7 };
  });
  return {
    scene, camera,
    update(t) {
      for (const rb of ribbons) {
        const pos = rb.g.getAttribute("position") as BufferAttribute; const a = pos.array as Float32Array;
        for (let k = 0; k < a.length; k += 3) {
          const x = rb.base[k]!, y0 = rb.base[k + 1]!, top = y0 > 0;
          const wave = Math.sin(x * 0.22 + t * 0.35 + rb.phase) * 1.1 + Math.sin(x * 0.07 - t * 0.21 + rb.phase * 2) * 1.6;
          a[k + 1] = y0 + wave * (top ? 1.25 : 1); a[k + 2] = Math.cos(x * 0.15 + t * 0.27 + rb.phase) * 2.2 + (top ? 0.9 : 0);
        }
        pos.needsUpdate = true;
      }
    },
    setPalette(p) { ribbons.forEach((rb, i) => rb.m.color.set(p.colors[i % 3]!)); },
    dispose() { disposeScene(scene); },
  };
}

/** Particles: a slowly turning cloud of small solids, each bobbing on its own phase. */
function particles(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(60, 1, 0.1, 100); camera.position.set(0, 0, 18);
  const N = 700, rand = rng(11), group = new Group(); scene.add(group);
  const mesh = new InstancedMesh(new IcosahedronGeometry(0.075, 0), new MeshBasicMaterial({ transparent: true, opacity: 0.95 }), N); group.add(mesh); mesh.frustumCulled = false;
  const seeds = Array.from({ length: N }, () => { const r = 4 + rand() * 12, a = rand() * Math.PI * 2, b = (rand() - 0.5) * Math.PI; return { x: Math.cos(a) * Math.cos(b) * r * 1.4, y: Math.sin(b) * r * 0.8, z: Math.sin(a) * Math.cos(b) * r, ph: rand() * 6.28, s: 0.5 + rand() * 1.3, mix: rand() * 0.55 }; });
  const dummy = new Object3D();
  return {
    scene, camera,
    update(t) {
      group.rotation.y = t * 0.035; group.rotation.x = Math.sin(t * 0.05) * 0.12;
      seeds.forEach((s, i) => { dummy.position.set(s.x + Math.sin(t * 0.2 + s.ph) * 0.45, s.y + Math.sin(t * 0.31 + s.ph * 1.3) * 0.55, s.z); dummy.rotation.set(t * 0.3 + s.ph, t * 0.2, 0); dummy.scale.setScalar(s.s); dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix); });
      mesh.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) { const bg = new Color(p.bg), c = new Color(); seeds.forEach((s, i) => { c.set(p.colors[i % 3]!).lerp(bg, s.mix); mesh.setColorAt(i, c); }); if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true; },
    dispose() { disposeScene(scene); },
  };
}

/** Starfield: flying forward through stars; each star's depth is a function of time, so a still frame is deterministic. */
function starfield(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(70, 1, 0.1, 200); camera.position.set(0, 0, 6);
  const N = 1400, DEPTH = 96, rand = rng(5);
  const mesh = new InstancedMesh(new OctahedronGeometry(0.05, 0), new MeshBasicMaterial({ transparent: true, opacity: 0.95 }), N); scene.add(mesh); mesh.frustumCulled = false;
  const stars = Array.from({ length: N }, () => { let x = 0, y = 0; do { x = (rand() - 0.5) * 56; y = (rand() - 0.5) * 34; } while (Math.abs(x) < 1.2 && Math.abs(y) < 1.2); return { x, y, z0: rand() * DEPTH, v: 2.5 + rand() * 4, mix: rand() * 0.6 }; });
  const dummy = new Object3D();
  return {
    scene, camera,
    update(t) {
      stars.forEach((s, i) => { const z = ((s.z0 + t * s.v) % DEPTH) - (DEPTH - 4); dummy.position.set(s.x, s.y, z); dummy.scale.set(1, 1, 1 + s.v * 1.6); dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix); });
      mesh.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) { const bg = new Color(p.bg), c = new Color(); stars.forEach((s, i) => { c.set(p.colors[i % 3]!).lerp(bg, s.mix); mesh.setColorAt(i, c); }); if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true; },
    dispose() { disposeScene(scene); },
  };
}

/* Waves: a plane displaced and shaded in its shader. The same height field is written twice: GLSL for WebGL, TSL for WebGPU. */
const WAVE_VERT = /* glsl */ `
uniform float uTime;
varying float vH; varying float vLight; varying float vDist;
void main() {
  vec3 p = position;
  float ax = p.x * 0.35 + uTime * 0.6, az = p.z * 0.28 - uTime * 0.45, axz = (p.x + p.z) * 0.18 + uTime * 0.3;
  float h = sin(ax) * 0.6 + sin(az) * 0.5 + sin(axz) * 0.4;
  float dx = cos(ax) * 0.21 + cos(axz) * 0.072, dz = cos(az) * 0.14 + cos(axz) * 0.072;
  vec3 n = normalize(vec3(-dx, 1.0, -dz));
  vLight = max(dot(n, normalize(vec3(-0.4, 0.8, 0.3))), 0.0);
  vH = h; p.y += h;
  vec4 mv = modelViewMatrix * vec4(p, 1.0); vDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const WAVE_FRAG = /* glsl */ `
uniform vec3 uBg; uniform vec3 uC1; uniform vec3 uC2; uniform vec3 uC3;
varying float vH; varying float vLight; varying float vDist;
void main() {
  float k = clamp((vH + 1.5) / 3.0, 0.0, 1.0);
  vec3 col = mix(uC3, uC1, smoothstep(0.2, 0.8, k));
  col = mix(col, uC2, smoothstep(0.75, 1.0, k) * 0.6);
  col = mix(uBg, col, 0.25 + 0.75 * smoothstep(0.62, 1.0, vLight));
  float f = vH * 2.4; float line = 1.0 - min(abs(fract(f - 0.5) - 0.5) / max(fwidth(f), 1e-4), 1.0);
  float fade = 1.0 - smoothstep(8.0, 46.0, vDist);
  col = mix(col, uC2, line * 0.8 * (1.0 - smoothstep(4.0, 30.0, vDist)));
  gl_FragColor = vec4(mix(uBg, col, fade * (0.4 + 0.6 * k)), 1.0);
}`;
const srgb = (hex: string, out: Vector3) => { const n = parseInt(hex.slice(1), 16); return out.set(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };

function waves(ctx: Ctx): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 120);
  camera.position.set(0, 5.5, 13); camera.lookAt(0, 0, -8);
  const geo = new PlaneGeometry(80, 80, 220, 220); geo.rotateX(-Math.PI / 2);
  let setTime: (t: number) => void; let setPalette: (p: BgPalette) => void; let material: Material;
  if (ctx.webgpu && ctx.tsl && ctx.nodes) {
    const { uniform, positionLocal, positionView, sin, cos, vec3, float, mix, smoothstep, clamp, varying, normalize, dot, max, min, abs, fract, fwidth } = ctx.tsl;
    const uT = uniform(0); const uBg = uniform(new Color()), uC1 = uniform(new Color()), uC2 = uniform(new Color()), uC3 = uniform(new Color());
    const p = positionLocal;
    const ax = p.x.mul(0.35).add(uT.mul(0.6)), az = p.z.mul(0.28).sub(uT.mul(0.45)), axz = p.x.add(p.z).mul(0.18).add(uT.mul(0.3));
    const h = sin(ax).mul(0.6).add(sin(az).mul(0.5)).add(sin(axz).mul(0.4));
    const dx = cos(ax).mul(0.21).add(cos(axz).mul(0.072)), dz = cos(az).mul(0.14).add(cos(axz).mul(0.072));
    const light = varying(max(dot(normalize(vec3(dx.negate(), 1, dz.negate())), normalize(vec3(-0.4, 0.8, 0.3))), 0));
    const vH = varying(h);
    const m = new ctx.nodes.MeshBasicNodeMaterial();
    m.positionNode = p.add(vec3(0, h, 0));
    const k = clamp(vH.add(1.5).div(3), 0, 1);
    const base = mix(mix(uC3, uC1, smoothstep(0.2, 0.8, k)), uC2, smoothstep(0.75, 1, k).mul(0.6));
    const lit = mix(uBg, base, float(0.25).add(smoothstep(0.62, 1, light).mul(0.75)));
    const f = vH.mul(2.4); const line = float(1).sub(min(abs(fract(f.sub(0.5)).sub(0.5)).div(max(fwidth(f), 1e-4)), 1));
    const dist = positionView.z.negate(); const fade = float(1).sub(smoothstep(8, 46, dist));
    const lined = mix(lit, uC2, line.mul(0.8).mul(float(1).sub(smoothstep(4, 30, dist))));
    m.colorNode = mix(uBg, lined, fade.mul(float(0.4).add(k.mul(0.6))));
    material = m;
    setTime = (t) => { uT.value = t; };
    setPalette = (pal) => { uBg.value.set(pal.bg); uC1.value.set(pal.colors[0]); uC2.value.set(pal.colors[1]); uC3.value.set(pal.colors[2]); };
  } else {
    const u = { uTime: { value: 0 }, uBg: { value: new Vector3() }, uC1: { value: new Vector3() }, uC2: { value: new Vector3() }, uC3: { value: new Vector3() } };
    material = new ShaderMaterial({ uniforms: u, vertexShader: WAVE_VERT, fragmentShader: WAVE_FRAG }); // outputs sRGB as given (no colour-space conversion)
    setTime = (t) => { u.uTime.value = t; };
    setPalette = (pal) => { srgb(pal.bg, u.uBg.value); srgb(pal.colors[0], u.uC1.value); srgb(pal.colors[1], u.uC2.value); srgb(pal.colors[2], u.uC3.value); };
  }
  const mesh = new Mesh(geo, material); mesh.frustumCulled = false; scene.add(mesh);
  return { scene, camera, update: (t) => setTime(t), setPalette: (p) => setPalette(p), dispose() { disposeScene(scene); } };
}

/* ------------------------------------------------------- scenes added in 1.8 ------------------------------------------------------- */
// All five use only basic (unlit) materials, instancing and small CPU-updated geometries, so they run the same on WebGPU and WebGL
// with no custom shaders, and they draw only bg, the three palette colours and mixtures of them (the scrim bound still holds).

const mixed = (p: BgPalette, i: number, toBg: number) => new Color(p.colors[i % 3]!).lerp(new Color(p.bg), toBg);

/** Galaxy: three spiral arms of stars turning at different speeds (inner faster), a bright core and a ringed planet. */
function galaxy(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 200);
  camera.position.set(0, 7.5, 15); camera.lookAt(0, -0.5, 0);
  const N = 1800, rand = rng(21), disk = new Group(); disk.rotation.z = 0.25; scene.add(disk);
  const mesh = new InstancedMesh(new OctahedronGeometry(0.05, 0), new MeshBasicMaterial({ transparent: true, opacity: 0.95 }), N); mesh.frustumCulled = false; disk.add(mesh);
  const stars = Array.from({ length: N }, (_, i) => {
    const arm = i % 3, r = 0.5 + Math.pow(rand(), 0.75) * 11.5;
    const g = (rand() + rand() + rand() - 1.5) * 0.55; // spread around the arm (roughly normal)
    return { arm, r, a0: (arm * Math.PI * 2) / 3 + r * 0.55 + g, y: (rand() + rand() - 1) * 0.5 * (1 - r / 13), s: 0.6 + rand() * 1.1, mix: rand() * 0.55 };
  });
  const core = new Mesh(new IcosahedronGeometry(0.75, 2), new MeshBasicMaterial({ transparent: true, opacity: 0.9 })); disk.add(core);
  const planet = new Group(); planet.position.set(-10, 4.2, -9); scene.add(planet);
  const ball = new Mesh(new IcosahedronGeometry(1.5, 3), new MeshBasicMaterial()); planet.add(ball);
  const ring = new Mesh(new RingGeometry(2.1, 3.3, 72), new MeshBasicMaterial({ side: DoubleSide, transparent: true, opacity: 0.7 })); ring.rotation.x = Math.PI / 2.4; planet.add(ring);
  const dummy = new Object3D();
  return {
    scene, camera,
    update(t) {
      stars.forEach((s, i) => { const a = s.a0 + t * (0.9 / (1.5 + s.r)); dummy.position.set(Math.cos(a) * s.r, s.y, Math.sin(a) * s.r); dummy.scale.setScalar(s.s); dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix); });
      mesh.instanceMatrix.needsUpdate = true;
      core.scale.setScalar(1 + Math.sin(t * 0.8) * 0.06);
      planet.rotation.y = t * 0.05; ring.rotation.z = t * 0.02; planet.position.y = 4.2 + Math.sin(t * 0.15) * 0.3;
    },
    setPalette(p) {
      stars.forEach((s, i) => mesh.setColorAt(i, mixed(p, s.arm, s.mix))); if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      (core.material as MeshBasicMaterial).color.copy(mixed(p, 1, 0)); (ball.material as MeshBasicMaterial).color.copy(mixed(p, 2, 0.35)); (ring.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0.2));
    },
    dispose() { disposeScene(scene); },
  };
}

/** Clouds: puffy clouds (clusters of squashed spheres) drifting past at different depths; far ones fade into the sky. */
function clouds(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 120); camera.position.set(0, 0, 14);
  const C = 26, P = 7, rand = rng(33), SPAN = 76;
  const mesh = new InstancedMesh(new IcosahedronGeometry(1, 2), new MeshBasicMaterial(), C * P); mesh.frustumCulled = false; scene.add(mesh);
  const cl = Array.from({ length: C }, (_, i) => {
    const z = -2 - rand() * 32;
    return { i, x0: (rand() - 0.5) * SPAN, y: -4 + rand() * 11, z, v: 0.25 + rand() * 0.45, ph: rand() * 6.28, haze: 0.2 + ((-z - 2) / 32) * 0.55,
      puffs: Array.from({ length: P }, (_, k) => ({ dx: (k - (P - 1) / 2) * (0.9 + rand() * 0.5), dy: (rand() - 0.3) * 0.9 * (1 - Math.abs(k - (P - 1) / 2) / P), s: 1 + rand() * 1.1, tone: rand() * 0.25 })) };
  });
  const dummy = new Object3D();
  return {
    scene, camera,
    update(t) {
      let n = 0;
      for (const c of cl) {
        const x = (((c.x0 + t * c.v + SPAN / 2) % SPAN) + SPAN) % SPAN - SPAN / 2, y = c.y + Math.sin(t * 0.2 + c.ph) * 0.25;
        for (const p of c.puffs) { dummy.position.set(x + p.dx, y + p.dy, c.z); dummy.scale.set(p.s * 1.25, p.s * 0.8, p.s); dummy.updateMatrix(); mesh.setMatrixAt(n++, dummy.matrix); }
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) { let n = 0; for (const c of cl) for (const q of c.puffs) mesh.setColorAt(n++, mixed(p, c.i % 2 === 0 ? 2 : 1, Math.min(0.9, c.haze + q.tone))); if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true; },
    dispose() { disposeScene(scene); },
  };
}

/** Beach: a rolling sea (crests lighter), foam that washes up and back on the sand, and a low sun with its stripes on the water. */
function beach(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 150); camera.position.set(0, 3.2, 14); camera.lookAt(0, 1.2, -20);
  const sea = new PlaneGeometry(110, 60, 110, 50); sea.rotateX(-Math.PI / 2); sea.translate(0, 0, -30);
  const base = Float32Array.from(sea.getAttribute("position").array as Float32Array);
  const cols = new Float32Array(base.length); sea.setAttribute("color", new BufferAttribute(cols, 3)); // wraps cols (Float32BufferAttribute would copy it, and writes to cols would never draw)
  const seaMesh = new Mesh(sea, new MeshBasicMaterial({ vertexColors: true })); seaMesh.frustumCulled = false; scene.add(seaMesh);
  const sand = new Mesh(new PlaneGeometry(110, 16), new MeshBasicMaterial()); sand.rotation.x = -Math.PI / 2; sand.position.set(0, -0.35, 8); scene.add(sand);
  const foamGeo = new PlaneGeometry(110, 1.4, 160, 1); foamGeo.rotateX(-Math.PI / 2); const foamBase = Float32Array.from(foamGeo.getAttribute("position").array as Float32Array);
  const foam = new Mesh(foamGeo, new MeshBasicMaterial({ transparent: true, opacity: 0.85 })); foam.frustumCulled = false; scene.add(foam);
  const sun = new Mesh(new CircleGeometry(4.2, 64), new MeshBasicMaterial()); sun.position.set(9, 6.5, -70); scene.add(sun);
  const glints = new InstancedMesh(new BoxGeometry(1, 0.02, 0.18), new MeshBasicMaterial({ transparent: true, opacity: 0.8 }), 14); glints.frustumCulled = false; scene.add(glints);
  const pal = { deep: new Color(), crest: new Color(), bg: new Color() }; const c = new Color(); const dummy = new Object3D();
  const height = (x: number, z: number, t: number) => Math.sin(x * 0.18 + t * 0.7) * 0.35 + Math.sin(z * 0.32 + t * 1.1) * 0.45 + Math.sin((x + z) * 0.11 - t * 0.5) * 0.3;
  return {
    scene, camera,
    update(t) {
      const pos = sea.getAttribute("position") as BufferAttribute; const a = pos.array as Float32Array;
      for (let k = 0; k < a.length; k += 3) {
        const x = base[k]!, z = base[k + 2]!, h = height(x, z, t); a[k + 1] = h;
        const far = Math.min(1, -z / 60); c.copy(pal.deep).lerp(pal.crest, Math.max(0, Math.min(1, (h + 0.6) / 1.6)) * 0.85).lerp(pal.bg, far * 0.7);
        cols[k] = c.r; cols[k + 1] = c.g; cols[k + 2] = c.b;
      }
      pos.needsUpdate = true; (sea.getAttribute("color") as BufferAttribute).needsUpdate = true;
      const wash = Math.sin(t * 0.45) * 1.4; const fp = foamGeo.getAttribute("position") as BufferAttribute; const fa = fp.array as Float32Array;
      for (let k = 0; k < fa.length; k += 3) { const x = foamBase[k]!; fa[k + 2] = foamBase[k + 2]! + 1.2 + wash + Math.sin(x * 0.35 + t * 0.9) * 0.35; fa[k + 1] = 0.05; }
      fp.needsUpdate = true;
      for (let i = 0; i < 14; i++) { const z = -60 + i * 3.6; dummy.position.set(9 + Math.sin(t * 1.3 + i * 1.7) * 0.6, 0.6, z); dummy.scale.set(2.6 - i * 0.12 + Math.sin(t * 2 + i) * 0.5, 1, 1); dummy.updateMatrix(); glints.setMatrixAt(i, dummy.matrix); }
      glints.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) {
      pal.deep.copy(mixed(p, 1, 0.25)); pal.crest.copy(mixed(p, 2, 0)); pal.bg.set(p.bg);
      (sand.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0.85)); (foam.material as MeshBasicMaterial).color.copy(mixed(p, 2, 0));
      (sun.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0)); (glints.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0.1));
    },
    dispose() { disposeScene(scene); },
  };
}

/** Mountains: five ridgelines, hazier with distance, under a moon; the view pans slowly so the layers slide past each other. */
function mountains(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(50, 1, 0.1, 220); camera.position.set(0, 2, 16);
  const rand = rng(44); const L = 5;
  const ridges = Array.from({ length: L }, (_, i) => {
    const ph = [rand() * 6.28, rand() * 6.28, rand() * 6.28], amp = 3.2 + i * 1.6, z = -8 - i * 14, w = 120 + i * 40;
    const shape = new Shape(); shape.moveTo(-w / 2, -30);
    for (let x = -w / 2; x <= w / 2; x += 1.25) {
      const n = Math.sin(x * 0.045 + ph[0]!) * 0.55 + Math.sin(x * 0.13 + ph[1]!) * 0.3 + Math.abs(Math.sin(x * 0.29 + ph[2]!)) * 0.25;
      shape.lineTo(x, -2.5 + i * 1.2 + n * amp);
    }
    shape.lineTo(w / 2, -30); shape.closePath();
    const mesh = new Mesh(new ShapeGeometry(shape), new MeshBasicMaterial()); mesh.position.z = z; scene.add(mesh);
    return { mesh, i };
  });
  const moon = new Mesh(new CircleGeometry(3.4, 64), new MeshBasicMaterial()); moon.position.set(-14, 14, -90); scene.add(moon);
  const mist = Array.from({ length: 4 }, (_, i) => { const m = new Mesh(new PlaneGeometry(160, 5), new MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false })); m.position.set(0, -1 + i * 2.2, -14 - i * 14); scene.add(m); return m; });
  return {
    scene, camera,
    update(t) {
      camera.position.x = Math.sin(t * 0.035) * 14; camera.position.y = 2 + Math.sin(t * 0.05) * 0.6; camera.lookAt(camera.position.x * 0.4, 2.5, -40);
      mist.forEach((m, i) => { m.position.x = Math.sin(t * 0.06 + i * 1.9) * 12; });
      moon.position.y = 14 + Math.sin(t * 0.02) * 1.5;
    },
    setPalette(p) {
      // far ridges take more of the background colour (aerial perspective); near ones are the strongest
      ridges.forEach((r) => (r.mesh.material as MeshBasicMaterial).color.copy(mixed(p, [1, 2, 0, 2, 1][r.i]!, 0.1 + r.i * 0.17)));
      (moon.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0)); mist.forEach((m) => (m.material as MeshBasicMaterial).color.copy(mixed(p, 2, 0.6)));
    },
    dispose() { disposeScene(scene); },
  };
}

/** Cyber: a neon grid floor rushing toward you, a striped sun on the horizon and a skyline of towers; a crystal turns overhead. */
function cyber(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(60, 1, 0.1, 200); camera.position.set(0, 2.4, 10); camera.lookAt(0, 3, -60);
  const DEPTH = 90, ROWS = 45, COLS = 41, rand = rng(55);
  const rows = new InstancedMesh(new BoxGeometry(90, 0.02, 0.07), new MeshBasicMaterial(), ROWS); rows.frustumCulled = false; scene.add(rows);
  const cols = new InstancedMesh(new BoxGeometry(0.05, 0.02, DEPTH + 20), new MeshBasicMaterial(), COLS); cols.frustumCulled = false; scene.add(cols);
  const dummy = new Object3D();
  for (let i = 0; i < COLS; i++) { dummy.position.set((i - (COLS - 1) / 2) * 2.2, 0, -DEPTH / 2 + 5); dummy.updateMatrix(); cols.setMatrixAt(i, dummy.matrix); }
  const sun = new Mesh(new CircleGeometry(13, 72), new MeshBasicMaterial()); sun.position.set(0, 9, -96); scene.add(sun);
  const slits = Array.from({ length: 7 }, () => { const m = new Mesh(new PlaneGeometry(30, 0.5), new MeshBasicMaterial()); m.position.z = -95.5; scene.add(m); return m; });
  const T = 70; const towers = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial(), T); towers.frustumCulled = false; scene.add(towers);
  const tw = Array.from({ length: T }, () => { const side = rand() < 0.5 ? -1 : 1; return { x: side * (7 + rand() * 40), z: -40 - rand() * 45, w: 1.5 + rand() * 3, h: 2 + Math.pow(rand(), 2) * 16, mix: 0.35 + rand() * 0.4 }; });
  tw.forEach((b, i) => { dummy.position.set(b.x, b.h / 2, b.z); dummy.scale.set(b.w, b.h, b.w); dummy.updateMatrix(); towers.setMatrixAt(i, dummy.matrix); });
  const gem = new Mesh(new OctahedronGeometry(1.1, 0), new MeshBasicMaterial({ transparent: true, opacity: 0.9 })); gem.position.set(0, 6.5, -18); scene.add(gem);
  const pal = { line: new Color(), bg: new Color() }; const c = new Color();
  return {
    scene, camera,
    update(t) {
      for (let i = 0; i < ROWS; i++) {
        const z = ((i * (DEPTH / ROWS) + t * 7) % DEPTH) - DEPTH + 8; dummy.position.set(0, 0, z); dummy.scale.set(1, 1, 1); dummy.updateMatrix(); rows.setMatrixAt(i, dummy.matrix);
        rows.setColorAt(i, c.copy(pal.line).lerp(pal.bg, Math.min(0.92, -z / DEPTH)));
      }
      rows.instanceMatrix.needsUpdate = true; if (rows.instanceColor) rows.instanceColor.needsUpdate = true;
      slits.forEach((m, i) => { const y = ((i * 1.6 - t * 0.6) % 11.2 + 11.2) % 11.2; m.position.y = 9 - y; m.scale.y = 0.4 + (y / 11.2) * 1.6; });
      gem.rotation.set(t * 0.4, t * 0.6, 0); gem.position.y = 6.5 + Math.sin(t * 0.9) * 0.4;
    },
    setPalette(p) {
      pal.line.copy(mixed(p, 0, 0)); pal.bg.set(p.bg);
      for (let i = 0; i < COLS; i++) cols.setColorAt(i, mixed(p, 0, 0.35)); if (cols.instanceColor) cols.instanceColor.needsUpdate = true;
      (sun.material as MeshBasicMaterial).color.copy(mixed(p, 2, 0)); slits.forEach((m) => (m.material as MeshBasicMaterial).color.set(p.bg));
      tw.forEach((b, i) => towers.setColorAt(i, mixed(p, 1, b.mix))); if (towers.instanceColor) towers.instanceColor.needsUpdate = true;
      (gem.material as MeshBasicMaterial).color.copy(mixed(p, 1, 0));
    },
    dispose() { disposeScene(scene); },
  };
}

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
  Color, DataTexture, DoubleSide, Group, IcosahedronGeometry, InstancedMesh, LinearFilter, Mesh, MeshBasicMaterial, Object3D, OctahedronGeometry,
  PerspectiveCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial, Vector3, WebGLRenderer, type BufferAttribute, type Material,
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

const SCENES: Record<ThreeKind, (ctx: Ctx) => SceneDef> = { aurora, particles, starfield, waves };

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

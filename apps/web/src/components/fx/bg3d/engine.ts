/**
 * Animated 3D app backgrounds (three.js). Loaded with a dynamic import only when a 3D background is chosen, so none of this (or
 * three.js) is in the main bundle.
 *
 * Renderer: WebGPU (three/webgpu's WebGPURenderer) when navigator.gpu exists and an adapter is obtained, else WebGL 2 (WebGLRenderer),
 * else `null` and the caller shows the CSS gradient instead. The canvas records which one ran in data-renderer and counts rendered
 * frames in data-frames. Pixel ratio, frame rate and resting are bounded by ./pace; the loop pauses while the tab is hidden; with
 * `animate` false exactly one still frame is drawn (and redrawn only when the size or colours change). dispose() frees geometry,
 * materials, textures, the renderer and (WebGL) the context, and removes the canvas.
 *
 * Colours: everything is drawn with the background colour and three palette colours (and mixtures of them), never brighter or darker,
 * so what the scrim in front of the canvas may let through can be bounded (see lib/backgrounds safeReveal). No additive blending.
 */
import {
  BoxGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DataTexture, DoubleSide, Euler, Group, IcosahedronGeometry, InstancedMesh, LinearFilter, Mesh, MeshBasicMaterial,
  Object3D, OctahedronGeometry, PerspectiveCamera, PlaneGeometry, RGBAFormat, RingGeometry, Scene, Shape, ShapeGeometry, ShaderMaterial, Vector3, WebGLRenderer,
  BufferAttribute, type BufferGeometry, type Material,
} from "three";
import type { ThreeKind } from "@/lib/backgrounds";
import { cycle, duneHeight, hash01, smooth01, wrap } from "./math";
import { BLUR_REST_MS, FPS_BLURRED, FPS_MAX, frameDue, pixelRatio, qualityGovernor } from "./pace";

export interface BgPalette { bg: string; colors: [string, string, string] }
export interface StartOptions { kind: ThreeKind; palette: BgPalette; animate: boolean; /** false skips WebGPU (tests, or a caller that already saw it fail) */ allowWebGPU?: boolean; /** the GPU took the context away: the caller should dispose and may start again */ onLost?: () => void }
export interface BgEngine { renderer: "webgpu" | "webgl"; canvas: HTMLCanvasElement; setPalette(p: BgPalette): void; setAnimate(a: boolean): void; dispose(): void }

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

  let def: SceneDef;
  try { def = SCENES[opts.kind](ctx); }
  catch (e) { // do not leave a canvas and a GPU context behind; a scene that fails on WebGPU may still work on WebGL
    r.dispose(); if (kind === "webgl") (r as unknown as WebGLRenderer).forceContextLoss(); canvas.remove(); release();
    if (kind === "webgpu") return startBackground(host, { ...opts, allowWebGPU: false });
    throw e;
  }
  let palette = opts.palette; let animate = opts.animate; let disposed = false;
  const bg = new Color();
  const applyPalette = () => { bg.set(palette.bg); r.setClearColor(bg, 1); def.setPalette(palette); };
  applyPalette();

  let t = STILL_T, last = 0, raf = 0, frames = 0, blurred = false, resting = false, restTimer = 0;
  const quality = qualityGovernor();
  const draw = () => { def.update(t); r.render(def.scene, def.camera); frames++; canvas.dataset.frames = String(frames); };
  const loop = (now: number) => {
    if (disposed || !animate || document.hidden || resting) { raf = 0; return; }
    const dt = now - last;
    if (frameDue(dt, blurred ? FPS_BLURRED : FPS_MAX)) {
      t += Math.min(0.1, Math.max(0, dt / 1000)); last = now; draw();
      if (!blurred && quality.frame(dt)) resize();
    }
    raf = requestAnimationFrame(loop);
  };
  const stop = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };
  const start = () => { if (disposed || raf) return; if (!animate) { t = STILL_T; draw(); return; } if (document.hidden || resting) return; last = performance.now(); raf = requestAnimationFrame(loop); };
  const resize = () => {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    r.setPixelRatio(pixelRatio(window.devicePixelRatio, w, h, quality.step)); r.setSize(w, h, false);
    def.camera.aspect = w / h; def.camera.updateProjectionMatrix();
    if (!disposed && !(animate && document.hidden)) draw(); // resizing clears the canvas, so draw now rather than flash empty until the next frame
  };
  const onVisibility = () => { if (document.hidden) stop(); else if (animate) start(); };
  // out of focus: slower at once, at rest after a minute; focus, or the pointer moving over the window, brings it back
  const onBlur = () => { blurred = true; clearTimeout(restTimer); restTimer = window.setTimeout(() => { resting = true; stop(); }, BLUR_REST_MS); };
  const onFocus = () => { blurred = false; clearTimeout(restTimer); if (resting) { resting = false; if (animate) start(); } };
  const onPointer = () => { if (blurred) { onFocus(); onBlur(); } };
  const onRestored = () => { if (!disposed) { applyPalette(); resize(); } }; // a restored context starts with a black clear colour
  const lost = () => { if (!disposed) opts.onLost?.(); };
  if (kind === "webgl") { canvas.addEventListener("webglcontextlost", lost); canvas.addEventListener("webglcontextrestored", onRestored); }
  else { const g = r as unknown as { onDeviceLost(info: unknown): void }; const log = g.onDeviceLost; g.onDeviceLost = (info) => { if (disposed) return; log.call(g, info); lost(); }; }
  window.addEventListener("blur", onBlur); window.addEventListener("focus", onFocus); window.addEventListener("pointermove", onPointer, { passive: true });
  const ro = new ResizeObserver(resize);
  resize(); ro.observe(host); document.addEventListener("visibilitychange", onVisibility);
  start();

  return {
    renderer: kind, canvas,
    setPalette(p) { palette = p; applyPalette(); if (!animate || resting) draw(); }, // a resting canvas is still on screen
    setAnimate(a) { if (a === animate) return; animate = a; stop(); start(); },
    dispose() {
      if (disposed) return; disposed = true; stop(); ro.disconnect(); document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(restTimer); window.removeEventListener("blur", onBlur); window.removeEventListener("focus", onFocus); window.removeEventListener("pointermove", onPointer);
      def.dispose(); r.dispose();
      if (kind === "webgl") (r as unknown as WebGLRenderer).getContext().getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove(); release();
    },
  };
}

/* ------------------------------------------------------------------ scenes ------------------------------------------------------------------ */

export const SCENES: Record<ThreeKind, (ctx: Ctx) => SceneDef> = { aurora, particles, starfield, waves, galaxy, clouds, beach, mountains, cyber, nebula, rain, underwater, dunes, snow, helix, lanterns, tunnel };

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

/* ----------------------------------------------- nebula, rain, underwater, dunes, snow, helix, lanterns, tunnel ----------------------------------------------- */
// The same rules as the 1.8 scenes: basic (unlit) materials, instancing and small CPU-updated geometries only. Every colour is bg, a
// palette colour or a mixture of them: vertex colours, instance colours, alpha maps and normal alpha blending all mix, none adds. Anything
// random comes from rng(seed) or hash01, and motion is a function of t, so a still frame is the same every time.

/** A mixture of two palette colours, then moved toward bg. */
const blend = (p: BgPalette, a: number, b: number, k: number, toBg: number) => new Color(p.colors[a % 3]!).lerp(new Color(p.colors[b % 3]!), k).lerp(new Color(p.bg), toBg);

/** True when the palette is lighter than bg (a dark theme). Light and shade then swap: on a light theme the lightest thing a scene can draw is bg. */
const darkBg = (p: BgPalette) => { const l = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; return l(new Color(p.bg)) < l(new Color(p.colors[0])); };

/** A greyscale alpha map (three.js reads an alphaMap's green channel) from f(u, v) in 0…1, v = 1 at the top. */
function alphaTexture(w: number, h: number, f: (u: number, v: number) => number): DataTexture {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const a = Math.round(255 * Math.max(0, Math.min(1, f(x / (w - 1), y / (h - 1))))); data.set([a, a, a, 255], (y * w + x) * 4); }
  const tex = new DataTexture(data, w, h, RGBAFormat); tex.magFilter = LinearFilter; tex.minFilter = LinearFilter; tex.needsUpdate = true;
  return tex;
}
/** A soft round dot: opaque in the middle, fading smoothly to nothing at the edge. */
const softDot = () => alphaTexture(64, 64, (u, v) => { const d = Math.min(1, Math.hypot(u - 0.5, v - 0.5) * 2); return (1 - d * d) ** 2; });

/** A backdrop plane whose vertex colours run from `bottom` (at y0) to `top` (from y0 + span up). Returns the recolouring function. */
function skyPlane(scene: Scene, w: number, h: number, y0: number, z: number, span: number) {
  const g = new PlaneGeometry(w, h, 1, 32); const pos = g.getAttribute("position") as BufferAttribute;
  const cols = new Float32Array(pos.count * 3); g.setAttribute("color", new BufferAttribute(cols, 3));
  const mesh = new Mesh(g, new MeshBasicMaterial({ vertexColors: true })); mesh.position.set(0, y0 + h / 2, z); scene.add(mesh);
  const c = new Color();
  return (bottom: Color, top: Color) => {
    for (let i = 0; i < pos.count; i++) { c.copy(bottom).lerp(top, smooth01((pos.getY(i) + h / 2) / span)); cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
    (g.getAttribute("color") as BufferAttribute).needsUpdate = true;
  };
}

/** Nebula: soft clouds of gas in three coloured arms swirling round a bright core (inner gas faster), dust lanes, arcs turning round the core, stars behind. */
function nebula(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 200);
  const rand = rng(61), tex = softDot(), tilt = new Euler(1.0, 0, 0.35), dummy = new Object3D(), v = new Vector3();
  const S = 420;
  const stars = new InstancedMesh(new OctahedronGeometry(0.09, 0), new MeshBasicMaterial(), S); stars.frustumCulled = false; scene.add(stars);
  const st = Array.from({ length: S }, () => ({ x: (rand() - 0.5) * 120, y: (rand() - 0.5) * 70, z: -25 - rand() * 40, ph: rand() * 6.28, mix: 0.1 + rand() * 0.6, c: Math.floor(rand() * 3) }));
  const BRIGHT = 210, DUST = 30, P = BRIGHT + DUST; // dust last, so it is drawn over the glow it darkens; few, large, soft puffs keep the overdraw modest
  const puffs = new InstancedMesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ transparent: true, opacity: 0.25, alphaMap: tex, depthWrite: false }), P); puffs.frustumCulled = false; scene.add(puffs);
  const ps = Array.from({ length: P }, (_, i) => {
    const dust = i >= BRIGHT, arm = i % 3, r = (dust ? 2.5 : 0.9) + Math.pow(rand(), 0.75) * (dust ? 8 : 11);
    return { dust, arm, r, a0: arm * 2.094 + r * 0.45 + (dust ? -0.45 : 0) + (rand() - 0.5) * (dust ? 0.4 : 1.0), y: (rand() - 0.5) * 2.4 * (1.15 - r / 13),
      s: (dust ? 1.1 + rand() * 1.4 : 1.4 + rand() * 2.6) * (0.7 + r / 8), ph: rand() * 6.28, k: rand() * 0.5, mix: dust ? 0.92 : 0.04 + rand() * 0.4 };
  });
  const core = new Mesh(new IcosahedronGeometry(0.55, 2), new MeshBasicMaterial()); scene.add(core);
  const glow = new Mesh(new PlaneGeometry(6.5, 6.5), new MeshBasicMaterial({ transparent: true, opacity: 0.6, alphaMap: tex, depthWrite: false })); glow.renderOrder = 2; scene.add(glow);
  const disk = new Group(); disk.rotation.copy(tilt); scene.add(disk);
  const arcs = [[1.3, 4.0, 0.9], [2.0, 3.2, -0.6], [2.9, 2.4, 0.4]].map(([r, len, speed], i) => {
    const pivot = new Group(); disk.add(pivot);
    const m = new Mesh(new RingGeometry(r!, r! + 0.07, 96, 1, 0, len!), new MeshBasicMaterial({ transparent: true, opacity: 0.85, side: DoubleSide, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.renderOrder = 3; pivot.add(m);
    return { pivot, m, speed: speed!, i };
  });
  return {
    scene, camera,
    update(t) {
      camera.position.set(Math.sin(t * 0.04) * 3, 1 + Math.cos(t * 0.03) * 1.2, 22); camera.lookAt(0, 0, 0);
      st.forEach((s, i) => { dummy.position.set(s.x, s.y, s.z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(0.7 + 0.45 * Math.sin(t * 1.4 + s.ph)); dummy.updateMatrix(); stars.setMatrixAt(i, dummy.matrix); });
      stars.instanceMatrix.needsUpdate = true;
      ps.forEach((q, i) => {
        const a = q.a0 + t * (0.55 / (1.5 + q.r));
        v.set(Math.cos(a) * q.r, q.y + Math.sin(t * 0.3 + q.ph) * 0.25, Math.sin(a) * q.r).applyEuler(tilt);
        dummy.position.copy(v); dummy.rotation.set(0, 0, q.ph); dummy.scale.setScalar(q.s * (1 + 0.08 * Math.sin(t * 0.4 + q.ph))); dummy.updateMatrix(); puffs.setMatrixAt(i, dummy.matrix);
      });
      puffs.instanceMatrix.needsUpdate = true;
      glow.quaternion.copy(camera.quaternion); glow.scale.setScalar(1 + Math.sin(t * 0.7) * 0.05);
      core.rotation.set(t * 0.3, t * 0.5, 0);
      for (const a of arcs) a.pivot.rotation.y = t * a.speed + a.i * 2;
    },
    setPalette(p) {
      st.forEach((s, i) => stars.setColorAt(i, mixed(p, s.c, s.mix))); if (stars.instanceColor) stars.instanceColor.needsUpdate = true;
      ps.forEach((q, i) => puffs.setColorAt(i, q.dust ? mixed(p, q.arm, q.mix) : blend(p, q.arm, q.arm + 1, q.k, q.mix))); if (puffs.instanceColor) puffs.instanceColor.needsUpdate = true;
      (core.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0)); (glow.material as MeshBasicMaterial).color.copy(blend(p, 0, 2, 0.3, 0.05));
      arcs.forEach((a) => (a.m.material as MeshBasicMaterial).color.copy(blend(p, 0, 1 + a.i, 0.4, 0.1)));
    },
    dispose() { disposeScene(scene); },
  };
}

/** Rain: streaks falling on a slant at every depth through layers of mist, rings spreading on the wet street, blurred lights far off smearing down it. */
function rain(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 160); camera.position.set(0, 2.4, 14); camera.lookAt(0, 2.2, -20);
  const rand = rng(71), tex = softDot(), dummy = new Object3D(), c = new Color();
  const pal = { ripple: new Color(), ground: new Color() };
  const ground = new Mesh(new PlaneGeometry(220, 110), new MeshBasicMaterial()); ground.rotation.x = -Math.PI / 2; ground.position.set(0, 0, -40); scene.add(ground);
  // mist: tall translucent sheets across the street; whatever is behind one shows through it hazier
  const panes = [-18, -32, -48].map((z) => { const m = new Mesh(new PlaneGeometry(300, 60), new MeshBasicMaterial({ transparent: true, opacity: 0.28, depthWrite: false })); m.position.set(0, 30, z); m.renderOrder = 1; scene.add(m); return m; });
  // distant lights and their long reflections on the wet ground
  const L = 28;
  const lights = new InstancedMesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ transparent: true, opacity: 0.9, alphaMap: tex, depthWrite: false }), L);
  const reflGeo = new PlaneGeometry(1, 1); reflGeo.rotateX(-Math.PI / 2);
  const refl = new InstancedMesh(reflGeo, new MeshBasicMaterial({ transparent: true, opacity: 0.55, alphaMap: tex, depthWrite: false }), L);
  for (const m of [refl, lights]) { m.frustumCulled = false; m.renderOrder = 2; scene.add(m); }
  const lt = Array.from({ length: L }, (_, i) => { const z = -22 - rand() * 46; return { x: (rand() - 0.5) * (30 - z * 1.1), y: 1.2 + rand() * 6.5, z, s: 1.2 + rand() * 2.2, c: i % 3, ph: rand() * 6.28, mix: 0.04 + ((-z - 22) / 46) * 0.45 }; });
  const N = 1100, TOP = 16, WIND = 0.14;
  const streaks = new InstancedMesh(new BoxGeometry(0.022, 1, 0.022), new MeshBasicMaterial(), N); streaks.frustumCulled = false; scene.add(streaks);
  const dr = Array.from({ length: N }, () => { const z = 9 - Math.pow(rand(), 0.8) * 56; return { x: (rand() - 0.5) * (14 + (14 - z) * 1.05), z, y0: rand() * TOP, v: 13 + rand() * 7, k: rand(), mix: 0.06 + ((9 - z) / 56) * 0.6 }; });
  const R = 130; const ringGeo = new RingGeometry(0.82, 1, 40); ringGeo.rotateX(-Math.PI / 2);
  const ripples = new InstancedMesh(ringGeo, new MeshBasicMaterial(), R); ripples.frustumCulled = false; scene.add(ripples);
  const rp = Array.from({ length: R }, (_, i) => ({ i, period: 1.1 + rand() * 1.2, ph: rand() * 10 }));
  return {
    scene, camera,
    update(t) {
      dr.forEach((d, i) => {
        const fall = (d.y0 + t * d.v) % TOP;
        dummy.position.set(d.x - WIND * fall, TOP - fall, d.z); dummy.rotation.set(0, 0, -Math.atan(WIND)); dummy.scale.set(1, 0.5 + d.v * 0.045, 1); dummy.updateMatrix(); streaks.setMatrixAt(i, dummy.matrix);
      });
      streaks.instanceMatrix.needsUpdate = true;
      for (const r of rp) {
        const { n, u } = cycle(t, r.period, r.ph); const z = 8 - hash01(r.i + 977, n) * 36, x = (hash01(r.i, n) - 0.5) * (16 + (14 - z) * 0.9);
        dummy.position.set(x, 0.02, z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(0.08 + u * (0.6 + hash01(r.i + 31, n) * 0.6)); dummy.updateMatrix(); ripples.setMatrixAt(r.i, dummy.matrix);
        ripples.setColorAt(r.i, c.copy(pal.ripple).lerp(pal.ground, Math.min(1, ((8 - z) / 36) * 0.35 + Math.pow(u, 0.8))));
      }
      ripples.instanceMatrix.needsUpdate = true; if (ripples.instanceColor) ripples.instanceColor.needsUpdate = true;
      lt.forEach((l, i) => {
        dummy.position.set(l.x, l.y, l.z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(l.s * (1 + 0.06 * Math.sin(t * 1.3 + l.ph))); dummy.updateMatrix(); lights.setMatrixAt(i, dummy.matrix);
        const len = 6 + l.y * 1.6; dummy.position.set(l.x, 0.03, l.z + len / 2); dummy.scale.set(l.s * 0.55 * (1 + 0.15 * Math.sin(t * 2.2 + l.ph)), 1, len); dummy.updateMatrix(); refl.setMatrixAt(i, dummy.matrix);
      });
      lights.instanceMatrix.needsUpdate = true; refl.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) {
      pal.ripple.copy(mixed(p, 2, 0.12)); pal.ground.copy(mixed(p, 2, 0.82)); (ground.material as MeshBasicMaterial).color.copy(pal.ground);
      panes.forEach((m) => (m.material as MeshBasicMaterial).color.copy(mixed(p, 2, 0.75)));
      lt.forEach((l, i) => { lights.setColorAt(i, mixed(p, l.c, l.mix)); refl.setColorAt(i, mixed(p, l.c, Math.min(0.9, l.mix + 0.25))); });
      if (lights.instanceColor) lights.instanceColor.needsUpdate = true; if (refl.instanceColor) refl.instanceColor.needsUpdate = true;
      dr.forEach((d, i) => streaks.setColorAt(i, blend(p, 2, 1, d.k * 0.5, d.mix))); if (streaks.instanceColor) streaks.instanceColor.needsUpdate = true;
    },
    dispose() { disposeScene(scene); },
  };
}

/** Underwater: shafts of light slanting down, caustics rippling over the sea bed, kelp swaying, bubbles rising and a school of fish circling. */
function underwater(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(55, 1, 0.1, 240);
  const rand = rng(81), dummy = new Object3D(), c = new Color();
  const pal = { bed: new Color(), lit: new Color(), surf: new Color(), shine: new Color(), water: new Color() };
  const backdrop = new Mesh(new PlaneGeometry(700, 260), new MeshBasicMaterial()); backdrop.position.set(0, 0, -185); scene.add(backdrop);
  /** haze toward the deep-water colour: rises quickly at first and reaches it at the far edge, so the horizon has no hard line */
  const fog = (z: number) => Math.pow(Math.min(1, Math.max(0, (10 - z) / 190)), 0.55);
  const bedY = (x: number, z: number) => -5 + Math.sin(x * 0.16) * 0.45 + Math.sin(z * 0.21 + x * 0.06) * 0.55;
  // rows are packed toward the camera (z = 10 − 190·s^1.7), so the near caustics are fine and the far rows reach the horizon
  const deep = (g: PlaneGeometry) => { const q = g.getAttribute("position") as BufferAttribute; for (let i = 0; i < q.count; i++) { const s = (q.getZ(i) + 95) / 190; q.setZ(i, 10 - 190 * Math.pow(Math.min(1, Math.max(0, 1 - s)), 1.7)); } };
  const bed = new PlaneGeometry(180, 190, 140, 90); bed.rotateX(-Math.PI / 2); deep(bed);
  const bp = bed.getAttribute("position") as BufferAttribute; for (let i = 0; i < bp.count; i++) bp.setY(i, bedY(bp.getX(i), bp.getZ(i)));
  const bedCols = new Float32Array(bp.count * 3); bed.setAttribute("color", new BufferAttribute(bedCols, 3));
  const bedMesh = new Mesh(bed, new MeshBasicMaterial({ vertexColors: true })); bedMesh.frustumCulled = false; scene.add(bedMesh);
  const surf = new PlaneGeometry(180, 190, 60, 48); surf.rotateX(Math.PI / 2); deep(surf); surf.translate(0, 9, 0); // faces down: seen from below
  const sp = surf.getAttribute("position") as BufferAttribute; const surfBase = Float32Array.from(sp.array as Float32Array);
  const surfCols = new Float32Array(sp.count * 3); surf.setAttribute("color", new BufferAttribute(surfCols, 3));
  const surfMesh = new Mesh(surf, new MeshBasicMaterial({ vertexColors: true })); surfMesh.frustumCulled = false; scene.add(surfMesh);
  const shaftTex = alphaTexture(32, 64, (u, v) => Math.sin(Math.PI * u) ** 2 * v ** 1.6);
  const shafts = Array.from({ length: 7 }, (_, i) => {
    const m = new Mesh(new PlaneGeometry(3.5 + rand() * 3.5, 30), new MeshBasicMaterial({ transparent: true, opacity: 0.45 + rand() * 0.15, alphaMap: shaftTex, depthWrite: false }));
    m.position.set(-24 + i * 8 + (rand() - 0.5) * 4, -1, -8 - rand() * 26); m.renderOrder = 1; scene.add(m);
    return { m, ph: rand() * 6.28 };
  });
  const kelp = Array.from({ length: 20 }, (_, i) => {
    const h = 6 + rand() * 6, g = new PlaneGeometry(0.9, h, 1, 30); g.translate(0, h / 2, 0);
    const x = (rand() - 0.5) * 44, z = -3 - Math.pow(rand(), 0.8) * 30;
    const m = new Mesh(g, new MeshBasicMaterial({ side: DoubleSide })); m.position.set(x, bedY(x, z) - 0.2, z); m.frustumCulled = false; scene.add(m);
    return { g, m, h, ph: rand() * 6.28, amp: 1.4 + rand() * 1.2, base: Float32Array.from(g.getAttribute("position").array as Float32Array), mix: 0.12 + ((-z - 3) / 30) * 0.6, k: (i % 3) * 0.2 };
  });
  const B = 220, vents = Array.from({ length: 9 }, () => ({ x: (rand() - 0.5) * 36, z: -2 - rand() * 26 }));
  const bubbles = new InstancedMesh(new RingGeometry(0.72, 1, 18), new MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false }), B); bubbles.frustumCulled = false; bubbles.renderOrder = 2; scene.add(bubbles);
  const bb = Array.from({ length: B }, (_, i) => { const vt = vents[i % vents.length]!; return { x: vt.x + (rand() - 0.5) * 1.2, z: vt.z + (rand() - 0.5) * 1.2, y0: rand() * 14, v: 0.8 + rand() * 1.4, s: 0.05 + rand() * 0.12, ph: rand() * 6.28, mix: 0.04 + (-vt.z / 30) * 0.5 }; });
  const F = 40;
  const fish = new InstancedMesh(new OctahedronGeometry(1, 0), new MeshBasicMaterial(), F); fish.frustumCulled = false; scene.add(fish);
  const ff = Array.from({ length: F }, () => ({ dx: (rand() - 0.5) * 4.5, dy: (rand() - 0.5) * 1.8, dz: (rand() - 0.5) * 3, ph: rand() * 6.28, s: 0.7 + rand() * 0.5 }));
  const caustic = (x: number, z: number, t: number) => {
    const w = Math.sin(x * 0.62 + Math.sin(z * 0.41 + t * 0.7) * 1.6 + t * 0.4) + Math.sin(z * 0.7 + Math.sin(x * 0.45 - t * 0.5) * 1.5 - t * 0.35);
    return Math.max(0, 1 - Math.abs(w) * 1.6) ** 3;
  };
  return {
    scene, camera,
    update(t) {
      camera.position.set(Math.sin(t * 0.05) * 1.5, Math.sin(t * 0.07) * 0.4, 14); camera.lookAt(0, 0.8, -10);
      for (let i = 0; i < bp.count; i++) {
        const x = bp.getX(i), z = bp.getZ(i), far = fog(z);
        c.copy(pal.bed).lerp(pal.lit, caustic(x, z, t) * 0.85 * (1 - far * 0.7)).lerp(pal.water, far);
        bedCols[i * 3] = c.r; bedCols[i * 3 + 1] = c.g; bedCols[i * 3 + 2] = c.b;
      }
      (bed.getAttribute("color") as BufferAttribute).needsUpdate = true;
      const sa = sp.array as Float32Array;
      for (let i = 0; i < sp.count; i++) {
        const x = surfBase[i * 3]!, z = surfBase[i * 3 + 2]!, far = fog(z);
        sa[i * 3 + 1] = 9 + Math.sin(x * 0.3 + t) * 0.25 + Math.sin(z * 0.4 - t * 0.8) * 0.2;
        const shine = Math.max(0, Math.sin(x * 0.45 + t * 0.9 + Math.sin(z * 0.3 + t * 0.5) * 2)) ** 4;
        c.copy(pal.surf).lerp(pal.shine, shine * 0.8).lerp(pal.water, far);
        surfCols[i * 3] = c.r; surfCols[i * 3 + 1] = c.g; surfCols[i * 3 + 2] = c.b;
      }
      sp.needsUpdate = true; (surf.getAttribute("color") as BufferAttribute).needsUpdate = true;
      for (const s of shafts) { s.m.rotation.z = 0.3 + Math.sin(t * 0.2 + s.ph) * 0.04; s.m.scale.x = 1 + Math.sin(t * 0.5 + s.ph) * 0.25; }
      for (const k of kelp) {
        const pos = k.g.getAttribute("position") as BufferAttribute; const a = pos.array as Float32Array;
        for (let j = 0; j < a.length; j += 3) {
          const v = Math.max(0, k.base[j + 1]! / k.h), bend = Math.pow(v, 1.4) * k.amp; // max: the bottom row can be a hair below 0
          const leaf = (1 - v * 0.6) * (0.45 + 0.75 * Math.abs(Math.sin(v * Math.PI * 4.5 + k.ph))); // blades bulge and narrow up the stalk
          a[j] = k.base[j]! * leaf + (Math.sin(t * 0.6 + k.ph + v * 2.4) * 0.9 + Math.sin(t * 0.37 + k.ph * 2 + v * 4.5) * 0.35 + 0.4 * Math.sin(k.ph * 3)) * bend;
          a[j + 2] = Math.cos(t * 0.5 + k.ph + v * 2) * 0.5 * v;
        }
        pos.needsUpdate = true;
      }
      bb.forEach((b, i) => {
        const rise = (b.y0 + t * b.v) % 14, y = bedY(b.x, b.z) + rise;
        dummy.position.set(b.x + Math.sin(t * 2.2 + b.ph + rise) * 0.15, y, b.z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(b.s * (1 + rise * 0.04)); dummy.updateMatrix(); bubbles.setMatrixAt(i, dummy.matrix);
      });
      bubbles.instanceMatrix.needsUpdate = true;
      const ang = t * 0.09, cx = Math.sin(ang) * 15, cy = 2.2 + Math.sin(t * 0.21) * 1.2, cz = -14 + Math.cos(ang) * 7, yaw = Math.atan2(Math.sin(ang) * 7, Math.cos(ang) * 15);
      ff.forEach((f, i) => {
        dummy.position.set(cx + f.dx + Math.sin(t * 0.8 + f.ph) * 0.3, cy + f.dy + Math.sin(t * 1.1 + f.ph) * 0.2, cz + f.dz);
        dummy.rotation.set(0, yaw + Math.sin(t * 6 + f.ph) * 0.15, 0); dummy.scale.set(0.42 * f.s, 0.13 * f.s, 0.09 * f.s); dummy.updateMatrix(); fish.setMatrixAt(i, dummy.matrix);
      });
      fish.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) {
      pal.bed.copy(mixed(p, 2, 0.55)); pal.lit.copy(mixed(p, 0, 0)); pal.surf.copy(mixed(p, 2, 0.45)); pal.shine.copy(mixed(p, 1, 0.05)); pal.water.copy(blend(p, 2, 1, 0.2, 0.74));
      (backdrop.material as MeshBasicMaterial).color.copy(pal.water);
      shafts.forEach((s) => (s.m.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0.15)));
      kelp.forEach((k) => (k.m.material as MeshBasicMaterial).color.copy(blend(p, 1, 2, k.k, k.mix)));
      bb.forEach((b, i) => bubbles.setColorAt(i, mixed(p, 0, b.mix))); if (bubbles.instanceColor) bubbles.instanceColor.needsUpdate = true;
      for (let i = 0; i < F; i++) fish.setColorAt(i, blend(p, 2, 1, 0.3, 0.3)); if (fish.instanceColor) fish.instanceColor.needsUpdate = true;
    },
    dispose() { disposeScene(scene); },
  };
}

/** Dunes: wind-shaped sand ridges rolling toward you under a big low sun, lit on one face and shaded on the other, grains streaming over them. */
function dunes(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(50, 1, 0.1, 240); camera.position.set(0, 8.5, 14); camera.lookAt(0, 3, -40);
  const rand = rng(91), dummy = new Object3D(), c = new Color(), SPEED = 1.3, tex = softDot(), HS = 1.6; // HS: relief scale (the camera stays above the highest crest)
  const sandY = (x: number, z: number) => HS * duneHeight(x, z);
  const pal = { lit: new Color(), shade: new Color(), haze: new Color() };
  const setSky = skyPlane(scene, 560, 150, -4, -120, 55);
  const halo = new Mesh(new PlaneGeometry(36, 36), new MeshBasicMaterial({ transparent: true, opacity: 0.7, alphaMap: tex, depthWrite: false })); halo.position.set(28, 9, -114); scene.add(halo);
  const sun = new Mesh(new CircleGeometry(9, 72), new MeshBasicMaterial()); sun.position.set(28, 9, -113); scene.add(sun);
  const SX = 120, SZ = 64, geo = new PlaneGeometry(260, 128, SX, SZ); geo.rotateX(-Math.PI / 2); geo.translate(0, 0, -54);
  const pos = geo.getAttribute("position") as BufferAttribute; const base = Float32Array.from(pos.array as Float32Array);
  const hs = new Float32Array(pos.count), cols = new Float32Array(pos.count * 3); geo.setAttribute("color", new BufferAttribute(cols, 3));
  const sand = new Mesh(geo, new MeshBasicMaterial({ vertexColors: true })); sand.frustumCulled = false; scene.add(sand);
  const light = new Vector3(0.55, 0.6, -0.58).normalize();
  const G = 650;
  const grains = new InstancedMesh(new BoxGeometry(0.16, 0.025, 0.025), new MeshBasicMaterial(), G); grains.frustumCulled = false; scene.add(grains);
  const gr = Array.from({ length: G }, () => ({ x0: (rand() - 0.5) * 80, z0: rand() * 40, v: 3 + rand() * 4, ph: rand() * 6.28, hop: 0.15 + rand() * 0.4, k: rand(), mix: 0.05 + rand() * 0.45 }));
  return {
    scene, camera,
    update(t) {
      const off = t * SPEED; const a = pos.array as Float32Array;
      for (let i = 0; i < pos.count; i++) { hs[i] = sandY(base[i * 3]!, base[i * 3 + 2]! - off); a[i * 3 + 1] = hs[i]!; }
      pos.needsUpdate = true;
      for (let iz = 0; iz <= SZ; iz++) for (let ix = 0; ix <= SX; ix++) {
        const i = iz * (SX + 1) + ix, l = iz * (SX + 1) + Math.max(0, ix - 1), r = iz * (SX + 1) + Math.min(SX, ix + 1), u = Math.max(0, iz - 1) * (SX + 1) + ix, d = Math.min(SZ, iz + 1) * (SX + 1) + ix;
        const dhx = 1.8 * (hs[r]! - hs[l]!) / (base[r * 3]! - base[l * 3]!), dhz = 1.8 * (hs[d]! - hs[u]!) / (base[d * 3 + 2]! - base[u * 3 + 2]!); // slopes exaggerated so the ridges read
        const inv = 1 / Math.hypot(dhx, 1, dhz), lam = (-dhx * light.x + light.y - dhz * light.z) * inv;
        const far = Math.min(1, Math.max(0, (10 - base[i * 3 + 2]!) / 128));
        c.copy(pal.shade).lerp(pal.lit, smooth01((lam - 0.42) / 0.3)).lerp(pal.haze, Math.pow(far, 1.4) * 0.9);
        cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
      }
      (geo.getAttribute("color") as BufferAttribute).needsUpdate = true;
      gr.forEach((g, i) => {
        const x = wrap(g.x0 + t * g.v + 40, 80) - 40, z = 9 - wrap(g.z0 - off, 40);
        dummy.position.set(x, sandY(x, z - off) + 0.08 + Math.abs(Math.sin(t * 2.2 + g.ph)) * g.hop, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1 + g.v * 0.15, 1, 1); dummy.updateMatrix(); grains.setMatrixAt(i, dummy.matrix);
      });
      grains.instanceMatrix.needsUpdate = true;
      sun.position.y = 9 + Math.sin(t * 0.03) * 1.2; halo.position.y = sun.position.y; halo.scale.setScalar(1 + Math.sin(t * 0.4) * 0.04);
    },
    setPalette(p) {
      const dark = darkBg(p);
      pal.lit.copy(mixed(p, 0, dark ? 0 : 0.7)); pal.shade.copy(blend(p, 2, 0, 0.45, dark ? 0.62 : 0.05)); pal.haze.copy(blend(p, 0, 2, 0.2, dark ? 0.5 : 0.55));
      setSky(pal.haze, new Color(p.bg));
      // the sun is the lightest thing in the sky: the palette colour on a dark theme, near-bg in an orange glow on a light one
      (sun.material as MeshBasicMaterial).color.copy(mixed(p, 0, dark ? 0 : 0.9)); (halo.material as MeshBasicMaterial).color.copy(mixed(p, 0, dark ? 0.45 : 0.1));
      gr.forEach((g, i) => grains.setColorAt(i, blend(p, 0, 2, g.k * 0.3, g.mix))); if (grains.instanceColor) grains.instanceColor.needsUpdate = true;
    },
    dispose() { disposeScene(scene); },
  };
}

/** Snow: flakes drifting down at every depth (near ones big, far ones small and hazy) over rounded hills dotted with pines, under a moon. */
function snow(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(50, 1, 0.1, 220);
  const rand = rng(101), dummy = new Object3D(), tex = softDot();
  const setSky = skyPlane(scene, 640, 170, -10, -130, 60);
  const moonHalo = new Mesh(new PlaneGeometry(18, 18), new MeshBasicMaterial({ transparent: true, opacity: 0.55, alphaMap: tex, depthWrite: false })); moonHalo.position.set(-16, 15, -121); scene.add(moonHalo);
  const moon = new Mesh(new CircleGeometry(3.2, 64), new MeshBasicMaterial()); moon.position.set(-16, 15, -120); scene.add(moon);
  const hills = Array.from({ length: 4 }, (_, i) => {
    const ph = [rand() * 6.28, rand() * 6.28, rand() * 6.28], amp = 1.3 + i * 0.9, y0 = -2.6 + i * 1.5, z = -6 - i * 16 - i * i * 2, w = 150 + i * 60;
    const yAt = (x: number) => y0 + (Math.sin(x * 0.045 + ph[0]!) * 0.6 + Math.sin(x * 0.1 + ph[1]!) * 0.25 + Math.sin(x * 0.021 + ph[2]!) * 0.7) * amp;
    // a strip under the ridgeline: row 0 on the crest, the last row far below; vertex colours shade from crest to foot
    const segs = Math.round(w), g = new PlaneGeometry(w, 1, segs, 6); const pos = g.getAttribute("position") as BufferAttribute;
    for (let k = 0; k < pos.count; k++) { const row = Math.floor(k / (segs + 1)), x = pos.getX(k), top = yAt(x); pos.setY(k, row === 6 ? -30 : top - 5 * Math.pow(row / 5, 1.3)); }
    const cols = new Float32Array(pos.count * 3); g.setAttribute("color", new BufferAttribute(cols, 3));
    const mesh = new Mesh(g, new MeshBasicMaterial({ vertexColors: true })); mesh.position.z = z; scene.add(mesh);
    return { mesh, i, yAt, z, cols, segs };
  });
  const T = 160;
  const trees = new InstancedMesh(new ConeGeometry(1, 1, 7), new MeshBasicMaterial(), T); trees.frustumCulled = false; scene.add(trees);
  const clumps = [0, 1, 2].map((layer) => Array.from({ length: 6 }, () => (rand() - 0.5) * (60 + layer * 40)));
  const tr = Array.from({ length: T }, (_, i) => {
    const layer = i % 3, hill = hills[layer]!, x = clumps[layer]![Math.floor(rand() * 6)]! + (rand() - 0.5) * 9;
    const h = (1.2 + rand() * 1.6) * (1 + layer * 0.35), y = hill.yAt(x) - rand() * 1.6 * (1 + layer * 0.5) + h / 2;
    dummy.position.set(x, y, hill.z + 0.05 + rand() * 0.2); dummy.rotation.set(0, 0, 0); dummy.scale.set(h * 0.32, h, h * 0.32); dummy.updateMatrix(); trees.setMatrixAt(i, dummy.matrix);
    return { layer };
  });
  const F = 1500, TOP = 14, H = 18;
  const flakes = new InstancedMesh(new CircleGeometry(1, 6), new MeshBasicMaterial(), F); flakes.frustumCulled = false; scene.add(flakes);
  const fl = Array.from({ length: F }, () => {
    const z = 11 - Math.pow(rand(), 0.7) * 70;
    return { x0: rand(), w: 20 + (16 - z) * 1.0, z, y0: rand() * H, v: 0.6 + rand() * 0.8, s: 0.045 + rand() * 0.06, ph: rand() * 6.28, sw: 0.3 + rand() * 0.6, mix: 0.02 + ((11 - z) / 70) * 0.6, c: rand() < 0.7 ? 2 : 0 };
  });
  return {
    scene, camera,
    update(t) {
      camera.position.set(Math.sin(t * 0.03) * 6, 2, 16); camera.lookAt(camera.position.x * 0.3, 2.5, -40);
      fl.forEach((f, i) => {
        const x = wrap(f.x0 * f.w + t * 0.25, f.w) - f.w / 2 + Math.sin(t * 0.5 + f.ph) * f.sw;
        dummy.position.set(x, TOP - ((f.y0 + t * f.v) % H), f.z); dummy.rotation.set(0, 0, f.ph + t * 0.3); dummy.scale.setScalar(f.s); dummy.updateMatrix(); flakes.setMatrixAt(i, dummy.matrix);
      });
      flakes.instanceMatrix.needsUpdate = true;
      moon.position.y = 15 + Math.sin(t * 0.02) * 1.2; moonHalo.position.y = moon.position.y;
    },
    setPalette(p) {
      setSky(blend(p, 0, 2, 0.5, 0.65), new Color(p.bg));
      hills.forEach((h) => {
        const crest = blend(p, 0, 1, 0.35, 0.18 + h.i * 0.16), foot = blend(p, 2, 0, 0.4, 0.62 + h.i * 0.08), c = new Color();
        for (let k = 0; k < h.cols.length / 3; k++) { c.copy(crest).lerp(foot, Math.min(1, Math.floor(k / (h.segs + 1)) / 5)); h.cols[k * 3] = c.r; h.cols[k * 3 + 1] = c.g; h.cols[k * 3 + 2] = c.b; }
        (h.mesh.geometry.getAttribute("color") as BufferAttribute).needsUpdate = true;
      });
      tr.forEach((r, i) => trees.setColorAt(i, blend(p, 1, 2, 0.2, 0.6 + r.layer * 0.1))); if (trees.instanceColor) trees.instanceColor.needsUpdate = true;
      fl.forEach((f, i) => flakes.setColorAt(i, blend(p, f.c, 1, 0.2, f.mix))); if (flakes.instanceColor) flakes.instanceColor.needsUpdate = true;
      (moon.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0)); (moonHalo.material as MeshBasicMaterial).color.copy(mixed(p, 0, 0.35));
    },
    dispose() { disposeScene(scene); },
  };
}

/** Helix: a DNA double helix turning in front with two smaller ones behind; the near side of each turn is brighter than the far side. */
function helix(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(50, 1, 0.1, 200);
  const rand = rng(111), dummy = new Object3D(), c = new Color();
  const pal = { cols: [new Color(), new Color(), new Color()], bg: new Color() };
  const RUNG: [number, number][] = [[2, 0], [0, 2], [1, 2], [2, 1]]; // the two halves of each base pair
  const specs = [
    { pairs: 64, R: 1.7, step: 0.55, twist: 0.42, speed: 0.45, pos: [0, 0, 0], rot: [0.2, -0.25, 0.32], haze: 0 },
    { pairs: 56, R: 1.4, step: 0.5, twist: 0.4, speed: -0.3, pos: [-7, 5, -16], rot: [0.1, 0.4, -0.5], haze: 0.45 },
    { pairs: 56, R: 1.4, step: 0.5, twist: 0.45, speed: 0.35, pos: [10, -6, -28], rot: [-0.2, 0.2, 0.15], haze: 0.65 },
  ] as const;
  const helices = specs.map((sp) => {
    const g = new Group(); g.position.set(sp.pos[0], sp.pos[1], sp.pos[2]); g.rotation.set(sp.rot[0], sp.rot[1], sp.rot[2]); scene.add(g);
    const balls = new InstancedMesh(new IcosahedronGeometry(0.26, 1), new MeshBasicMaterial(), sp.pairs * 2);
    const links = new InstancedMesh(new IcosahedronGeometry(0.14, 1), new MeshBasicMaterial(), (sp.pairs - 1) * 2); // backbone between nucleotides
    const rungs = new InstancedMesh(new CylinderGeometry(0.07, 0.07, 1, 6), new MeshBasicMaterial(), sp.pairs * 2);
    for (const m of [balls, links, rungs]) { m.frustumCulled = false; g.add(m); }
    return { sp, balls, links, rungs, kinds: Array.from({ length: sp.pairs }, () => Math.floor(rand() * 4)) };
  });
  const D = 260;
  const dust = new InstancedMesh(new OctahedronGeometry(0.05, 0), new MeshBasicMaterial(), D); dust.frustumCulled = false; scene.add(dust);
  const ds = Array.from({ length: D }, () => ({ x: (rand() - 0.5) * 60, y: (rand() - 0.5) * 36, z: -30 + rand() * 36, ph: rand() * 6.28, mix: 0.3 + rand() * 0.55, c: Math.floor(rand() * 3) }));
  /** colour of a point on a helix: its palette colour toward bg for haze, the far side of the turn, and the ends */
  const tone = (col: number, haze: number, depth: number, end: number) => c.copy(pal.cols[col]!).lerp(pal.bg, Math.min(0.92, haze + (1 - haze) * (0.42 * (1 - depth) + 0.7 * smooth01((end - 0.6) / 0.4))));
  return {
    scene, camera,
    update(t) {
      camera.position.set(Math.sin(t * 0.05) * 2, Math.cos(t * 0.04), 18); camera.lookAt(0, 0, 0);
      for (const h of helices) {
        const { pairs, R, step, twist, speed, haze } = h.sp;
        for (let i = 0; i < pairs; i++) {
          const x = (i - (pairs - 1) / 2) * step, a = i * twist + t * speed, end = Math.abs(x) / ((pairs * step) / 2), front = 0.5 + 0.5 * Math.sin(a);
          for (let s = 0; s < 2; s++) {
            const aa = a + s * Math.PI, cy = Math.cos(aa) * R, cz = Math.sin(aa) * R, depth = s ? 1 - front : front;
            dummy.position.set(x, cy, cz); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix(); h.balls.setMatrixAt(i * 2 + s, dummy.matrix);
            h.balls.setColorAt(i * 2 + s, tone(s, haze, depth, end));
            dummy.position.set(x, cy / 2, cz / 2); dummy.rotation.set(aa, 0, 0); dummy.scale.set(1, R, 1); dummy.updateMatrix(); h.rungs.setMatrixAt(i * 2 + s, dummy.matrix);
            h.rungs.setColorAt(i * 2 + s, tone(RUNG[h.kinds[i]!]![s]!, haze, depth * 0.8 + 0.1, end));
            if (i < pairs - 1) {
              const am = aa + twist / 2;
              dummy.position.set(x + step / 2, Math.cos(am) * R, Math.sin(am) * R); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix(); h.links.setMatrixAt(i * 2 + s, dummy.matrix);
              h.links.setColorAt(i * 2 + s, tone(s, haze, 0.5 + 0.5 * Math.sin(am), end));
            }
          }
        }
        for (const m of [h.balls, h.links, h.rungs]) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
      }
      ds.forEach((d, i) => { dummy.position.set(d.x + Math.sin(t * 0.15 + d.ph) * 0.8, d.y + Math.sin(t * 0.2 + d.ph * 1.3) * 0.6, d.z); dummy.rotation.set(t * 0.3 + d.ph, t * 0.2, 0); dummy.scale.setScalar(1); dummy.updateMatrix(); dust.setMatrixAt(i, dummy.matrix); });
      dust.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) {
      pal.cols.forEach((col, i) => col.copy(mixed(p, i, 0))); pal.bg.set(p.bg);
      ds.forEach((d, i) => dust.setColorAt(i, mixed(p, d.c, d.mix))); if (dust.instanceColor) dust.instanceColor.needsUpdate = true;
    },
    dispose() { disposeScene(scene); },
  };
}

/** Lanterns: paper lanterns lifting off a dark lake and drifting up into the night, each with its reflection in the water. */
function lanterns(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(50, 1, 0.1, 300);
  const rand = rng(131), dummy = new Object3D(), CAM_Y = 3, CAM_Z = 16;
  const setSky = skyPlane(scene, 640, 160, 0, -130, 45), setWater = skyPlane(scene, 640, 40, -40, -130, 40); // the dusk glow, and its reflection below the horizon
  const N = 110;
  const ls = Array.from({ length: N }, (_, i) => {
    const z = 7 - Math.pow(rand(), 0.8) * 82, d = CAM_Z - z;
    return { x0: rand(), w: 14 + d * 1.5, z, h: CAM_Y + d * 0.47 + 3, v: 0.45 + rand() * 0.45, ph: rand(), sway: rand() * 6.28, s: 0.8 + rand() * 0.5, c: i % 6 === 0 ? 1 : i % 4 === 0 ? 2 : 0, mix: ((7 - z) / 82) * 0.55 };
  });
  // lantern i is instance i, its reflection instance i + N
  const inst = (g: BufferGeometry, m: Material) => { const k = new InstancedMesh(g, m, N * 2); k.frustumCulled = false; scene.add(k); return k; };
  const glow = inst(new PlaneGeometry(4.6, 4.6), new MeshBasicMaterial({ transparent: true, opacity: 0.4, alphaMap: softDot(), depthWrite: false }));
  const lower = inst(new CylinderGeometry(0.5, 0.36, 0.62, 12), new MeshBasicMaterial()); // the lit half, by the flame
  const upper = inst(new CylinderGeometry(0.3, 0.5, 0.5, 12), new MeshBasicMaterial());
  const parts = [{ mesh: lower, y: -0.25, dim: 0 }, { mesh: upper, y: 0.31, dim: 0.28 }, { mesh: glow, y: -0.1, dim: 0.1 }];
  const R = 170;
  const ripples = new InstancedMesh(new PlaneGeometry(1, 0.045), new MeshBasicMaterial(), R); ripples.frustumCulled = false; scene.add(ripples);
  const rs = Array.from({ length: R }, () => { const z = 8 - Math.pow(rand(), 0.6) * 90; return { x: (rand() - 0.5) * (18 + (CAM_Z - z) * 1.6), z, w: 0.8 + rand() * 2.6, ph: rand() * 6.28, c: Math.floor(rand() * 3), mix: 0.55 + ((8 - z) / 90) * 0.35 }; });
  const stars = new InstancedMesh(new OctahedronGeometry(0.16, 0), new MeshBasicMaterial(), 160); stars.frustumCulled = false; scene.add(stars);
  for (let i = 0; i < 160; i++) { dummy.position.set((rand() - 0.5) * 240, 12 + rand() * 70, -120); dummy.scale.setScalar(0.5 + rand()); dummy.updateMatrix(); stars.setMatrixAt(i, dummy.matrix); }
  return {
    scene, camera,
    update(t) {
      camera.position.set(Math.sin(t * 0.03) * 2.5, CAM_Y, CAM_Z); camera.lookAt(camera.position.x * 0.4, CAM_Y + 2.5, -40);
      ls.forEach((l, i) => {
        const period = l.h / l.v, { u } = cycle(t, period, l.ph * period);
        const y = 0.8 + u * l.h, x = wrap(l.x0 * l.w + t * 0.12, l.w) - l.w / 2 + Math.sin(t * 0.25 + l.sway) * 0.7;
        const s = l.s * smooth01(u * 14), tilt = Math.sin(t * 0.6 + l.sway) * 0.09; // grows as it is lit on the water, leaves above the view
        for (const p of parts) for (let k = 0; k < 2; k++) {
          const py = y + p.y * s, wobble = k ? Math.sin(t * 1.3 + l.sway) * 0.12 : 0;
          dummy.position.set(x + wobble, k ? -py : py, l.z - (p.mesh === glow ? 0.6 : 0)); dummy.rotation.set(p.mesh === glow ? 0 : k ? Math.PI : 0, 0, tilt); dummy.scale.setScalar(s); dummy.updateMatrix(); p.mesh.setMatrixAt(i + k * N, dummy.matrix);
        }
      });
      for (const p of parts) p.mesh.instanceMatrix.needsUpdate = true;
      rs.forEach((r, i) => { dummy.position.set(r.x + Math.sin(t * 0.2 + r.ph) * 0.5, 0, r.z); dummy.rotation.set(0, 0, 0); dummy.scale.set(r.w * (0.65 + 0.35 * Math.sin(t * 0.8 + r.ph)), 1, 1); dummy.updateMatrix(); ripples.setMatrixAt(i, dummy.matrix); });
      ripples.instanceMatrix.needsUpdate = true;
    },
    setPalette(p) {
      setSky(blend(p, 2, 0, 0.35, 0.68), new Color(p.bg)); setWater(new Color(p.bg), blend(p, 2, 0, 0.35, 0.78));
      for (const part of parts) {
        ls.forEach((l, i) => { for (let k = 0; k < 2; k++) part.mesh.setColorAt(i + k * N, blend(p, l.c, 0, 0.12, Math.min(0.92, l.mix + part.dim + k * 0.34))); });
        part.mesh.instanceColor!.needsUpdate = true;
      }
      rs.forEach((r, i) => ripples.setColorAt(i, mixed(p, r.c, r.mix))); ripples.instanceColor!.needsUpdate = true;
      (stars.material as MeshBasicMaterial).color.copy(mixed(p, 2, 0.35));
    },
    dispose() { disposeScene(scene); },
  };
}

/** Tunnel: gliding down a bending, slowly twisting tunnel of floating panels that fades to the background colour ahead. */
function tunnel(): SceneDef {
  const scene = new Scene(); const camera = new PerspectiveCamera(68, 1, 0.1, 200);
  const RINGS = 40, SIDES = 14, GAP = 2.6, R = 5.2, SPEED = 2.4, AHEAD = RINGS * GAP;
  const panels = new InstancedMesh(new BoxGeometry(1.9, 0.1, 2), new MeshBasicMaterial(), RINGS * SIDES); panels.frustumCulled = false; scene.add(panels);
  const beads = new InstancedMesh(new OctahedronGeometry(0.09, 0), new MeshBasicMaterial(), RINGS * SIDES); beads.frustumCulled = false; scene.add(beads);
  const dummy = new Object3D(), c = new Color(); const pal = { cols: [new Color(), new Color(), new Color()], bg: new Color() };
  /** the tunnel's centre at distance s along it */
  const cx = (s: number) => Math.sin(s * 0.045) * 3.2 + Math.sin(s * 0.021 + 1) * 2.4, cy = (s: number) => Math.cos(s * 0.037) * 2.2;
  return {
    scene, camera,
    update(t) {
      const s0 = t * SPEED, first = Math.floor(s0 / GAP) - 1; // rings keep their number for life, so nothing changes colour or place when one is recycled
      camera.position.set(cx(s0), cy(s0), 0); camera.lookAt(cx(s0 + 14), cy(s0 + 14), -14);
      for (let r = 0; r < RINGS; r++) {
        const n = first + r, s = n * GAP, z = s0 - s, far = smooth01(-z / (AHEAD * 0.85)), turn = n * 0.1 + t * 0.06;
        for (let k = 0; k < SIDES; k++) {
          const i = r * SIDES + k, h = hash01(n, k), a = (k / SIDES) * Math.PI * 2 + turn, open = h < 0.38; // gaps let the background through
          const rad = R + Math.sin(t * 0.5 + h * 6.28) * 0.22 + h * 0.5, x = cx(s) + Math.cos(a) * rad, y = cy(s) + Math.sin(a) * rad;
          dummy.position.set(x, y, z); dummy.rotation.set(0, 0, a + Math.PI / 2); dummy.scale.setScalar(open ? 0 : 1); dummy.updateMatrix(); panels.setMatrixAt(i, dummy.matrix);
          dummy.rotation.set(t * 0.4 + h * 6.28, t * 0.3, 0); dummy.scale.setScalar(open ? 0.7 + h * 2 : 0); dummy.updateMatrix(); beads.setMatrixAt(i, dummy.matrix);
          const col = pal.cols[(n % 3 + 3) % 3]!, next = pal.cols[(n % 3 + 4) % 3]!;
          panels.setColorAt(i, c.copy(col).lerp(next, h * 0.5).lerp(pal.bg, Math.min(1, 0.3 + h * 0.35 + far)));
          beads.setColorAt(i, c.copy(next).lerp(pal.bg, far));
        }
      }
      for (const m of [panels, beads]) { m.instanceMatrix.needsUpdate = true; m.instanceColor!.needsUpdate = true; }
    },
    setPalette(p) { pal.cols.forEach((col, i) => col.copy(mixed(p, i, 0))); pal.bg.set(p.bg); },
    dispose() { disposeScene(scene); },
  };
}

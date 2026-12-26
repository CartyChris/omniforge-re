import { describe, expect, it } from "vitest";
import { BufferAttribute, Color, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from "three";
import { BACKGROUNDS, drawPalette } from "@/lib/backgrounds";
import { SCENE_PAIRS, themeVars } from "@/lib/themes";
import { SCENES, type BgPalette } from "./engine";

const paletteOf = (theme: string): BgPalette => { const { vars } = themeVars(theme, null); const c = drawPalette(vars); return { bg: vars.bg!, colors: [c[0]!, c[1]!, c[2]!] }; };
const kinds = BACKGROUNDS.filter((b) => b.three).map((b) => b.id) as (keyof typeof SCENES)[];

describe("3D scenes", () => {
  it("every 3D background in the list has a scene, and no scene is missing from the list", () => { expect(Object.keys(SCENES).sort()).toEqual([...kinds].sort()); });

  it("every scene places all its instances at finite positions, draws the same pose for the same time, and moves", () => {
    for (const k of kinds) {
      const def = SCENES[k]({ webgpu: false }); def.setPalette(paletteOf("dark"));
      const pose = (t: number) => {
        def.update(t); def.scene.updateMatrixWorld(); def.camera.updateMatrixWorld(); const out: number[] = [...def.camera.matrixWorld.elements];
        def.scene.traverse((o) => {
          out.push(...o.matrixWorld.elements);
          if (o instanceof InstancedMesh) for (const v of o.instanceMatrix.array) out.push(v);
          else if (o instanceof Mesh) { const a = o.geometry.getAttribute("position").array; for (let i = 0; i < a.length; i += 7) out.push(a[i]!); }
        });
        return out;
      };
      const a = pose(14), b = pose(20.5), again = pose(14);
      expect(a.every(Number.isFinite) && b.every(Number.isFinite), k).toBe(true);
      expect(again.every((v, i) => v === a[i]), `${k}: same time, same pose`).toBe(true);
      if (k !== "waves") expect(b.some((v, i) => v !== a[i]), `${k} moves`).toBe(true); // (waves moves in its shader)
      def.dispose();
    }
  });

  it("lanterns and tunnel fill both sides of a wide and of a phone-shaped view, in colours between bg and the palette", () => {
    for (const k of ["lanterns", "tunnel"] as const) {
      const p = paletteOf(SCENE_PAIRS.find((s) => s.background === k)!.theme);
      const all = [p.bg, ...p.colors].map((c) => new Color(c)); const lo = (ch: "r" | "g" | "b") => Math.min(...all.map((c) => c[ch])) - 1e-6, hi = (ch: "r" | "g" | "b") => Math.max(...all.map((c) => c[ch])) + 1e-6;
      const def = SCENES[k]({ webgpu: false }); def.setPalette(p);
      for (const aspect of [16 / 9, 390 / 844]) for (const t of [0, 14, 95, 3600]) {
        def.camera.aspect = aspect; def.camera.updateProjectionMatrix(); def.update(t); def.camera.updateMatrixWorld(); def.camera.matrixWorldInverse.copy(def.camera.matrixWorld).invert();
        const m = new Matrix4(), v = new Vector3(), c = new Color(); let left = 0, right = 0;
        def.scene.traverse((o) => {
          if (o instanceof InstancedMesh) for (let i = 0; i < o.count; i++) {
            o.getMatrixAt(i, m); if (Math.abs(m.elements[0]!) + Math.abs(m.elements[1]!) + Math.abs(m.elements[2]!) < 0.05) continue; // hidden
            v.setFromMatrixPosition(m).project(def.camera);
            if (Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && Math.abs(v.z) < 1) { if (v.x < -0.3) left++; if (v.x > 0.3) right++; }
            if (o.instanceColor) { o.getColorAt(i, c); for (const ch of ["r", "g", "b"] as const) { expect(c[ch]).toBeGreaterThanOrEqual(lo(ch)); expect(c[ch]).toBeLessThanOrEqual(hi(ch)); } }
          }
        });
        expect(left, `${k} left at ${t}`).toBeGreaterThanOrEqual(8); expect(right, `${k} right at ${t}`).toBeGreaterThanOrEqual(8);
      }
      def.dispose();
    }
  });
});

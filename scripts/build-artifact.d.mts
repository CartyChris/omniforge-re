/** Types for scripts/build-artifact.mjs (imported by apps/web/vite.config.ts to serve and emit /portable.html). */
export const PORTABLE_OUT: string;
export const KEY_PATTERNS: RegExp[];
export const PALETTES: { id: string; name: string; accent: string; accentDark?: string; base: string; swatch: string[] }[];
export function contrast(a: string, b: string): number;
export function threeImports(): { version: string; dir: string; cdn: string; imports: Record<"three" | "three/webgpu" | "three/tsl", string> };
export function iconPng(size: number): Buffer;
export function buildIndex(src?: string): Promise<string>;
export function portableFrom(index: string): string;
export function buildPortable(): Promise<string>;

/**
 * Themes and accent colours. One source of truth: applying a theme writes CSS variables on <html> (the stylesheet's
 * dark/light blocks stay as the no-JS defaults) and caches them so /theme-init.js can apply them before first paint.
 * Every theme × accent combination must meet the contrast minimums in CONTRAST (checked in e2e on the rendered page).
 */
import { ls } from "./storage";

export type Mode = "dark" | "light";
export type Var = "bg" | "surface" | "elevated" | "overlay" | "line" | "line-strong" | "fg" | "muted" | "faint" | "teal" | "ok" | "warn" | "bad" | "info";
export interface ThemeDef {
  id: string; label: string; mode: Mode; /** default accent id (ACCENTS) */ accent: string; vars: Record<Var, string>;
  /** the palette's own accent, used for "Theme default" instead of `accent` (already adjusted to meet CONTRAST) */ own?: { accent: string; fg: string };
  /** font stacks the palette names, with system fallbacks (nothing is downloaded) */ fonts?: { body: string; heading?: string };
}
export interface AccentDef { id: string; label: string; dark: { accent: string; fg: string }; light: { accent: string; fg: string } }

const STATUS = { dark: { teal: "#2dd4bf", ok: "#4ade80", warn: "#fbbf24", bad: "#f87171", info: "#60a5fa" }, light: { teal: "#0d9488", ok: "#15803d", warn: "#b45309", bad: "#dc2626", info: "#2563eb" } } as const;

/** System font stacks for the fonts the theme-factory palettes name. Nothing is downloaded: if the named font is not installed, the platform's own UI font is used. */
const FONT = {
  dejavuSans: `"DejaVu Sans", "Bitstream Vera Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`,
  dejavuSerif: `"DejaVu Serif", "Bitstream Vera Serif", Georgia, ui-serif, serif`,
  freeSans: `FreeSans, "Helvetica Neue", Helvetica, Arial, ui-sans-serif, system-ui, sans-serif`,
  freeSerif: `FreeSerif, "Times New Roman", Times, ui-serif, serif`,
} as const;

/** Ocean Depths … Midnight Galaxy (theme-factory). Source colours are noted per theme; text colours are derived from them. */
const PALETTE_THEMES: ThemeDef[] = [
  // Deep Navy #1a2332 · Teal #2d8b8b · Seafoam #a8dadc · Cream #f1faee
  { id: "ocean-depths", label: "Ocean Depths", mode: "dark", accent: "teal", own: { accent: "#38acac", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#1a2332", surface: "#1f2a3b", elevated: "#253246", overlay: "#2b3950", line: "#2b3950", "line-strong": "#3c4e69", fg: "#f1faee", muted: "#a8d0d2", faint: "#93b4ba", teal: "#4fb8b8", ok: "#7fd1a0", warn: "#f2c66d", bad: "#f4978e", info: "#8cc4e8" } },
  // Burnt Orange #e76f51 · Coral #f4a261 · Warm Sand #e9c46a · Deep #264653
  { id: "sunset-boulevard", label: "Sunset Boulevard", mode: "dark", accent: "orange", own: { accent: "#eb8970", fg: "#000000" }, fonts: { body: FONT.dejavuSans, heading: FONT.dejavuSerif },
    vars: { bg: "#142a33", surface: "#1a333e", elevated: "#203b47", overlay: "#264653", line: "#264653", "line-strong": "#3a5d6b", fg: "#fdf1e3", muted: "#ecd3ac", faint: "#d8bb92", teal: "#5cc8b8", ok: "#8fd694", warn: "#e9c46a", bad: "#ff8a7a", info: "#8ab8d8" } },
  // Forest Green #2d4a2b · Sage #7d8471 · Olive #a4ac86 · Ivory #faf9f6
  { id: "forest-canopy", label: "Forest Canopy", mode: "light", accent: "green", own: { accent: "#2d4a2b", fg: "#ffffff" }, fonts: { body: FONT.freeSans, heading: FONT.freeSerif },
    vars: { bg: "#f4f3ee", surface: "#faf9f6", elevated: "#ffffff", overlay: "#ebeae2", line: "#dfe0d3", "line-strong": "#a4ac86", fg: "#1e301d", muted: "#4c5544", faint: "#555e4d", teal: "#1f6f62", ok: "#2d6a2b", warn: "#8a5a00", bad: "#b03a2e", info: "#2f5f8a" } },
  // Charcoal #36454f · Slate Gray #708090 · Light Gray #d3d3d3 · White #ffffff
  { id: "modern-minimalist", label: "Modern Minimalist", mode: "light", accent: "mono", own: { accent: "#36454f", fg: "#ffffff" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#f2f2f2", surface: "#ffffff", elevated: "#ffffff", overlay: "#e9e9e9", line: "#d3d3d3", "line-strong": "#b5b5b5", fg: "#36454f", muted: "#56636f", faint: "#5b6875", teal: "#0f6e6e", ok: "#1d6b34", warn: "#8a5a00", bad: "#b42318", info: "#2b5ea7" } },
  // Mustard #f4a900 · Terracotta #c1666b · Warm Beige #d4b896 · Chocolate #4a403a
  { id: "golden-hour", label: "Golden Hour", mode: "light", accent: "amber", own: { accent: "#865d00", fg: "#ffffff" }, fonts: { body: FONT.freeSans },
    vars: { bg: "#f8f1e6", surface: "#fdf9f2", elevated: "#fffdf8", overlay: "#efe4d2", line: "#e6d6bf", "line-strong": "#d4b896", fg: "#4a403a", muted: "#6a5a4d", faint: "#6f5f51", teal: "#1e6f66", ok: "#3f6d1f", warn: "#8a5a00", bad: "#a8474d", info: "#36609a" } },
  // Ice Blue #d4e4f7 · Steel Blue #4a6fa5 · Silver #c0c0c0 · Crisp White #fafafa
  { id: "arctic-frost", label: "Arctic Frost", mode: "light", accent: "blue", own: { accent: "#446697", fg: "#ffffff" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#edf3fa", surface: "#fafafa", elevated: "#ffffff", overlay: "#e2ecf7", line: "#d4e4f7", "line-strong": "#c0c0c0", fg: "#17263b", muted: "#43546b", faint: "#4d5d73", teal: "#0f6b74", ok: "#1d6b3a", warn: "#8a5300", bad: "#b3261e", info: "#2c5fa0" } },
  // Dusty Rose #d4a5a5 · Clay #b87d6d · Sand #e8d5c4 · Deep Burgundy #5d2e46
  { id: "desert-rose", label: "Desert Rose", mode: "light", accent: "pink", own: { accent: "#8b5343", fg: "#ffffff" }, fonts: { body: FONT.freeSans },
    vars: { bg: "#f5ebe2", surface: "#fbf5f0", elevated: "#fffaf6", overlay: "#eddccd", line: "#e8d5c4", "line-strong": "#d4a5a5", fg: "#5d2e46", muted: "#74485a", faint: "#7a5262", teal: "#1f6b66", ok: "#3d6b2a", warn: "#8a5300", bad: "#a3262e", info: "#3a5f95" } },
  // Electric Blue #0066ff · Neon Cyan #00ffff · Dark Gray #1e1e1e · White #ffffff
  { id: "tech-innovation", label: "Tech Innovation", mode: "dark", accent: "blue", own: { accent: "#5297ff", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#1e1e1e", surface: "#252525", elevated: "#2c2c2c", overlay: "#333333", line: "#333333", "line-strong": "#474747", fg: "#ffffff", muted: "#b8b8b8", faint: "#a3a3a3", teal: "#00ffff", ok: "#4ade80", warn: "#fbbf24", bad: "#f87171", info: "#66a3ff" } },
  // Fern Green #4a7c59 · Marigold #f9a620 · Terracotta #b7472a · Cream #f5f3ed
  { id: "botanical-garden", label: "Botanical Garden", mode: "light", accent: "green", own: { accent: "#426f50", fg: "#ffffff" }, fonts: { body: FONT.dejavuSans, heading: FONT.dejavuSerif },
    vars: { bg: "#f5f3ed", surface: "#fbfaf6", elevated: "#ffffff", overlay: "#ece9df", line: "#e3dfd2", "line-strong": "#c9c3b0", fg: "#1c3324", muted: "#45574a", faint: "#536356", teal: "#1f6b60", ok: "#3b6b49", warn: "#8a5a00", bad: "#b7472a", info: "#35608f" } },
  // Deep Purple #2b1e3e · Cosmic Blue #4a4e8f · Lavender #a490c2 · Silver #e6e6fa
  { id: "midnight-galaxy", label: "Midnight Galaxy", mode: "dark", accent: "violet", own: { accent: "#a895c5", fg: "#000000" }, fonts: { body: FONT.freeSans },
    vars: { bg: "#2b1e3e", surface: "#32244a", elevated: "#392a54", overlay: "#40305e", line: "#40305e", "line-strong": "#4a4e8f", fg: "#e6e6fa", muted: "#c3b8da", faint: "#b0a2cc", teal: "#6fd6d0", ok: "#7ee0a0", warn: "#f5c86a", bad: "#ff8fa3", info: "#8f94e8" } },
];

/** Scene themes: one per animated 3D background, so the scene's colours (accent, teal, info) read as that place. */
export const SCENE_THEMES: ThemeDef[] = [
  // Space: near-black indigo, violet nebula, cyan stars
  { id: "deep-space", label: "Deep Space", mode: "dark", accent: "violet", own: { accent: "#b49cff", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#05060f", surface: "#0a0d1c", elevated: "#10142a", overlay: "#161b36", line: "#1b2140", "line-strong": "#2b3360", fg: "#eef0ff", muted: "#a3a9cf", faint: "#8c92b8", teal: "#5ee0d8", ok: "#6fe0a0", warn: "#f5c86a", bad: "#ff8fa3", info: "#9aa6ff" } },
  // Clouds: pale sky, white surfaces, sky-blue and soft teal
  { id: "cloud-nine", label: "Cloud Nine", mode: "light", accent: "blue", own: { accent: "#2563c9", fg: "#ffffff" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#eef4fb", surface: "#ffffff", elevated: "#ffffff", overlay: "#e9f0f9", line: "#d6e1ee", "line-strong": "#b9c8da", fg: "#0f1a2a", muted: "#45536a", faint: "#526077", teal: "#0b7a75", ok: "#1f7a3e", warn: "#8a5a00", bad: "#b4232f", info: "#1f5fbf" } },
  // Beach: warm sand, sea teal, sunset coral
  { id: "coastline", label: "Coastline", mode: "light", accent: "cyan", own: { accent: "#0b6f86", fg: "#ffffff" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#faf5ec", surface: "#fffdf8", elevated: "#ffffff", overlay: "#f5eedf", line: "#e8dec9", "line-strong": "#cdbd9f", fg: "#1c1a16", muted: "#575044", faint: "#625a4d", teal: "#0b7373", ok: "#2b7a3a", warn: "#8a5300", bad: "#b3261e", info: "#1d63a8" } },
  // Mountains: slate dusk, glacier blue, pine teal
  { id: "alpine", label: "Alpine", mode: "dark", accent: "blue", own: { accent: "#9cc4e4", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#0c1218", surface: "#121a22", elevated: "#18222c", overlay: "#1e2a36", line: "#22303c", "line-strong": "#34465a", fg: "#e8eef3", muted: "#a6b4c0", faint: "#8d9cab", teal: "#7fd1c7", ok: "#86d9a0", warn: "#f0c674", bad: "#ff9a9a", info: "#8fb8e8" } },
  // Cyber: ink purple, hot magenta, electric cyan
  { id: "neon-grid", label: "Neon Grid", mode: "dark", accent: "pink", own: { accent: "#ff5ccf", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#0a0614", surface: "#110b22", elevated: "#17102e", overlay: "#1e153a", line: "#24183f", "line-strong": "#3a2763", fg: "#f3eaff", muted: "#c0b0dc", faint: "#a597c4", teal: "#22e6d2", ok: "#4cf08a", warn: "#ffd24a", bad: "#ff6b9a", info: "#5ab8ff" } },
  // Nebula: plum black, rose, cyan and violet gas
  { id: "nebula-bloom", label: "Nebula Bloom", mode: "dark", accent: "pink", own: { accent: "#ff7ac8", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#10081a", surface: "#170d24", elevated: "#1e122e", overlay: "#251738", line: "#2a1b40", "line-strong": "#43306a", fg: "#f7ecff", muted: "#c9b3dd", faint: "#b09cc8", teal: "#5fd8e0", ok: "#6fe0a0", warn: "#f5c86a", bad: "#ff8fa3", info: "#a98cff" } },
  // Rain: wet night slate, amber street light, cool blue rain
  { id: "rainy-night", label: "Rainy Night", mode: "dark", accent: "amber", own: { accent: "#f2b65c", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#0b1016", surface: "#10171f", elevated: "#161e28", overlay: "#1c2531", line: "#202a37", "line-strong": "#334255", fg: "#e7edf4", muted: "#a4b2c1", faint: "#8b9aab", teal: "#6ccfc4", ok: "#86d9a0", warn: "#f0c674", bad: "#ff9a9a", info: "#7fa6e6" } },
  // Underwater: abyssal teal, bright caustics, sea green and deep blue
  { id: "abyss", label: "Abyss", mode: "dark", accent: "teal", own: { accent: "#3fd6c6", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#03131a", surface: "#071b23", elevated: "#0b232c", overlay: "#102b35", line: "#12303b", "line-strong": "#1f4a57", fg: "#e2f6f6", muted: "#9cc3c6", faint: "#86adb2", teal: "#5fe0a8", ok: "#6fe0a0", warn: "#f2c66d", bad: "#ff9a8f", info: "#5aa8ff" } },
  // Dunes: pale sand, burnt orange sun, teal and blue shade
  { id: "sahara", label: "Sahara", mode: "light", accent: "orange", own: { accent: "#9a4a12", fg: "#ffffff" }, fonts: { body: FONT.freeSans },
    vars: { bg: "#f7efe1", surface: "#fcf7ee", elevated: "#fffcf6", overlay: "#f0e5d1", line: "#e7d8bd", "line-strong": "#cfb78f", fg: "#2a1f12", muted: "#5e4c36", faint: "#67553f", teal: "#0f6b66", ok: "#3f6d1f", warn: "#8a5300", bad: "#a8362a", info: "#2d5f9a" } },
  // Snow: polar night indigo, ice blue, frost teal, lavender
  { id: "polar-night", label: "Polar Night", mode: "dark", accent: "blue", own: { accent: "#a9c8ff", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#0a0f1d", surface: "#0f1526", elevated: "#151c30", overlay: "#1b233a", line: "#202a44", "line-strong": "#33405f", fg: "#eef2fb", muted: "#a9b4cc", faint: "#929db7", teal: "#7fd6d8", ok: "#86d9a0", warn: "#f0c674", bad: "#ff9aa8", info: "#b4a8f0" } },
  // Helix: lab-dark green, bioluminescent green, cyan and violet
  { id: "biolume", label: "Biolume", mode: "dark", accent: "green", own: { accent: "#5fe8a0", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#06120d", surface: "#0b1a13", elevated: "#10221a", overlay: "#152a21", line: "#183026", "line-strong": "#284a3b", fg: "#e4f5ea", muted: "#9fc4ad", faint: "#89ae98", teal: "#3fd9d0", ok: "#6fe39a", warn: "#f0c674", bad: "#ff9a9a", info: "#b28cff" } },
  // Lanterns: plum dusk, paper-lantern orange, jade and violet water
  { id: "lantern-lake", label: "Lantern Lake", mode: "dark", accent: "orange", own: { accent: "#ff9f66", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#140b13", surface: "#1b101a", elevated: "#231622", overlay: "#2b1c2a", line: "#312031", "line-strong": "#4f3650", fg: "#fbeef0", muted: "#d0b3bf", faint: "#b79aa8", teal: "#6fd6b4", ok: "#86d9a0", warn: "#f5c86a", bad: "#ff8f9c", info: "#b79cff" } },
  // Tunnel: blue-black, electric lime, cyan and blue
  { id: "hyperlane", label: "Hyperlane", mode: "dark", accent: "green", own: { accent: "#b6f23c", fg: "#000000" }, fonts: { body: FONT.dejavuSans },
    vars: { bg: "#060b14", surface: "#0b121f", elevated: "#111a2a", overlay: "#172236", line: "#1b283f", "line-strong": "#2d4062", fg: "#eaf2ff", muted: "#a3b4cf", faint: "#8b9cb8", teal: "#38e0e6", ok: "#7fe39a", warn: "#f7cf5e", bad: "#ff8f9f", info: "#6f9dff" } },
];

/** The background each scene theme was made for (Settings offers them as one-click pairs). */
export const SCENE_PAIRS: { theme: string; background: string; label: string }[] = [
  { theme: "deep-space", background: "galaxy", label: "Space" },
  { theme: "cloud-nine", background: "clouds", label: "Clouds" },
  { theme: "coastline", background: "beach", label: "Beach" },
  { theme: "alpine", background: "mountains", label: "Mountains" },
  { theme: "neon-grid", background: "cyber", label: "Cyber" },
  { theme: "ocean-depths", background: "aurora", label: "Aurora" },
  { theme: "nebula-bloom", background: "nebula", label: "Nebula" },
  { theme: "rainy-night", background: "rain", label: "Rain" },
  { theme: "abyss", background: "underwater", label: "Underwater" },
  { theme: "sahara", background: "dunes", label: "Dunes" },
  { theme: "polar-night", background: "snow", label: "Snow" },
  { theme: "biolume", background: "helix", label: "Helix" },
  { theme: "lantern-lake", background: "lanterns", label: "Lanterns" },
  { theme: "hyperlane", background: "tunnel", label: "Tunnel" },
];

export const THEMES: ThemeDef[] = [
  { id: "dark", label: "OmniForge Dark", mode: "dark", accent: "violet", vars: { bg: "#090b10", surface: "#0f1219", elevated: "#151923", overlay: "#1a1f2b", line: "#1f2430", "line-strong": "#2b3242", fg: "#e8eaf0", muted: "#9097a9", faint: "#838898", ...STATUS.dark } },
  { id: "light", label: "OmniForge Light", mode: "light", accent: "violet", vars: { bg: "#f6f7fa", surface: "#ffffff", elevated: "#ffffff", overlay: "#f0f2f7", line: "#e4e7ee", "line-strong": "#cfd4df", fg: "#12141a", muted: "#596073", faint: "#676d7b", ...STATUS.light } },
  { id: "midnight", label: "Midnight", mode: "dark", accent: "blue", vars: { bg: "#070b16", surface: "#0c1222", elevated: "#111a2e", overlay: "#16203a", line: "#1c2741", "line-strong": "#2a3757", fg: "#e6ecff", muted: "#97a3c6", faint: "#7e89a6", ...STATUS.dark } },
  { id: "nord", label: "Nord", mode: "dark", accent: "cyan", vars: { bg: "#2a303b", surface: "#2e3440", elevated: "#353c4a", overlay: "#3b4252", line: "#3b4252", "line-strong": "#4c566a", fg: "#eceff4", muted: "#c3cbd9", faint: "#a8b0c0", teal: "#8fbcbb", ok: "#a3be8c", warn: "#ebcb8b", bad: "#ec8c94", info: "#81a1c1" } },
  { id: "dracula", label: "Dracula", mode: "dark", accent: "pink", vars: { bg: "#1e1f29", surface: "#282a36", elevated: "#2e3040", overlay: "#363848", line: "#343746", "line-strong": "#44475a", fg: "#f8f8f2", muted: "#b9bcd0", faint: "#a0a3bb", teal: "#8be9fd", ok: "#50fa7b", warn: "#f1fa8c", bad: "#ff6e6e", info: "#8be9fd" } },
  { id: "solarized-dark", label: "Solarized Dark", mode: "dark", accent: "blue", vars: { bg: "#002b36", surface: "#06323e", elevated: "#0a3a47", overlay: "#0f4250", line: "#0f4250", "line-strong": "#1c5563", fg: "#eee8d5", muted: "#a9b7b8", faint: "#9baca8", teal: "#2aa198", ok: "#9bbf3a", warn: "#d9a521", bad: "#f0625c", info: "#5aa9e6" } },
  { id: "forest", label: "Forest", mode: "dark", accent: "green", vars: { bg: "#08110c", surface: "#0e1812", elevated: "#131f18", overlay: "#19281f", line: "#1b2a21", "line-strong": "#2a3b30", fg: "#e3efe6", muted: "#98ad9f", faint: "#7f9385", ...STATUS.dark } },
  { id: "high-contrast-dark", label: "High contrast (dark)", mode: "dark", accent: "amber", vars: { bg: "#000000", surface: "#0a0a0a", elevated: "#121212", overlay: "#1c1c1c", line: "#6b6b6b", "line-strong": "#9a9a9a", fg: "#ffffff", muted: "#dcdcdc", faint: "#b0b0b0", teal: "#5eead4", ok: "#6ee7a0", warn: "#ffd54a", bad: "#ff8a8a", info: "#8ec5ff" } },
  { id: "solarized-light", label: "Solarized Light", mode: "light", accent: "blue", vars: { bg: "#fdf6e3", surface: "#fffbf0", elevated: "#fffdf7", overlay: "#f3ecd6", line: "#e8e0c8", "line-strong": "#d3cab0", fg: "#073642", muted: "#4d5f66", faint: "#536e73", teal: "#1b7f78", ok: "#5b7a00", warn: "#9a6200", bad: "#c4302b", info: "#1f6fb2" } },
  { id: "paper", label: "Paper", mode: "light", accent: "orange", vars: { bg: "#f4eedf", surface: "#fbf7ec", elevated: "#fffbf2", overlay: "#ece4cf", line: "#e2d8bd", "line-strong": "#cdbf9c", fg: "#2b2318", muted: "#5c513f", faint: "#6e634e", teal: "#0f766e", ok: "#3f6d1f", warn: "#9a5a00", bad: "#b42318", info: "#1d5fa8" } },
  { id: "high-contrast-light", label: "High contrast (light)", mode: "light", accent: "blue", vars: { bg: "#ffffff", surface: "#ffffff", elevated: "#ffffff", overlay: "#efefef", line: "#6b6b6b", "line-strong": "#3d3d3d", fg: "#000000", muted: "#262626", faint: "#4d4d4d", teal: "#0b5f59", ok: "#0b6b2e", warn: "#7a4a00", bad: "#b00020", info: "#0b4fb3" } },
  // ---- Palettes from the theme-factory collection. Each keeps its named colours where they can carry text; where one cannot
  // meet CONTRAST on its own (e.g. a mid-tone accent used as text), its lightness is moved until it does and the hue is kept.
  ...PALETTE_THEMES,
  ...SCENE_THEMES,
];

export const ACCENTS: AccentDef[] = [
  { id: "violet", label: "Violet", dark: { accent: "#9d8fff", fg: "#0b0a1a" }, light: { accent: "#5b45f0", fg: "#ffffff" } },
  { id: "blue", label: "Blue", dark: { accent: "#7fb2ff", fg: "#06142b" }, light: { accent: "#1d5fd6", fg: "#ffffff" } },
  { id: "cyan", label: "Cyan", dark: { accent: "#67d8ef", fg: "#04222a" }, light: { accent: "#0b6f86", fg: "#ffffff" } },
  { id: "teal", label: "Teal", dark: { accent: "#4fe0c8", fg: "#032621" }, light: { accent: "#0b7268", fg: "#ffffff" } },
  { id: "green", label: "Green", dark: { accent: "#6fe39a", fg: "#052512" }, light: { accent: "#16753a", fg: "#ffffff" } },
  { id: "amber", label: "Amber", dark: { accent: "#ffcf5c", fg: "#2a1c00" }, light: { accent: "#8a5300", fg: "#ffffff" } },
  { id: "orange", label: "Orange", dark: { accent: "#ffa266", fg: "#2b1200" }, light: { accent: "#a8460f", fg: "#ffffff" } },
  { id: "red", label: "Red", dark: { accent: "#ff8f8f", fg: "#2b0606" }, light: { accent: "#c0262d", fg: "#ffffff" } },
  { id: "pink", label: "Pink", dark: { accent: "#ff8ccf", fg: "#2b0619" }, light: { accent: "#b51d7b", fg: "#ffffff" } },
  { id: "mono", label: "Monochrome", dark: { accent: "#e8eaf0", fg: "#0b0c10" }, light: { accent: "#1f2329", fg: "#ffffff" } },
];

/** WCAG minimums every combination must meet (rendered colours are checked in e2e). */
export const CONTRAST: { fg: Var | "accent" | "accent-fg"; bg: Var | "accent"; min: number }[] = [
  { fg: "fg", bg: "bg", min: 7 }, { fg: "fg", bg: "surface", min: 7 },
  { fg: "muted", bg: "bg", min: 4.5 }, { fg: "muted", bg: "surface", min: 4.5 }, { fg: "muted", bg: "elevated", min: 4.5 },
  { fg: "accent", bg: "bg", min: 4.5 }, { fg: "accent", bg: "surface", min: 4.5 }, { fg: "accent-fg", bg: "accent", min: 4.5 },
  // "faint" is used for real text (stat labels, hints, placeholders), so it must meet AA too
  ...(["bg", "surface", "elevated", "overlay"] as const).map((bg) => ({ fg: "faint" as const, bg, min: 4.5 })),
  ...(["ok", "warn", "bad", "info", "teal"] as const).map((v) => ({ fg: v, bg: "surface" as const, min: 3 })),
];

export const themeById = (id: string | undefined) => THEMES.find((t) => t.id === id) ?? THEMES[0]!;
export const accentById = (id: string | undefined | null) => ACCENTS.find((a) => a.id === id);
export const systemMode = (): Mode => (typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
/** "system" follows the OS between the two OmniForge themes. */
export const resolveTheme = (id: string | undefined) => (id === "system" ? themeById(systemMode()) : themeById(id));

/** User colours layered on a theme: a custom accent (used when the accent id is "custom") and a background tint. */
export interface CustomColours { customAccent?: string | null; tint?: string | null }
/** The accent id that selects `CustomColours.customAccent`. Not part of ACCENTS: that list is the fixed, pre-checked set. */
export const CUSTOM_ACCENT = "custom";
export const DEFAULT_CUSTOM_ACCENT = "#8b7bff";
/** Largest share of the tint mixed into the surfaces (it keeps each surface's lightness; the share is lowered further if any CONTRAST pair would fail). */
export const TINT_MAX = 0.6;

export interface ThemeVarsResult {
  mode: Mode; vars: Record<string, string>;
  /** the custom accent was moved (lightness only) from `from` to meet CONTRAST */ accentAdjusted?: { from: string; to: string };
  /** share of the tint actually applied (0 when none, below TINT_MAX when contrast required it) */ tintStrength?: number;
}

export function themeVars(themeId: string | undefined, accentId?: string | null, custom: CustomColours = {}): ThemeVarsResult {
  const t = resolveTheme(themeId);
  const base: Record<string, string> = { ...t.vars };
  const tint = custom.tint ? normalizeHex(custom.tint) : null;
  const pickAccent = (v: Record<string, string>): { accent: string; fg: string; adjusted?: { from: string; to: string } } => {
    if (accentId === CUSTOM_ACCENT) {
      const from = normalizeHex(custom.customAccent ?? "") ?? DEFAULT_CUSTOM_ACCENT;
      const fit = fitAccent(from, t.mode, [v.bg!, v.surface!]);
      return { accent: fit.accent, fg: fit.fg, adjusted: fit.accent !== from ? { from, to: fit.accent } : undefined };
    }
    const a = accentById(accentId);
    if (a) return a[t.mode];
    return t.own ?? accentById(t.accent)![t.mode];
  };
  let vars = base; let ac = pickAccent(base); let tintStrength = 0;
  if (tint) {
    // strongest share (in 5% steps) at which every CONTRAST pair still holds; 0 always does, as the theme itself passes
    for (let k = TINT_MAX; k > 0.001; k -= 0.05) {
      const tinted = tintSurfaces(base, tint, k); const a2 = pickAccent(tinted);
      if (!contrastFailures({ ...tinted, accent: a2.accent, "accent-fg": a2.fg }).length) { vars = tinted; ac = a2; tintStrength = Math.round(k * 100) / 100; break; }
    }
  }
  const out: Record<string, string> = { ...vars, accent: ac.accent, "accent-fg": ac.fg, "accent-soft": `color-mix(in oklab, ${ac.accent} ${t.mode === "dark" ? 16 : 11}%, transparent)` };
  if (t.fonts) { out["font-sans"] = t.fonts.body; if (t.fonts.heading) out["font-heading"] = t.fonts.heading; }
  return { mode: t.mode, vars: out, accentAdjusted: ac.adjusted, tintStrength: tint ? tintStrength : undefined };
}

const THEME_ONLY = ["font-sans", "font-heading"] as const;
/** Apply to the document and cache for the pre-paint script. */
export function applyTheme(themeId: string | undefined, accentId?: string | null, custom?: CustomColours): Mode {
  const { mode, vars } = themeVars(themeId, accentId, custom);
  const el = document.documentElement;
  el.setAttribute("data-theme", mode); el.setAttribute("data-palette", resolveTheme(themeId).id);
  for (const k of THEME_ONLY) if (!(k in vars)) el.style.removeProperty(`--${k}`);
  for (const [k, v] of Object.entries(vars)) el.style.setProperty(`--${k}`, v);
  ls.setRaw("omniforge.theme", mode); ls.setRaw("omniforge.themeVars", JSON.stringify(vars));
  return mode;
}

/** Every CONTRAST pair that a set of resolved variables fails (empty = all pass). */
export function contrastFailures(v: Record<string, string>): string[] {
  const out: string[] = [];
  for (const c of CONTRAST) { const r = contrastRatio(v[c.fg] ?? "", v[c.bg] ?? ""); if (!(r >= c.min)) out.push(`${c.fg} on ${c.bg} = ${r.toFixed(2)} < ${c.min}`); }
  return out;
}

/* ---- colour helpers (sRGB hex) ---- */
export function normalizeHex(c: string): string | null {
  const s = c.trim().toLowerCase(); const m3 = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (m3) return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`;
  return /^#[0-9a-f]{6}$/.test(s) ? s : null;
}
export const toHex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
/** sRGB mix: t = share of `b` (what the browser does when it composites `b` at opacity t over `a`). */
export function mixHex(a: string, b: string, t: number): string { const x = parseColor(a)!, y = parseColor(b)!; return toHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * t) as [number, number, number]); }
export function hexToHsl(c: string): [number, number, number] {
  const [r, g, b] = parseColor(c)!.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
export function hslToHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return toHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}
/** Black or white, whichever reads better on `c` (at least 4.58:1 for any colour). */
export const textOn = (c: string) => (contrastRatio(c, "#000000") >= contrastRatio(c, "#ffffff") ? "#000000" : "#ffffff");
/**
 * Fit an accent to a theme: keep its hue and saturation and move its lightness (up on dark themes, down on light ones) until it
 * reads at `min`:1 on every background in `on`. Always succeeds: white on a dark theme and black on a light one meet fg's 7:1.
 */
export function fitAccent(color: string, mode: Mode, on: string[], min = 4.5): { accent: string; fg: string } {
  const ok = (c: string) => on.every((b) => contrastRatio(c, b) >= min);
  let accent = normalizeHex(color) ?? DEFAULT_CUSTOM_ACCENT;
  if (!ok(accent)) {
    const [h, s, l0] = hexToHsl(accent);
    for (let i = 1; i <= 200; i++) { const l = mode === "dark" ? Math.min(1, l0 + i * 0.005) : Math.max(0, l0 - i * 0.005); accent = hslToHex(h, s, l); if (ok(accent) || l === 0 || l === 1) break; }
  }
  return { accent, fg: textOn(accent) };
}
/** Shift the background family toward a tint's hue and saturation while keeping each surface's own lightness. */
export function tintSurfaces(v: Record<string, string>, tint: string, k: number): Record<string, string> {
  const [h, s] = hexToHsl(tint); const out = { ...v };
  for (const key of ["bg", "surface", "elevated", "overlay", "line", "line-strong"] as const) { const [, , l] = hexToHsl(v[key]!); out[key] = mixHex(v[key]!, hslToHex(h, s, l), k); }
  return out;
}

/* ---- WCAG contrast (used by the e2e check and the Settings preview) ---- */
export function parseColor(c: string): [number, number, number] | null {
  const h = c.trim().match(/^#([0-9a-f]{6})$/i); if (h) return [0, 2, 4].map((i) => parseInt(h[1]!.slice(i, i + 2), 16)) as [number, number, number];
  const m = c.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export const relLuminance = ([r, g, b]: [number, number, number]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
export function contrastRatio(a: string, b: string): number { const x = parseColor(a), y = parseColor(b); if (!x || !y) return 0; const l1 = relLuminance(x), l2 = relLuminance(y); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }

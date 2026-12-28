import { systemById, type LaunchWay } from "@omniforge/core";
import type { LaunchItem } from "./library";
const retro = (id: string): LaunchWay => ({ engine: "retro", where: "browser", system: id, label: systemById(id)!.label, why: "" });
const wine: LaunchWay = { engine: "wine", where: "browser", label: "Windows layer (Wine)", why: "" };
const P = (preset: string, title: string, about: string, way: LaunchWay, settings: LaunchItem["settings"] = {}) => ({ about, item: { id: `preset-${preset}`, preset, name: title, size: 0, title, way, settings, addedAt: 0, playedAt: 0 } satisfies LaunchItem });
/** Free programs that start with one click, one for each engine. */
export const PRESETS = [
  P("mikeos", "MikeOS", "A small operating system written in assembly", { engine: "pc", where: "browser", media: "floppy", label: "PC in the browser", why: "" }, { memoryMb: 32 }),
  P("winemine", "Minesweeper for Windows", "Wine's own copy, a real Windows program", wine, { program: "winemine.exe" }),
  P("windesk", "Windows-style desktop", "Wine's desktop with Notepad, WordPad, the registry editor and a file manager", wine, { desktop: true, resolution: "1024x768" }),
  P("dos", "DOS prompt", "DOSBox, ready for commands", { engine: "dos", where: "browser", label: "DOSBox", why: "" }),
  P("2048", "2048", "The sliding number puzzle", retro("2048")),
  P("anarch", "Anarch", "A free first-person shooter", retro("anarch")),
  P("mrboom", "Mr.Boom", "Bombs and mazes, up to 8 players", retro("mrboom")),
];

/** Every console, computer and fantasy console the browser engines can emulate, with the file types each one opens. */
export type RetroEngine = "ejs" | "rae";
export interface RetroSystem {
  id: string; label: string; group: "Nintendo" | "Sega" | "Sony" | "Atari" | "Arcade" | "Handheld" | "Computer" | "Game engine" | "Fantasy console";
  engine: RetroEngine; core: string; exts: string[];
  /** Firmware the user must add. `required` false = it runs without, with less compatibility. */
  bios?: { files: string[]; required: boolean };
  /** Runs with no file at all (the game is the core). */
  standalone?: boolean;
  /** The core's licence allows free, non-commercial use only. */
  nonCommercial?: boolean;
  note?: string;
}
const s = (id: string, label: string, group: RetroSystem["group"], engine: RetroEngine, core: string, exts: string, extra: Partial<RetroSystem> = {}): RetroSystem => ({ id, label, group, engine, core, exts: exts ? exts.split(" ") : [], ...extra });
const NC = { nonCommercial: true };

export const RETRO_SYSTEMS: RetroSystem[] = [
  s("nes", "NES / Famicom", "Nintendo", "ejs", "fceumm", "nes unf unif fds"),
  s("snes", "Super Nintendo", "Nintendo", "ejs", "snes9x", "sfc smc swc fig bs st", NC),
  s("n64", "Nintendo 64", "Nintendo", "ejs", "mupen64plus_next", "z64 n64 v64", { note: "Needs a fast device; heavy games run below full speed" }),
  s("gb", "Game Boy / Color", "Handheld", "ejs", "gambatte", "gb gbc sgb"),
  s("gba", "Game Boy Advance", "Handheld", "ejs", "mgba", "gba agb"),
  s("nds", "Nintendo DS", "Handheld", "ejs", "melonds", "nds dsi", { bios: { files: ["bios7.bin", "bios9.bin", "firmware.bin"], required: false }, note: "Needs a fast device" }),
  s("vb", "Virtual Boy", "Nintendo", "ejs", "beetle_vb", "vb vboy"),
  s("gw", "Game & Watch", "Handheld", "rae", "gw", "mgw"),
  s("md", "Mega Drive / Genesis", "Sega", "ejs", "genesis_plus_gx", "md gen smd 68k sgd", NC),
  s("sms", "Master System", "Sega", "ejs", "smsplus", "sms sg"),
  s("gg", "Game Gear", "Handheld", "ejs", "genesis_plus_gx", "gg", NC),
  s("32x", "Sega 32X", "Sega", "ejs", "picodrive", "32x", NC),
  s("segacd", "Sega CD / Mega-CD", "Sega", "ejs", "genesis_plus_gx", "", { ...NC, bios: { files: ["bios_CD_U.bin", "bios_CD_E.bin", "bios_CD_J.bin"], required: true } }),
  s("saturn", "Sega Saturn", "Sega", "ejs", "yabause", "", { bios: { files: ["saturn_bios.bin"], required: false }, note: "Slow in a browser" }),
  s("psx", "PlayStation", "Sony", "ejs", "pcsx_rearmed", "pbp ecm", { bios: { files: ["scph5501.bin", "scph5500.bin", "scph5502.bin"], required: false }, note: "Works with a built-in replacement BIOS; your own BIOS file improves compatibility" }),
  s("a26", "Atari 2600", "Atari", "ejs", "stella2014", "a26"),
  s("a52", "Atari 5200", "Atari", "ejs", "a5200", "a52"),
  s("a78", "Atari 7800", "Atari", "ejs", "prosystem", "a78"),
  s("lynx", "Atari Lynx", "Handheld", "ejs", "handy", "lnx lyx", { bios: { files: ["lynxboot.img"], required: true } }),
  s("jaguar", "Atari Jaguar", "Atari", "ejs", "virtualjaguar", "j64 jag"),
  s("arcade", "Arcade (FinalBurn Neo)", "Arcade", "ejs", "fbneo", "", { ...NC, note: "Arcade games are .zip sets that must match this version of FinalBurn Neo" }),
  s("mame", "Arcade (MAME 2003-Plus)", "Arcade", "ejs", "mame2003_plus", "", { ...NC, note: "Arcade games are .zip sets that must match MAME 0.78" }),
  s("pce", "PC Engine / TurboGrafx-16", "Computer", "ejs", "mednafen_pce", "pce sgx"),
  s("pcfx", "PC-FX", "Computer", "ejs", "mednafen_pcfx", "", { bios: { files: ["pcfx.rom"], required: true } }),
  s("3do", "3DO", "Computer", "ejs", "opera", "", { ...NC, bios: { files: ["panafz1.bin"], required: true } }),
  s("ngp", "Neo Geo Pocket", "Handheld", "ejs", "mednafen_ngp", "ngp ngc npc"),
  s("ws", "WonderSwan", "Handheld", "ejs", "mednafen_wswan", "ws wsc pc2"),
  s("coleco", "ColecoVision", "Computer", "ejs", "gearcoleco", "col cv", { bios: { files: ["colecovision.rom"], required: true } }),
  s("c64", "Commodore 64", "Computer", "ejs", "vice_x64", "d64 t64 prg crt g64 d71 d81 p00 nib"),
  s("c128", "Commodore 128", "Computer", "ejs", "vice_x128", ""),
  s("vic20", "Commodore VIC-20", "Computer", "ejs", "vice_xvic", "20 40 60 a0 b0"),
  s("plus4", "Commodore Plus/4", "Computer", "ejs", "vice_xplus4", ""),
  s("pet", "Commodore PET", "Computer", "ejs", "vice_xpet", ""),
  s("amiga", "Commodore Amiga", "Computer", "ejs", "puae", "adf adz dms ipf hdf lha uae", { bios: { files: ["kick34005.A500", "kick40068.A1200"], required: false }, note: "Uses the free AROS replacement ROM unless you add a Kickstart file" }),
  s("zx", "ZX Spectrum", "Computer", "ejs", "fuse", "tzx z80 szx scl trd"),
  s("zx81", "Sinclair ZX81", "Computer", "ejs", "81", "p 81 p81 t81"),
  s("cpc", "Amstrad CPC", "Computer", "ejs", "cap32", "cdt cpr voc"),
  s("mac", "Macintosh Plus (System 1 to 7)", "Computer", "rae", "minivmac", "hfs hfv", { bios: { files: ["MacII.ROM", "vMac.ROM", "MinivMacBootv2.dsk"], required: true }, note: "Needs a Macintosh ROM file from a Mac you own" }),
  s("odyssey2", "Magnavox Odyssey² / Videopac", "Computer", "rae", "o2em", "", { bios: { files: ["o2rom.bin"], required: true } }),
  s("vectrex", "Vectrex", "Computer", "rae", "vecx", "vec"),
  s("x1", "Sharp X1", "Computer", "rae", "x1", "dx1 2d 2hd tfd d88 88d", { bios: { files: ["IPLROM.X1", "IPLROM.X1T"], required: true } }),
  s("pc88", "NEC PC-8800", "Computer", "rae", "quasi88", "u88", { bios: { files: ["n88.rom", "n88_0.rom", "n88_1.rom", "n88_2.rom", "n88_3.rom", "n88n.rom", "disk.rom"], required: true } }),
  s("bk", "Elektronika BK-0010", "Computer", "rae", "bk", "bkd"),
  s("arduboy", "Arduboy", "Handheld", "rae", "arduous", "hex arduboy"),
  s("uzebox", "Uzebox", "Handheld", "rae", "uzem", "uze"),
  s("j2me", "Java phone games (J2ME)", "Handheld", "rae", "squirreljme", "jad kjx sqc", { note: "Early emulator: simple MIDlets only" }),
  s("chip8", "CHIP-8 / SuperCHIP", "Computer", "rae", "jaxe", "ch8 sc8 xo8"),
  s("tic80", "TIC-80", "Fantasy console", "rae", "tic80", "tic"),
  s("wasm4", "WASM-4", "Fantasy console", "rae", "wasm4", ""),
  s("uw8", "MicroW8", "Fantasy console", "rae", "uw8", "uw8"),
  s("lowresnx", "LowRes NX", "Fantasy console", "rae", "lowresnx", "nx"),
  s("vaporspec", "Vaporspec", "Fantasy console", "rae", "vaporspec", "vaporbin"),
  s("pico8", "PICO-8 carts", "Fantasy console", "rae", "retro8", "p8", { note: "Unofficial player: many carts do not run" }),
  s("lutro", "Lutro (LÖVE subset)", "Game engine", "rae", "lutro", "lutro lua"),
  s("doom", "Doom engine", "Game engine", "ejs", "prboom", "wad iwad pwad"),
  s("wolf3d", "Wolfenstein 3D engine", "Game engine", "rae", "ecwolf", "wl6 n3d sod sdm wl1 pk3"),
  s("quake", "Quake engine", "Game engine", "rae", "tyrquake", "pak"),
  s("quake2", "Quake II engine", "Game engine", "rae", "vitaquake2", "", { note: "Add the game's baseq2 folder as a .zip" }),
  s("cavestory", "Cave Story engine", "Game engine", "rae", "nxengine", "", { note: "Add the freeware game's folder as a .zip" }),
  s("vgm", "Game music player", "Game engine", "rae", "gme", "nsf nsfe spc gbs vgm vgz hes kss sap ay gym"),
  s("2048", "2048", "Game engine", "rae", "2048", "", { standalone: true }),
  s("anarch", "Anarch (free Doom-like)", "Game engine", "rae", "anarch", "", { standalone: true }),
  s("mrboom", "Mr.Boom (Bomberman-like)", "Game engine", "rae", "mrboom", "", { standalone: true }),
  s("craft", "Craft (Minecraft-like)", "Game engine", "rae", "craft", "", { standalone: true }),
  s("dice", "DICE (discrete-logic arcade)", "Arcade", "rae", "dice", ""),
  s("gong", "Gong (Pong)", "Game engine", "rae", "gong", "", { standalone: true }),
  s("xrick", "xrick (Rick Dangerous engine)", "Game engine", "rae", "xrick", "", { standalone: true, note: "Needs its data.zip" }),
  s("jnb", "Jump 'n Bump", "Game engine", "rae", "jumpnbump", "", { note: "Needs jumpbump.dat" }),
];
export const systemById = (id: string): RetroSystem | undefined => RETRO_SYSTEMS.find((x) => x.id === id);
export const systemsForExt = (ext: string): RetroSystem[] => RETRO_SYSTEMS.filter((x) => x.exts.includes(ext));

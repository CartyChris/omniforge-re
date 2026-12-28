/** Identifies a chosen file, looking inside a zip and at the program it holds. */
import { unzipSync } from "fflate";
import { identifyProgram, type LaunchInfo } from "./identify.js";
import { programsInZip, zipEntries } from "./prepare.js";

export interface Inspected { info: LaunchInfo; /** Programs in a zip, the likeliest first. */ programs: string[] }
/** Largest zip that is opened to look inside: the whole file has to fit in the page's memory. */
export const MAX_ZIP = 1_500_000_000;
const HEAD = 72 * 1024;
export async function inspectFile(file: Blob, name: string): Promise<Inspected> {
  const head = new Uint8Array(await file.slice(0, HEAD).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b) || file.size > MAX_ZIP) return { info: identifyProgram({ name, size: file.size, head }), programs: [] };
  const all = new Uint8Array(await file.arrayBuffer()); const entries = zipEntries(all);
  const info = identifyProgram({ name, size: file.size, head, entries }); const programs = programsInZip(entries, name);
  return { info: info.kind === "archive" && programs[0] ? withProgram(info, all, programs[0]) : info, programs: info.kind === "archive" ? programs : [] };
}
/** The zip's own title, with the engines that suit one program inside it. */
function withProgram(zip: LaunchInfo, all: Uint8Array, program: string): LaunchInfo {
  const b = Object.values(unzipSync(all, { filter: (f) => f.name.replace(/\\/g, "/") === program }))[0]; if (!b) return zip;
  const p = identifyProgram({ name: program, size: b.length, head: b.subarray(0, HEAD) });
  return p.ways.length ? { ...p, detail: `${p.detail}, in a zip (${zip.detail})` } : zip;
}
export async function inspectInZip(file: Blob, name: string, program: string): Promise<LaunchInfo> {
  const all = new Uint8Array(await file.arrayBuffer()); return withProgram(identifyProgram({ name, size: file.size, head: all.subarray(0, HEAD), entries: zipEntries(all) }), all, program);
}

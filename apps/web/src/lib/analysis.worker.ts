/// <reference lib="webworker" />
import { browserStructureExtractor } from "@omniforge/structure/browser";
import { detectArchive, investigateSource, readUpload, type InputFile, type PackageAnalysis } from "@omniforge/core";
import { installNativeSecretScan } from "@omniforge/core/secretscan-wasm";
import { secretScanEngineName } from "@omniforge/core";
import { publicUrl } from "./assets";

// secret scanning of uploaded code on the Rust/WebAssembly engine (a worker may compile WebAssembly synchronously)
installNativeSecretScan();

// grammars are fetched from /tree-sitter/ only when the upload contains Python, Go, Java, Rust, C# or JS/TS source
const structure = browserStructureExtractor(publicUrl(`${import.meta.env.BASE_URL}tree-sitter/`));

type In = { id: string; name: string; kind: "files" | "archive" | "folder"; origin: string; files: { path: string; data: ArrayBuffer; archive?: boolean }[] };

self.onmessage = async (e: MessageEvent<In>) => {
  const { id, name, kind, origin, files } = e.data;
  const post = (m: unknown) => (self as unknown as Worker).postMessage({ id, ...(m as object) });
  try {
    const inputs: InputFile[] = [];
    const notes: string[] = [];
    let total = 0;
    let pkg: PackageAnalysis | undefined;
    for (const f of files) {
      const bytes = new Uint8Array(f.data);
      if (detectArchive(bytes, f.path)) post({ type: "progress", message: `Extracting ${f.path}…` });
      const up = await readUpload(f.path, bytes, { whole: files.length === 1 }); // a file on its own may be an app package (APK, IPA, JAR, .deb…)
      if (up.package) { pkg = up.package; post({ type: "progress", message: `Reading ${pkg.label}…` }); }
      for (const i of up.inputs) { total += i.data.byteLength; inputs.push(i); }
      notes.push(...up.notes);
      if (total > 600_000_000) { notes.push("Stopped reading: total size limit (600 MB) reached."); break; }
    }
    post({ type: "progress", message: `Analysing ${inputs.length} file(s)… (secret scanning: ${secretScanEngineName() === "rust-wasm" ? "Rust/WebAssembly engine" : "JavaScript engine"})` });
    const inv = await investigateSource(name, inputs, { kind: kind === "archive" ? "archive" : kind === "folder" ? "folder" : "files", origin, structure, package: pkg });
    inv.limitations.push(...notes);
    post({ type: "done", inv });
  } catch (err) {
    post({ type: "error", message: (err as Error).message });
  }
};

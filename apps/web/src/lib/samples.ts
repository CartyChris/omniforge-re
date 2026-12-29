/**
 * The files behind "Or try a sample" on the Analyze page. They are made by packages/core/test/samples.ts, sit in public/samples and are
 * fetched when one is pressed; the one-file edition carries them inside.
 */
import type { PickedFile } from "./analyze";
import { publicUrl } from "./assets";

export interface Sample { file: string; label: string; /** What it shows, in a few words. */ about: string; /** The tab that shows it best. */ tab: string }
export const SAMPLES: Sample[] = [
  { file: "pocket-garden.apk", label: "Android app", about: "What it may access, who can open it and what it is built with", tab: "app" },
  { file: "pocket-garden.har", label: "API recording", about: "Recorded web traffic (HAR) turned into endpoints with their fields", tab: "apis" },
  { file: "pocket-garden-requirements.pdf", label: "Requirements PDF", about: "Numbered requirements and a user story, found and grouped", tab: "features" },
  { file: "watering.min.js", label: "Minified script", about: "Squeezed JavaScript, ready for readable names", tab: "files" },
  { file: "recipe-box.zip", label: "Desktop app", about: "An Electron app with a risky window setting", tab: "app" },
];

/** The sample as the file picker would hand it over. */
export async function pickSample(s: Sample): Promise<PickedFile[]> {
  const res = await fetch(publicUrl(`samples/${s.file}`)); if (!res.ok) throw new Error(`The sample could not be loaded (HTTP ${res.status}).`);
  return [{ path: s.file, file: new File([await res.arrayBuffer()], s.file) }];
}

/** Remake sources that need more than the existing analysis entry points: a GitHub repo → investigation, a screenshot → investigation. */
import { collect, investigateSource, investigationFromScreenshot, parseScreenshotSpec, SCREENSHOT_PROMPT, uid, userContent, type Investigation, type ScreenshotSpec } from "@omniforge/core";
import { useApp } from "./store";
import { loadProviders, pickModel } from "./ai";
import { fetchRepoSnapshot } from "./repoSnapshot";
import { ghToken } from "./github";

/** Download a repository through the existing Repo Rip path and analyse its source like an upload. */
export async function analyzeRepoForRemake(url: string, o: { useToken?: boolean; onProgress?: (m: string) => void; signal?: AbortSignal } = {}): Promise<Investigation> {
  const token = o.useToken ? await ghToken() : undefined;
  o.onProgress?.("Downloading repository…");
  const snap = await fetchRepoSnapshot(url, { token, signal: o.signal, onProgress: (n, total) => o.onProgress?.(`Downloading repository… ${n}${total ? `/${total}` : ""} files`) });
  o.onProgress?.("Analysing source…");
  const inv = await investigateSource(`${snap.ref.owner}/${snap.ref.repo}`, snap.files.map((f) => ({ ...f, origin: snap.ref.webUrl, provenance: "recovered" as const })), { kind: "repo", origin: snap.ref.webUrl });
  useApp.getState().saveInvestigation(inv);
  return inv;
}

/** The vision-capable model that would describe a screenshot, or null (shown to the user as "needs a vision model"). */
export const visionModel = () => { const p = pickModel("vision"); return p && p.model.capabilities.includes("vision") ? p.model : null; };

/** Ask a vision model to describe one screen. Throws with what to do when no such model is connected. */
export async function describeScreen(image: { name: string; dataUrl: string }, o: { signal?: AbortSignal; onText?: (t: string) => void } = {}): Promise<{ spec: ScreenshotSpec; model: string }> {
  const model = visionModel();
  if (!model) throw new Error("Describing a screenshot needs a vision-capable model. Connect one in AI Studio → Providers (e.g. Claude, GPT-4o/5, Gemini, or a local LLaVA/Qwen-VL).");
  const { providers } = await loadProviders();
  const prov = providers.find((p) => p.id === model.provider); if (!prov) throw new Error(`Provider ${model.provider} is not available.`);
  const m = /^data:([^;,]+);base64,/.exec(image.dataUrl);
  let text = "";
  const r = await collect((async function* () { for await (const e of prov.chat({ model: model.id, messages: [{ role: "user", content: userContent(SCREENSHOT_PROMPT, [{ name: image.name, mediaType: m?.[1] ?? "image/png", data: image.dataUrl }]) }], maxTokens: 4096, signal: o.signal })) { if (e.type === "text") o.onText?.((text += e.text)); yield e; } })());
  const spec = parseScreenshotSpec(r.text);
  if (!spec.summary && !spec.layout && !spec.features?.length) throw new Error("The model did not return a usable description of the screenshot.");
  return { spec, model: model.name ?? model.id };
}

/** Describe the screenshot, then turn that into an (inferred) investigation the rebuild planner can use. */
export async function screenshotInvestigation(image: { name: string; dataUrl: string }, o: { signal?: AbortSignal; onText?: (t: string) => void } = {}): Promise<Investigation> {
  const { spec, model } = await describeScreen(image, o);
  const inv = investigationFromScreenshot({ name: spec.title ? `${spec.title} (screenshot)` : image.name, imageName: image.name, spec, model });
  useApp.getState().saveInvestigation({ ...inv, id: inv.id || uid("inv") });
  return inv;
}

/**
 * Screenshots dropped on Analyze: each one is measured on this device (size, main colours) and, when a vision model is
 * connected, described by it; all of them become one investigation. Without such a model the measurements are still saved,
 * together with what to connect to get the rest.
 */
import { toast } from "sonner";
import { ATTACHMENT_LIMITS, dominantColors, investigationFromScreenshots, uid, type ScreenInput } from "@omniforge/core";
import type { PickedFile } from "./analyze";
import { imageAttachment } from "./attachments";
import { describeScreen, visionModel } from "./remake";
import { useApp } from "./store";

const TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", bmp: "image/bmp" };
const typeOf = (p: PickedFile) => TYPE[p.path.split(".").pop()!.toLowerCase()];
/** Pictures in one go; every description is a request to a model that may cost money. */
export const MAX_SCREENS = 20;

/** True when everything the user picked is a picture. A folder with code AND pictures stays a source analysis. */
export const isScreenshots = (picked: PickedFile[]) => picked.length > 0 && picked.every((p) => typeOf(p));

/** What to connect, in one sentence. */
export function visionHelp(): string {
  const { settings, models } = useApp.getState();
  return settings.localOnly && models.some((m) => m.capabilities.includes("vision"))
    ? "Your vision-capable models are cloud models and local-only mode is on. Turn that mode off in Settings, or install a local vision model such as LLaVA or Qwen-VL, then analyze the pictures again."
    : "To read text, layout and features, connect a vision-capable model in AI Studio → Providers (e.g. Claude, GPT, Gemini, or a local LLaVA or Qwen-VL), then analyze the pictures again.";
}

/** Size and main colours, read from a small copy of the picture. Nothing leaves the device. */
export async function measure(file: Blob): Promise<Pick<ScreenInput, "width" | "height" | "colors">> {
  const bmp = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 256 / Math.max(bmp.width, bmp.height)), w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true }); if (!ctx) return { width: bmp.width, height: bmp.height };
    ctx.imageSmoothingEnabled = false; // smoothing would invent colours between the real ones
    ctx.drawImage(bmp, 0, 0, w, h);
    return { width: bmp.width, height: bmp.height, colors: dominantColors(ctx.getImageData(0, 0, w, h).data) };
  } finally { bmp.close(); }
}

/** One picture → what was measured and described. A failure is kept as text, so that one bad picture does not stop the others. */
async function readScreen(p: PickedFile, describe: boolean, signal: AbortSignal): Promise<ScreenInput> {
  const out: ScreenInput = { imageName: p.path };
  if (p.file.size > ATTACHMENT_LIMITS.maxImageInputBytes) return { ...out, error: `not read: it is over ${Math.round(ATTACHMENT_LIMITS.maxImageInputBytes / 1048576)} MB` };
  try { Object.assign(out, await measure(p.file)); } catch { return { ...out, error: "it could not be opened as a picture" }; }
  if (!describe) return out;
  try {
    const type = typeOf(p)!, a = await imageAttachment(p.file, p.path, type); if (a.error || !a.data) throw new Error(a.error ?? "it could not be prepared for the model");
    Object.assign(out, await describeScreen({ name: p.path, dataUrl: `data:${a.mediaType};base64,${a.data}` }, { signal }));
  } catch (e) { signal.throwIfAborted(); out.error = `not described: ${(e as Error).message}`; }
  return out;
}

/** Analyze one or more screenshots as a job, like any other upload. Returns the job id at once. */
export function analyzeScreenshots(picked: PickedFile[], name?: string): string {
  const app = useApp.getState(), jobId = uid("job"), abort = new AbortController(), list = picked.slice(0, MAX_SCREENS), n = list.length;
  const label = name ?? (picked.length === 1 ? picked[0]!.path : `${picked.length} screenshots`), model = visionModel();
  app.startJob({ id: jobId, kind: "source", label, targets: picked.slice(0, 5).map((p) => p.path), abort });
  app.logJob(jobId, model ? `Describing ${n} screenshot(s) with ${model.name ?? model.id}` : `No vision model is connected, so only size and colours are read. ${visionHelp()}`, model ? "info" : "warn");
  void (async () => {
    try {
      const screens: ScreenInput[] = [];
      for (const [i, p] of list.entries()) {
        useApp.getState().patchJob(jobId, { stage: `${model ? "Describing" : "Measuring"} ${p.path} (${i + 1} of ${n})`, progress: 0.05 + (0.9 * i) / n });
        const s = await readScreen(p, !!model, abort.signal); abort.signal.throwIfAborted();
        if (s.error) useApp.getState().logJob(jobId, `${p.path}: ${s.error}`, "warn");
        screens.push(s);
      }
      if (!screens.some((s) => s.width)) throw new Error(n === 1 ? `${list[0]!.path}: ${screens[0]!.error}` : "None of these pictures could be opened.");
      const inv = investigationFromScreenshots({ name: label, screens }), described = screens.filter((s) => s.spec).length;
      if (!model) inv.limitations.push(visionHelp());
      if (picked.length > n) inv.limitations.unshift(`Only the first ${MAX_SCREENS} of ${picked.length} pictures were analysed.`);
      useApp.getState().saveInvestigation(inv);
      useApp.getState().patchJob(jobId, { status: "done", progress: 1, endedAt: Date.now(), investigationId: inv.id, stage: "Done", counts: { pages: inv.pages.length, assets: 0, evidence: inv.evidence.length } });
      if (described) toast.success(`Described ${described} of ${n} screenshot(s) · ${inv.features.length} features`); else toast.info(model ? "The pictures were measured, but the model could not describe them. See the log." : `Size and colours were read. ${visionHelp()}`);
    } catch (e) {
      if (abort.signal.aborted) return; // Cancel already marked the job
      useApp.getState().patchJob(jobId, { status: "error", error: (e as Error).message, endedAt: Date.now() });
    }
  })();
  return jobId;
}

/** Browser side of composer attachments: decode → downscale/re-encode with the plans from core → base64. */
import { ATTACHMENT_LIMITS, base64Bytes, classifyAttachment, fmtBytes, nextImageAttempt, planImage, textAttachment, uid, type ComposerAttachment, type ImagePlan } from "@omniforge/core";

const toBase64 = (buf: ArrayBuffer) => {
  const u = new Uint8Array(buf); let s = ""; const CH = 0x8000;
  for (let i = 0; i < u.length; i += CH) s += String.fromCharCode(...u.subarray(i, i + CH));
  return btoa(s);
};

async function decode(file: Blob): Promise<{ draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bmp = await createImageBitmap(file);
    return { width: bmp.width, height: bmp.height, draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h), close: () => bmp.close() };
  }
  const url = URL.createObjectURL(file);
  const img = new Image(); img.src = url; await img.decode();
  return { width: img.naturalWidth, height: img.naturalHeight, draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h), close: () => URL.revokeObjectURL(url) };
}

async function encode(src: Awaited<ReturnType<typeof decode>>, plan: ImagePlan): Promise<Blob> {
  const canvas = document.createElement("canvas"); canvas.width = plan.width; canvas.height = plan.height;
  const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("This browser can't resize images (no 2D canvas).");
  if (plan.format === "image/jpeg") { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, plan.width, plan.height); } // JPEG has no alpha
  ctx.imageSmoothingQuality = "high"; src.draw(ctx, plan.width, plan.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, plan.format, plan.quality));
  if (!blob) throw new Error("The browser could not encode the resized image.");
  return blob;
}

/** One image file → an image attachment that fits the limits (or an attachment with an `error`, never a silent drop). */
export async function imageAttachment(file: File, name: string, mediaType: string, source?: ComposerAttachment["source"]): Promise<ComposerAttachment> {
  const base: ComposerAttachment = { id: uid("att"), kind: "image", name, mediaType, bytes: file.size, originalBytes: file.size, source };
  if (file.size > ATTACHMENT_LIMITS.maxImageInputBytes) return { ...base, error: `Image is ${fmtBytes(file.size)} — over the ${fmtBytes(ATTACHMENT_LIMITS.maxImageInputBytes)} limit` };
  let src: Awaited<ReturnType<typeof decode>> | undefined;
  try {
    src = await decode(file);
    let plan: ImagePlan | null = planImage({ width: src.width, height: src.height, bytes: file.size, mediaType });
    if (plan.passthrough) return { ...base, data: toBase64(await file.arrayBuffer()), width: src.width, height: src.height, originalWidth: src.width, originalHeight: src.height };
    let blob: Blob | undefined; let used: ImagePlan = plan;
    for (let i = 0; plan && i < 12; i++) { used = plan; blob = await encode(src, plan); plan = nextImageAttempt(plan, blob.size); }
    if (!blob || blob.size > ATTACHMENT_LIMITS.maxImageBytes) return { ...base, error: `Couldn't shrink the image below ${fmtBytes(ATTACHMENT_LIMITS.maxImageBytes)}` };
    const data = toBase64(await blob.arrayBuffer());
    return { ...base, mediaType: used.format, data, bytes: base64Bytes(data), width: used.width, height: used.height, originalWidth: src.width, originalHeight: src.height, note: used.reason };
  } catch (e) {
    return { ...base, error: `Couldn't read the image: ${(e as Error).message || "unsupported or corrupt file"}` };
  } finally { src?.close(); }
}

/** Any file → an attachment (image, text or a plain file chip). */
export async function fileToAttachment(file: File, name = file.name || "file", source?: ComposerAttachment["source"]): Promise<ComposerAttachment> {
  const c = classifyAttachment(name, file.type);
  if (c.kind === "image") return imageAttachment(file, name, c.mediaType, source);
  if (c.kind === "text") {
    // read at most a little over the limit so a 1 GB log doesn't freeze the tab
    const head = file.size > ATTACHMENT_LIMITS.maxTextBytes * 2 ? file.slice(0, ATTACHMENT_LIMITS.maxTextBytes * 2) : file;
    try { return textAttachment(uid("att"), name, await head.text(), { mediaType: c.mediaType, originalBytes: file.size, source }); }
    catch (e) { return { id: uid("att"), kind: "text", name, mediaType: c.mediaType, bytes: file.size, originalBytes: file.size, error: `Couldn't read the file: ${(e as Error).message}`, source }; }
  }
  return { id: uid("att"), kind: "file", name, mediaType: c.mediaType, bytes: file.size, originalBytes: file.size, note: c.note ?? "Not an image or text file — the model can't read it directly", source };
}

/** A name for a pasted screenshot ("Pasted image 14-03-07.png"). */
export function pastedName(file: File, n: number) {
  if (file.name && !/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)) return file.name;
  const ext = (file.type.split("/")[1] ?? "png").replace("jpeg", "jpg");
  const t = new Date(); const p = (x: number) => String(x).padStart(2, "0");
  return `Pasted image ${p(t.getHours())}-${p(t.getMinutes())}-${p(t.getSeconds())}${n ? `-${n + 1}` : ""}.${ext}`;
}

/**
 * Composer attachments: what a pasted / dropped / picked file becomes before it reaches a model.
 *
 *  • images (screenshots, photos) → an `ImageAttachment` (base64), downscaled so the longest side is ≤ 1568 px and the
 *    bytes stay under a cap. PNG stays PNG (screenshots and text stay crisp), JPEG stays JPEG (photos); anything that
 *    has to be re-encoded and is still too large falls back to JPEG at decreasing quality, then to a smaller size.
 *  • text-like files (code, Markdown, JSON, CSV, logs…) → text, size-limited, sent fenced as untrusted data.
 *  • anything else → kept as a file chip with an honest note; it is never silently dropped.
 *
 * Everything here is pure (no DOM): the browser does the pixel work with these plans, and tests check the plans.
 */
import type { ImageAttachment, ModelInfo } from "./types.js";
import { untrusted } from "./untrusted.js";

export type AttachmentKind = "image" | "text" | "file";

export interface ComposerAttachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  mediaType: string;
  /** Size as it will be sent (after any downscale / truncation). */
  bytes: number;
  /** Size of what the user gave us. */
  originalBytes: number;
  /** image: raw base64, no `data:` prefix. */
  data?: string;
  width?: number;
  height?: number;
  originalWidth?: number;
  originalHeight?: number;
  /** text: the (possibly truncated) content. */
  text?: string;
  truncated?: boolean;
  /** Short human note shown on the chip ("downscaled from 3024×1964", "first 200 KB"). */
  note?: string;
  /** Set when the file could not be used (shown on the chip, never hidden). */
  error?: string;
  /** Where it came from (for analytics-free UI hints only). */
  source?: "paste" | "drop" | "pick";
}

export const ATTACHMENT_LIMITS = {
  /** Longest image side sent to a model. Anthropic recommends ≤ 1568 px; larger images are resized by the provider anyway. */
  maxImageSide: 1568,
  /** Raw bytes per image; base64 adds a third, so this keeps each image under the 5 MB most providers accept. */
  maxImageBytes: 3_750_000,
  /** Images larger than this are refused before decoding (protects the tab from huge decodes). */
  maxImageInputBytes: 40 * 1024 * 1024,
  maxImages: 10,
  /** Per text file, and in total across text files of one message. */
  maxTextBytes: 200_000,
  maxTextTotal: 400_000,
  maxFiles: 50,
} as const;
export type AttachmentLimits = { -readonly [K in keyof typeof ATTACHMENT_LIMITS]: number };

const IMAGE_MIME = /^image\/(?:png|jpeg|jpg|webp|gif)$/i;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
const UNSUPPORTED_IMAGE = /^image\/(?:heic|heif|tiff|bmp|x-icon|vnd\.microsoft\.icon|avif)$/i;
const UNSUPPORTED_IMAGE_EXT = /\.(?:heic|heif|tiff?|bmp|ico|avif|psd)$/i;
/** Files that are read as an app package only when they are analysed on their own. */
const APP_PACKAGE_EXT = /\.(?:apk|aab|apks|apkm|xapk|ipa|jar|war|ear|crx|xpi|vsix|deb|rpm|appimage|snap|flatpak|whl|egg|pyz|nupkg|asar|exe|dll)$/i;
/** Code, docs, data and logs. SVG is XML text (models read it as code, not pixels). */
export const TEXT_FILE_EXT = /\.(?:[cm]?[jt]sx?|json[c5]?|ndjson|jsonl|md|mdx|markdown|txt|text|log|out|err|html?|css|scss|sass|less|py|pyi|go|rs|java|kt|kts|swift|rb|php|cs|fs|c|h|cc|cpp|hpp|m|mm|sh|bash|zsh|fish|ps1|bat|ya?ml|toml|xml|svg|sql|graphql|gql|proto|ini|cfg|conf|env\.example|csv|tsv|vue|svelte|astro|lua|dart|r|scala|clj|ex|exs|erl|hs|ml|elm|zig|nim|tf|hcl|gradle|properties|lock|diff|patch|rst|tex|org|adoc|http|rest|plist)$/i;
const TEXT_NAMES = /(?:^|\/)(?:Dockerfile|Makefile|Procfile|Gemfile|Rakefile|Brewfile|Justfile|LICENSE|README|CHANGELOG|\.gitignore|\.dockerignore|\.editorconfig|\.npmrc|\.nvmrc)$/i;
const TEXT_MIME = /^(?:text\/|application\/(?:json|ld\+json|xml|javascript|x-javascript|typescript|x-typescript|x-sh|x-yaml|yaml|toml|sql|graphql|x-ndjson|csv)|image\/svg\+xml)/i;

const EXT_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** What a file is, from its name and (possibly empty) MIME type. */
export function classifyAttachment(name: string, mime = ""): { kind: AttachmentKind; mediaType: string; note?: string } {
  const m = mime.toLowerCase();
  if (IMAGE_MIME.test(m) || (!m && IMAGE_EXT.test(name)) || (m === "application/octet-stream" && IMAGE_EXT.test(name))) {
    const mediaType = IMAGE_MIME.test(m) ? (m === "image/jpg" ? "image/jpeg" : m) : EXT_MIME[name.split(".").pop()!.toLowerCase()] ?? "image/png";
    return { kind: "image", mediaType };
  }
  if (UNSUPPORTED_IMAGE.test(m) || UNSUPPORTED_IMAGE_EXT.test(name)) return { kind: "file", mediaType: m || "application/octet-stream", note: "Image format models can't read — convert it to PNG or JPEG" };
  if (TEXT_MIME.test(m) || TEXT_FILE_EXT.test(name) || TEXT_NAMES.test(name)) return { kind: "text", mediaType: m || "text/plain" };
  return { kind: "file", mediaType: m || "application/octet-stream" };
}

/** Does this look like a screenshot/diagram (keep lossless) rather than a photo? Judged by format: PNG/GIF/WebP-lossless in, PNG out. */
export const keepsLossless = (mediaType: string) => /png|gif/i.test(mediaType);

/**
 * How attached files are analysed: each app package alone, everything else together (a specification next to its HAR capture makes one
 * analysis). Packages inside an attached folder are part of that folder. Pictures next to a package add nothing: the model sees them.
 */
export function analysisGroups<T extends { path: string }>(files: T[]): T[][] {
  const apps = files.length > 1 ? files.filter((f) => !f.path.includes("/") && APP_PACKAGE_EXT.test(f.path)).slice(0, 8) : [];
  const rest = files.filter((f) => !apps.includes(f)); const useful = apps.length ? rest.some((f) => !IMAGE_EXT.test(f.path)) : rest.length > 0;
  return [...apps.map((f) => [f]), ...(useful ? [rest] : [])];
}

export interface ImagePlan {
  /** Nothing to do: send the original bytes unchanged. */
  passthrough: boolean;
  width: number;
  height: number;
  /** Output format when re-encoding. */
  format: "image/png" | "image/jpeg" | "image/webp";
  quality?: number;
  reason?: string;
}

/** Target size: scale so the longest side is ≤ maxSide, never upscale. */
export function fitWithin(width: number, height: number, maxSide: number = ATTACHMENT_LIMITS.maxImageSide): { width: number; height: number; scale: number } {
  const long = Math.max(width, height);
  if (!(long > 0)) return { width: Math.max(0, width), height: Math.max(0, height), scale: 1 };
  const scale = Math.min(1, maxSide / long);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/** First plan for an image the browser has decoded. */
export function planImage(img: { width: number; height: number; bytes: number; mediaType: string }, limits: Partial<AttachmentLimits> = {}): ImagePlan {
  const maxSide = limits.maxImageSide ?? ATTACHMENT_LIMITS.maxImageSide;
  const maxBytes = limits.maxImageBytes ?? ATTACHMENT_LIMITS.maxImageBytes;
  const fit = fitWithin(img.width, img.height, maxSide);
  const supported = /^image\/(?:png|jpeg|webp|gif)$/.test(img.mediaType);
  if (fit.scale === 1 && img.bytes <= maxBytes && supported) return { passthrough: true, width: img.width, height: img.height, format: img.mediaType === "image/jpeg" ? "image/jpeg" : img.mediaType === "image/webp" ? "image/webp" : "image/png" };
  const format = img.mediaType === "image/jpeg" ? "image/jpeg" : "image/png"; // photos stay JPEG; screenshots/text/GIF/WebP → lossless PNG first
  const reason = fit.scale < 1 ? `downscaled from ${img.width}×${img.height}` : img.bytes > maxBytes ? `re-encoded (was ${fmtBytes(img.bytes)})` : "re-encoded";
  return { passthrough: false, width: fit.width, height: fit.height, format, quality: format === "image/jpeg" ? 0.9 : undefined, reason };
}

/**
 * When an encode came out over the byte cap: what to try next. PNG → JPEG 0.9 → lower quality (to 0.5) → shrink by 25 %
 * (quality back to 0.85). Returns null once the image would be uselessly small (< 256 px on the long side).
 */
export function nextImageAttempt(prev: ImagePlan, gotBytes: number, limits: Partial<AttachmentLimits> = {}): ImagePlan | null {
  const maxBytes = limits.maxImageBytes ?? ATTACHMENT_LIMITS.maxImageBytes;
  if (gotBytes <= maxBytes) return null;
  if (prev.format !== "image/jpeg") return { ...prev, passthrough: false, format: "image/jpeg", quality: 0.9, reason: `${prev.reason ?? "re-encoded"}; JPEG to fit ${fmtBytes(maxBytes)}` };
  const q = prev.quality ?? 0.9;
  if (q > 0.55) return { ...prev, quality: Math.round((q - 0.1) * 100) / 100 };
  const w = Math.round(prev.width * 0.75); const h = Math.round(prev.height * 0.75);
  if (Math.max(w, h) < 256) return null;
  return { ...prev, width: w, height: h, quality: 0.85, reason: `${prev.reason ?? "re-encoded"}; reduced to ${w}×${h} to fit ${fmtBytes(maxBytes)}` };
}

/** Decoded size of a base64 string (no data: prefix). */
export function base64Bytes(b64: string): number {
  const s = b64.replace(/\s/g, "");
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((s.length * 3) / 4) - pad);
}

/** Split a data: URL into media type + base64. */
export function parseDataUrl(url: string): { mediaType: string; data: string } | null {
  const m = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s.exec(url);
  return m ? { mediaType: m[1]!.toLowerCase(), data: m[2]! } : null;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 102.4) / 10} KB`;
  return `${Math.round(n / (1024 * 102.4)) / 10} MB`;
}

/** A text attachment, truncated to the per-file limit (UTF-8 safe: cuts on characters, measures bytes). */
export function textAttachment(id: string, name: string, text: string, o: { mediaType?: string; originalBytes?: number; limits?: Partial<AttachmentLimits>; source?: ComposerAttachment["source"] } = {}): ComposerAttachment {
  const max = o.limits?.maxTextBytes ?? ATTACHMENT_LIMITS.maxTextBytes;
  const enc = new TextEncoder();
  const total = o.originalBytes ?? enc.encode(text).length;
  let body = text; let truncated = false;
  if (enc.encode(body).length > max) {
    // binary-search the character count that fits
    let lo = 0, hi = body.length;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (enc.encode(body.slice(0, mid)).length <= max) lo = mid; else hi = mid - 1; }
    body = body.slice(0, lo); truncated = true;
  }
  if (/\u0000/.test(body.slice(0, 4096))) return { id, kind: "file", name, mediaType: o.mediaType ?? "application/octet-stream", bytes: total, originalBytes: total, note: "Looks binary, not text — not sent to the model", source: o.source };
  const bytes = enc.encode(body).length;
  return { id, kind: "text", name, mediaType: o.mediaType ?? "text/plain", text: body, bytes, originalBytes: total, truncated, note: truncated ? `first ${fmtBytes(bytes)} of ${fmtBytes(total)}` : undefined, source: o.source };
}

/** A text attachment for a big paste ("pasted text" chip) — only used when the user chooses to attach it instead of inlining. */
export const pastedTextName = (n: number) => `pasted-text-${n}.txt`;

export const modelSupportsVision = (m?: Pick<ModelInfo, "capabilities"> | null) => !!m?.capabilities.includes("vision");

/** The images of a set of attachments, in the shape the providers take. */
export function imageParts(atts: ComposerAttachment[]): ImageAttachment[] {
  return atts.filter((a) => a.kind === "image" && a.data && !a.error).map((a) => ({ name: a.name, mediaType: a.mediaType, data: a.data! }));
}

/** Text attachments, within the total budget. Files beyond the budget are reported, not hidden. */
export function textParts(atts: ComposerAttachment[], limits: Partial<AttachmentLimits> = {}): { files: { name: string; text: string }[]; skipped: string[] } {
  let budget = limits.maxTextTotal ?? ATTACHMENT_LIMITS.maxTextTotal;
  const files: { name: string; text: string }[] = []; const skipped: string[] = [];
  for (const a of atts) {
    if (a.kind !== "text" || a.text === undefined || a.error) continue;
    if (a.bytes > budget) { skipped.push(a.name); continue; }
    files.push({ name: a.name, text: a.text }); budget -= a.bytes;
  }
  return { files, skipped };
}

/** The user's message with text attachments fenced in front of it (as untrusted data), plus the images. */
export function composeMessage(message: string, atts: ComposerAttachment[], limits: Partial<AttachmentLimits> = {}): { text: string; images: ImageAttachment[]; skipped: string[] } {
  const { files, skipped } = textParts(atts, limits);
  const fenced = files.map((f) => untrusted(`attachment:${f.name}`, f.text, (limits.maxTextBytes ?? ATTACHMENT_LIMITS.maxTextBytes) + 1_000)).join("\n\n");
  return { text: fenced ? `${fenced}\n\n${message}` : message, images: imageParts(atts), skipped };
}

/** What the composer should say about images vs. the chosen model. Never blocks silently: the UI offers "send anyway" or a switch. */
export function visionCheck(atts: ComposerAttachment[], model?: Pick<ModelInfo, "capabilities" | "id" | "name"> | null): { images: number; ok: boolean; message?: string } {
  const images = atts.filter((a) => a.kind === "image" && !a.error).length;
  if (!images) return { images, ok: true };
  if (!model) return { images, ok: false, message: "No model selected." };
  if (modelSupportsVision(model)) return { images, ok: true };
  return { images, ok: false, message: `${model.name ?? model.id} can't read images (no vision capability${(model as ModelInfo).capabilitySource === "heuristic" ? " — guessed from its name" : ""}).` };
}

/** The best vision-capable alternative from a list (first match keeps the user's ordering). */
export function visionAlternative<T extends Pick<ModelInfo, "capabilities">>(models: T[]): T | undefined {
  return models.find((m) => modelSupportsVision(m));
}

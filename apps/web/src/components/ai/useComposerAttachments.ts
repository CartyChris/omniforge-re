/**
 * Paste / drop / pick anything into a prompt box. Screenshots and image files become (downscaled) image attachments, code and
 * text files become text attachments, anything else stays visible as a file chip. Plain text and HTML paste normally.
 *
 *   const att = useComposerAttachments();
 *   <div {...att.dropProps}> <Textarea onPaste={att.onPaste} … /> <AttachmentTray att={att} model={model} /> </div>
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ATTACHMENT_LIMITS, composeMessage, imageParts, visionCheck, type ComposerAttachment, type ModelInfo } from "@omniforge/core";
import { collectFiles, type PickedFile } from "@/lib/analyze";
import { fileToAttachment, pastedName } from "@/lib/attachments";

export type ComposerItem = ComposerAttachment & { /** the original file (folder path kept), e.g. for the orchestrator's archive analysis */ file?: File; path: string; /** object URL of the image as sent */ url?: string };

const urlFor = (a: ComposerAttachment) => (a.kind === "image" && a.data ? URL.createObjectURL(new Blob([Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0))], { type: a.mediaType })) : undefined);

export function useComposerAttachments(o: { disabled?: boolean; maxFiles?: number } = {}) {
  const [items, setItems] = useState<ComposerItem[]>([]);
  const [pending, setPending] = useState(0);
  const [dragging, setDragging] = useState(false);
  /** The user chose to send images to a model without vision (reset whenever the attachments are cleared). */
  const [sendAnyway, setSendAnyway] = useState(false);
  const live = useRef(items); live.current = items;
  /** Files being prepared right now: a second paste or drop must count them against the limits too. */
  const inFlight = useRef(0);
  useEffect(() => () => live.current.forEach((i) => i.url && URL.revokeObjectURL(i.url)), []);
  const max = o.maxFiles ?? ATTACHMENT_LIMITS.maxFiles;

  const add = useCallback(async (picked: PickedFile[], source: ComposerAttachment["source"] = "pick") => {
    if (!picked.length) return;
    const room = Math.max(0, max - live.current.length - inFlight.current);
    if (picked.length > room) toast.error(`Only ${max} attachments per message — ${picked.length - room} not added`);
    const take = picked.slice(0, room);
    setPending((n) => n + take.length); inFlight.current += take.length;
    try {
      const out = await Promise.all(take.map(async (p, i) => {
        const name = source === "paste" ? pastedName(p.file, i) : p.path;
        const a = await fileToAttachment(p.file, name, source).finally(() => setPending((n) => n - 1));
        return { ...a, file: p.file, path: name, url: urlFor(a) } as ComposerItem;
      }));
      let allowed = ATTACHMENT_LIMITS.maxImages - live.current.filter((x) => x.kind === "image" && !x.error).length;
      const kept = out.map((a) => (a.kind === "image" && !a.error ? (allowed-- > 0 ? a : { ...a, error: `More than ${ATTACHMENT_LIMITS.maxImages} images in one message` }) : a));
      for (const a of kept.filter((x) => x.error)) toast.error(`${a.name}: ${a.error}`);
      live.current = [...live.current, ...kept]; // before the next render, for an add that finishes right after this one
      setItems((cur) => [...cur, ...kept]);
    } catch (e) { toast.error((e as Error).message); }
    finally { inFlight.current -= take.length; }
  }, [max]);

  const onPaste = useCallback((e: React.ClipboardEvent) => {
    if (o.disabled) return;
    const dt = e.clipboardData; if (!dt) return;
    const files: File[] = Array.from(dt.files ?? []);
    if (!files.length) for (const it of Array.from(dt.items ?? [])) if (it.kind === "file") { const f = it.getAsFile(); if (f) files.push(f); }
    if (!files.length) return; // plain text / HTML paste as text, as usual
    e.preventDefault();
    void add(files.map((f) => ({ path: f.name || "pasted", file: f })), "paste");
  }, [add, o.disabled]);

  const dropProps = useMemo(() => ({
    onDragOver: (e: React.DragEvent) => { if (o.disabled || !Array.from(e.dataTransfer.types).includes("Files")) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDragging(true); },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); },
    onDrop: async (e: React.DragEvent) => {
      setDragging(false);
      if (o.disabled || !Array.from(e.dataTransfer.types).includes("Files")) return;
      e.preventDefault();
      const dt = e.dataTransfer;
      try { void add(await collectFiles(dt.items?.length ? dt.items : dt.files), "drop"); }
      catch (err) { toast.error(`Couldn't read the dropped files: ${(err as Error).message}`); }
    },
    "data-dragging": dragging || undefined,
  }), [add, dragging, o.disabled]);

  const remove = useCallback((id: string) => setItems((cur) => { const x = cur.find((i) => i.id === id); if (x?.url) URL.revokeObjectURL(x.url); return cur.filter((i) => i.id !== id); }), []);
  const removeImages = useCallback(() => setItems((cur) => { cur.filter((i) => i.kind === "image").forEach((i) => i.url && URL.revokeObjectURL(i.url)); return cur.filter((i) => i.kind !== "image"); }), []);
  const clear = useCallback(() => { setItems((cur) => { cur.forEach((i) => i.url && URL.revokeObjectURL(i.url)); return []; }); setSendAnyway(false); }, []);
  useEffect(() => { if (!items.some((i) => i.kind === "image")) setSendAnyway(false); }, [items]);

  const pick = useCallback(async (files: FileList | File[]) => add(await collectFiles(files)), [add]);
  /** Vision state for a model; `blocked` is false once the user chose "Include images anyway". */
  const vision = useCallback((model?: ModelInfo | null) => { const v = visionCheck(items, model); return { ...v, blocked: !v.ok && !sendAnyway }; }, [items, sendAnyway]);
  return {
    items, pending, busy: pending > 0, dragging, add, pick, onPaste, dropProps, remove, removeImages, clear, sendAnyway, setSendAnyway, vision,
    images: useMemo(() => imageParts(items), [items]),
    /** The message with text attachments fenced in front, plus the images. */
    compose: useCallback((message: string) => composeMessage(message, items), [items]),
  };
}
export type ComposerAttachments = ReturnType<typeof useComposerAttachments>;

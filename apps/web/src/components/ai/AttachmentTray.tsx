/** Chips for a composer's attachments: thumbnails for images, names for files, remove buttons, and the vision warning. */
import { FileText, ImageOff, Loader2, Paperclip, X } from "lucide-react";
import { fmtBytes, type ModelInfo } from "@omniforge/core";
import { cn } from "@/lib/utils";
import { Badge, Button } from "@/components/ui/primitives";
import type { ComposerAttachments } from "./useComposerAttachments";

export function AttachmentTray({ att, model, switchTo, onSwitch, prefix = "composer", className, note }: {
  att: ComposerAttachments;
  /** The model this message will go to (for the vision check). Leave undefined where models are routed per task (no check, use `note`). */
  model?: ModelInfo | null;
  /** Shown under the chips instead of the per-model vision check. */
  note?: string;
  /** A vision-capable alternative to offer, and what picking it does. */
  switchTo?: ModelInfo | null;
  onSwitch?: (m: ModelInfo) => void;
  /** Test-id prefix: `${prefix}-image-thumb`, `${prefix}-vision-notice`. */
  prefix?: string;
  className?: string;
}) {
  const v = model === undefined ? { ok: true, blocked: false, message: undefined, images: 0 } : att.vision(model);
  if (!att.items.length && !att.pending && !att.dragging) return null;
  return (
    <div className={cn("space-y-1.5", className)} data-testid={`${prefix}-attachments`}>
      {att.dragging && <div className="grid place-items-center rounded-lg border-2 border-dashed border-accent/60 bg-accent-soft/40 py-2 text-xs text-accent">Drop to attach</div>}
      {(att.items.length > 0 || att.pending > 0) && <div className="flex flex-wrap items-center gap-1.5" aria-label="Attached files">
        {att.items.map((a) => <span key={a.id} className={cn("group relative inline-flex max-w-56 items-center gap-1.5 rounded-lg border bg-bg p-1 pr-2 text-[12px]", a.error ? "border-bad/50" : "border-line")} data-testid={`${prefix}-chip`} data-kind={a.kind} title={[a.name, a.width ? `${a.width}×${a.height}` : "", fmtBytes(a.bytes), a.note, a.error].filter(Boolean).join(" · ")}>
          {a.kind === "image" && a.url ? <img src={a.url} alt={a.name} data-testid={`${prefix}-image-thumb`} className={cn("size-10 shrink-0 rounded-md object-cover", v.blocked && "opacity-50")} />
            : a.kind === "image" ? <ImageOff className="size-4 shrink-0 text-bad" /> : a.kind === "text" ? <FileText className="size-4 shrink-0 text-muted" /> : <Paperclip className="size-4 shrink-0 text-muted" />}
          <span className="min-w-0"><span className="block truncate font-medium text-fg">{a.name}</span>
            <span className={cn("block truncate text-[11px]", a.error ? "text-bad" : "text-faint")}>{a.error ?? [a.kind === "image" && a.width ? `${a.width}×${a.height}` : "", fmtBytes(a.bytes), a.note, a.kind === "image" && !v.ok ? "model can't see images" : ""].filter(Boolean).join(" · ")}</span></span>
          <button type="button" aria-label={`Remove ${a.name}`} className="absolute -right-1.5 -top-1.5 grid size-4 place-items-center rounded-full bg-overlay text-fg opacity-80 hover:opacity-100" onClick={() => att.remove(a.id)}><X className="size-3" /></button>
        </span>)}
        {att.pending > 0 && <Badge><Loader2 className="size-3 animate-spin" />Preparing {att.pending}…</Badge>}
        {att.items.length > 1 && <Button type="button" size="xs" variant="ghost" icon={<X className="size-3" />} onClick={att.clear}>Remove</Button>}
      </div>}
      {note && att.items.length > 0 && <p className="text-[12px] text-muted">{note}</p>}
      {!v.ok && <p role="status" data-testid={`${prefix}-vision-notice`} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-warn/10 px-2.5 py-1.5 text-[12px] text-warn">
        <span>{v.message} {att.sendAnyway ? "Images will be sent anyway — the provider may reject them." : "Images are kept until you choose:"}</span>
        {!att.sendAnyway && model && <button type="button" className="font-medium underline" onClick={() => att.setSendAnyway(true)}>Include images anyway</button>}
        {switchTo && onSwitch && <button type="button" className="font-medium underline" onClick={() => onSwitch(switchTo)}>Switch to {switchTo.name ?? switchTo.id}</button>}
        <button type="button" className="underline" onClick={att.removeImages}>remove the images</button>
      </p>}
    </div>
  );
}

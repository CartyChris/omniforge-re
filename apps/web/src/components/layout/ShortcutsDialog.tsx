import { NAV } from "@/nav";
import { Kbd } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/overlay";

/** Dispatch this to open the shortcuts overlay from anywhere (the command palette does). */
export const SHORTCUTS_EVENT = "omniforge:shortcuts";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const mod = isMac ? "⌘" : "Ctrl";

const GENERAL: { keys: string[]; label: string }[] = [
  { keys: [mod, "K"], label: "Open the command palette" },
  { keys: ["/"], label: "Open the command palette (search)" },
  { keys: ["?"], label: "Show this list of shortcuts" },
  { keys: ["Esc"], label: "Close a dialog, palette or menu" },
  { keys: ["Enter"], label: "Send a chat message" },
  { keys: ["Shift", "Enter"], label: "New line in a chat message" },
  { keys: ["↑", "↓"], label: "Move through palette results" },
];

const Keys = ({ keys }: { keys: string[] }) => <span className="flex shrink-0 items-center gap-1">{keys.map((k, i) => <Kbd key={i}>{k}</Kbd>)}</span>;

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Keyboard shortcuts" description="Shortcuts work anywhere except while typing in a field." className="max-w-2xl">
        <div className="grid gap-6 sm:grid-cols-2">
          <section aria-labelledby="sc-general">
            <h3 id="sc-general" className="mb-2 text-xs font-medium uppercase tracking-wider text-faint">General</h3>
            <ul className="space-y-1.5">{GENERAL.map((s) => <li key={s.label} className="flex items-center justify-between gap-3 text-[13px]"><span className="text-muted">{s.label}</span><Keys keys={s.keys} /></li>)}</ul>
          </section>
          <section aria-labelledby="sc-nav">
            <h3 id="sc-nav" className="mb-2 text-xs font-medium uppercase tracking-wider text-faint">Go to (press g, then…)</h3>
            <ul className="space-y-1.5">{NAV.map((n) => <li key={n.id} className="flex items-center justify-between gap-3 text-[13px]"><span className="text-muted">{n.label}</span><Keys keys={["g", n.chord]} /></li>)}</ul>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

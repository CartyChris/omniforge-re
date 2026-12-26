import { Button } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/overlay";

export interface Confirmation { title: string; body: string; action: string; run: () => void }

/** A yes/no question in the app itself, so it does not depend on the browser's own dialog boxes, which the macOS app's web view may not show. */
export function ConfirmDialog({ ask, onClose }: { ask: Confirmation | null; onClose: () => void }) {
  return (
    <Dialog open={!!ask} onOpenChange={(o) => { if (!o) onClose(); }}>
      {ask && <DialogContent title={ask.title} description={ask.body} className="max-w-md">
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button autoFocus variant="danger" onClick={() => { onClose(); ask.run(); }}>{ask.action}</Button></div>
      </DialogContent>}
    </Dialog>
  );
}

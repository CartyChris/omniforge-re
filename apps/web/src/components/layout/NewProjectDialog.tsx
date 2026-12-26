import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { useApp } from "@/lib/store";
import { Button, Field, Input } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/overlay";

const NEW_PROJECT_EVENT = "omniforge:new-project";
/** Opens the "New project" dialog from anywhere inside the shell. */
export const askNewProject = () => { window.dispatchEvent(new CustomEvent(NEW_PROJECT_EVENT)); };

/** Asks for a project name in the app itself: the browser's prompt() box does not exist in the macOS app's web view. */
export function NewProjectDialog() {
  const [open, setOpen] = useState(false); const [name, setName] = useState(""); const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  useEffect(() => { const show = () => { setName(""); setOpen(true); }; window.addEventListener(NEW_PROJECT_EVENT, show); return () => window.removeEventListener(NEW_PROJECT_EVENT, show); }, []);
  const create = async () => {
    const n = name.trim(); if (!n || busy) return;
    setBusy(true);
    try { await useApp.getState().newProject(n); setOpen(false); toast.success(`Created “${n}”`); nav("/analyze"); }
    catch (e) { toast.error(`The project was not created: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title="New project" description="A project keeps its own investigations, code and builds." className="max-w-md">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <Field label="Project name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="My project" /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" variant="primary" disabled={!name.trim()} loading={busy}>Create project</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

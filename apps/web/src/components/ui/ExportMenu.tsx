import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/primitives";
import { Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownTrigger } from "@/components/ui/overlay";
import { saveExport, type ExportFile } from "@/lib/exportWork";
import { audit } from "@/lib/audit";

export interface ExportOption { label: string; hint?: string; build: () => ExportFile | Promise<ExportFile | undefined> | undefined }

/** One "Export" button for any piece of work: each option builds its file only when chosen, then saves it. */
export function ExportMenu({ what, options, size = "sm", label = "Export", iconOnly }: { what: string; options: ExportOption[]; size?: "xs" | "sm"; label?: string; iconOnly?: boolean }) {
  const run = async (o: ExportOption) => {
    try {
      const f = await o.build(); if (!f) { toast.error(`Nothing to export for ${what}.`); return; }
      saveExport(f); void audit("work exported", `${what}: ${f.name}`); toast.success(`Exported ${f.name}`);
    } catch (e) { toast.error((e as Error).message); }
  };
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        {iconOnly ? <Button size="icon-sm" variant="ghost" className="w-6" aria-label={`Export ${what}`} title={`Export ${what}`}><Download className="size-3.5" /></Button>
          : <Button size={size} variant="secondary" icon={<Download className={size === "xs" ? "size-3.5" : "size-4"} />} aria-label={`Export ${what}`}>{label}</Button>}
      </DropdownTrigger>
      <DropdownContent>
        <DropdownLabel>Export {what}</DropdownLabel>
        {options.map((o) => <DropdownItem key={o.label} onSelect={() => void run(o)}><span>{o.label}{o.hint && <span className="block text-[11px] text-faint">{o.hint}</span>}</span></DropdownItem>)}
      </DropdownContent>
    </Dropdown>
  );
}

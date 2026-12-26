/** The connected-devices inventory as a Markdown file the user can keep, or attach to a support request. */
import { KIND_LABEL, KIND_ORDER, type SensedDevice } from "@omniforge/core";

const cell = (s: string) => s.replace(/\s+/g, " ").trim();
const hex4 = (n: number) => n.toString(16).padStart(4, "0");

export interface ReportSource { label: string; devices: number; at: number; error?: string; note?: string }

export function deviceReport(devices: SensedDevice[], sources: ReportSource[], at = new Date()): string {
  const out = ["# Connected devices", "", `Read by OmniForge on ${at.toISOString()}: ${devices.length} device${devices.length === 1 ? "" : "s"}.`];
  if (devices.some((d) => d.serial)) out.push("This file contains serial numbers. Check it before you share it.");
  for (const k of KIND_ORDER) {
    const list = devices.filter((d) => d.kind === k);
    if (!list.length) continue;
    out.push("", `## ${KIND_LABEL[k]}`);
    for (const d of list) {
      out.push("", `### ${cell(d.name)}`);
      const facts: Record<string, string> = {
        ...(d.vendor ? { Vendor: d.vendor } : {}), Connection: d.transport, "Found by": d.via.join(", "),
        ...(d.vendorId !== undefined ? { "USB ID": `${hex4(d.vendorId)}:${d.productId !== undefined ? hex4(d.productId) : "????"}` } : {}),
        ...(d.serial ? { "Serial number": d.serial } : {}), ...(d.modes?.length ? { Modes: d.modes.join(", ") } : {}), ...d.details,
      };
      for (const [name, v] of Object.entries(facts)) out.push(`- ${cell(name)}: ${cell(String(v))}`);
    }
  }
  // what could not be read matters as much as what was found
  out.push("", "## How this was read", "");
  if (!sources.length) out.push("- No method was allowed.");
  for (const s of sources) out.push(`- ${cell(s.label)}: ${s.error ? `failed (${cell(s.error)})${s.devices ? `, showing ${s.devices} from an earlier read` : ""}` : `${s.devices} device${s.devices === 1 ? "" : "s"}`}, ${new Date(s.at).toISOString()}${s.note ? ` (${cell(s.note)})` : ""}`);
  return `${out.join("\n")}\n`;
}

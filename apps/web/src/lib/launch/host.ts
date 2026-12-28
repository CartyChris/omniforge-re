/** The desktop engine's side of Launch: virtual machines, and programs that open in their own windows on the Mac. */
import type { MachineSpec } from "@omniforge/core";
import { BridgeError, type Bridge } from "@/lib/bridge";

export interface HostInfo {
  platform: string; arch: string; accel: string[]; qemu: { installed: { arch: string; bin: string; version: string }[]; img: string | null; hint: string };
  wine: { id: string; name: string; path: string; bottles?: string[] }[]; emulators: { id: string; name: string; path: string; handles: string[] }[]; openSupported: boolean; /** A virtual machine can play sound here. */ sound: boolean;
}
export interface HostFile { id: string; name: string; size: number }
export interface Machine { id: string; name: string; arch: string; startedAt: number; state: "starting" | "running" | "paused" | "exited"; accel: string; memoryMb: number; cpus: number; network: boolean; hasCdrom: boolean; exitCode?: number }
export interface ScreenTicket { ticket: string; wsPath: string }
export interface MachineRequest extends Partial<Omit<MachineSpec, "arch">> { arch: string; name?: string; cdromId?: string; diskIds?: string[]; floppyId?: string; kernelId?: string; initrdId?: string; biosId?: string }

export const host = {
  info: (b: Bridge) => b.get<HostInfo>("/bridge/launch/host"),
  apps: async (b: Bridge) => (await b.get<{ apps: { name: string; path: string }[] }>("/bridge/launch/apps")).apps,
  files: async (b: Bridge) => (await b.get<{ files: (HostFile & { inUse: boolean; createdAt: number })[] }>("/bridge/launch/files")).files,
  removeFile: (b: Bridge, id: string) => b.json("DELETE", `/bridge/launch/files/${id}`),
  disk: (b: Bridge, name: string, gb: number) => b.post<HostFile>("/bridge/launch/disks", { name, gb }),
  machines: async (b: Bridge) => (await b.get<{ machines: Machine[] }>("/bridge/launch/machines")).machines,
  start: (b: Bridge, m: MachineRequest) => b.post<{ machine: Machine } & ScreenTicket>("/bridge/launch/machines", m),
  ticket: (b: Bridge, id: string) => b.post<ScreenTicket>(`/bridge/launch/machines/${id}/ticket`),
  action: (b: Bridge, id: string, action: string) => b.post<{ state: Machine["state"] }>(`/bridge/launch/machines/${id}/action`, { action }),
  log: async (b: Bridge, id: string) => (await b.get<{ log: string }>(`/bridge/launch/machines/${id}/log`)).log,
  close: (b: Bridge, id: string) => b.json("DELETE", `/bridge/launch/machines/${id}`),
  native: (b: Bridge, body: unknown) => b.post<{ note: string }>("/bridge/launch/native", body),
  /** Copies a file to the engine. XMLHttpRequest, because fetch cannot report how much of an upload is done. */
  upload: (b: Bridge, file: Blob, name: string, onProgress: (part: number) => void) => new Promise<HostFile>((ok, no) => {
    const x = new XMLHttpRequest(); x.open("POST", `${b.conn.url}/bridge/launch/files?name=${encodeURIComponent(name)}&size=${file.size}`);
    x.setRequestHeader("authorization", `Bearer ${b.conn.token}`); x.setRequestHeader("x-omniforge-bridge", "1"); x.setRequestHeader("content-type", "application/octet-stream");
    x.upload.onprogress = (e) => onProgress(e.total ? e.loaded / e.total : 0); x.onerror = () => no(new BridgeError(0, "Lost the connection to the desktop engine while copying the file."));
    x.onload = () => { let j: any = {}; try { j = JSON.parse(x.responseText); } catch { /* plain text */ } if (x.status === 200) ok(j); else no(new BridgeError(x.status, j.error ?? `The engine refused the file (${x.status})`)); };
    x.send(file);
  }),
};

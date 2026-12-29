/** Types for one-file.mjs (used by vite.config.ts and the tests). */
export const HOSTED: string;
export const VIRTUAL: string;
export const EMBED_LIMIT: number;
export const ONE_FILE_NAME: string;
export interface PackInput { files: Map<string, Uint8Array | string>; version: string; frames: Record<string, string>; log?: (line: string) => void }
export function metaPolicy(csp: string): string;
export function packOneFile(o: PackInput): string;
export function packDist(dir: string, o: Omit<PackInput, "files">): number;

export interface OneFileState { version: string; host: string; virtual: string; workerSource: string; alias: Record<string, string>; frames: Record<string, string>; files: Map<string, Blob>; remote: Record<string, [sha256: string, size: number, type: string]> }
export interface OneFileApi { version: string; host: string; url(path: string): string; asset(name: string): string; file(path: string): Promise<string>; folder(dir: string, main: string): Promise<string>; frame(path: string): string }
export function oneFileRuntime(scope: any, state: OneFileState): OneFileApi;
export function oneFileWorker(scope: any, runtime: typeof oneFileRuntime, load: (url: string) => Promise<unknown>): void;
export function oneFileBoot(scope: any, runtime: typeof oneFileRuntime, worker: typeof oneFileWorker): Promise<void>;

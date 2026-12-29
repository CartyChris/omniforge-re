/**
 * Where the app's own files and its API are.
 *
 * In the web app and the Mac app they sit next to the page. In the one-file edition (scripts/one-file.mjs) there is nothing next to the
 * page: small files are inside it, large ones are downloaded from the hosted app and checked, and the API is the hosted app's. Every
 * address of an own file goes through here, so a new one works in all of them.
 */
export const HOSTED_APP = "https://omniforge-re.vercel.app";

/** What scripts/one-file.mjs puts into the page and into every worker of the one-file edition. */
interface OneFile { version: string; url(path: string): string; file(path: string): Promise<string>; folder(dir: string, main: string): Promise<string>; frame(path: string): string }
const one = () => (globalThis as { __OMNIFORGE_ONEFILE__?: OneFile }).__OMNIFORGE_ONEFILE__;

/** The version the one-file edition was built from, or null in the web and Mac app. */
export const oneFileVersion = (): string | null => one()?.version ?? null;

/** The address of an own file or folder, for fetch(). */
export const publicUrl = (path: string): string => one()?.url(path) ?? new URL(path, `${self.location.origin}/`).href;
/** The address of one own file for anything else (a worker's import(), XMLHttpRequest, a library): there once this resolves. */
export const publicFile = async (path: string): Promise<string> => one()?.file(path) ?? path;
/** The address of a folder for a module that adds file names to it; `main` is the one it import()s. */
export const publicFolder = async (dir: string, main: string): Promise<string> => one()?.folder(dir, main) ?? publicUrl(dir);

/** What an <iframe> needs to show one of the isolated pages. In the one-file edition the page carries its policy itself; the iframe's sandbox attribute applies to both. */
export const framePage = (path: string): { src: string } | { srcDoc: string } => { const o = one(); return o ? { srcDoc: o.frame(path) } : { src: path }; };
export function loadFramePage(frame: HTMLIFrameElement, path: string) { const p = framePage(path); if ("src" in p) frame.src = p.src; else frame.srcdoc = p.srcDoc; }

/** The start of the API's addresses. The hosted API answers the one-file edition only where no key is involved. */
export const apiBase = (): string => (one() ? HOSTED_APP : "");
export const appOrigin = (): string => (one() ? HOSTED_APP : location.origin);
/** A link the user may open: licence texts and other downloads. */
export const publicLink = (path: string): string => (one() ? new URL(path, HOSTED_APP).href : path);
/** The user's GitHub token for the repository service. That service is another site to the one-file edition, so there the token stays here. */
export const tokenForService = (token?: string): string | undefined => (one() ? undefined : token);
/** Added to that service's error when a token was withheld, because it may be the reason. */
export const withheldNote = (token?: string): string => (token && one() ? " The one-file edition does not send your GitHub token to the service: private repositories need the web app, or the desktop app (also paired with this file)." : "");

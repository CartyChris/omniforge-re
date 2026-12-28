export type VercelRoute = { src: string; headers?: Record<string, string>; continue?: boolean; status?: number } | { handle: "filesystem" };
export const SECURITY_HEADERS: Readonly<Record<string, string>>;
export const IMMUTABLE: string;
export const NO_CACHE: string;
export function vercelRoutes(csp: string, previewCsp?: string, launchCsp?: string): VercelRoute[];
export function vercelConfig(csp: string, previewCsp?: string, launchCsp?: string): { version: 3; routes: VercelRoute[] };

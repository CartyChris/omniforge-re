/**
 * Text the user is still typing (a chat message, a team goal) survives a reload, a crash or a closed tab: it is kept in
 * localStorage under its own key until it is sent (set to "") and then removed. Storage that is blocked or full only means
 * the draft is not kept; typing never fails because of it.
 */
import { useCallback, useState } from "react";

const PREFIX = "omniforge.draft.";
/** A draft larger than this (a pasted file) is not kept, so one paste cannot fill the storage the app's work needs. */
export const MAX_DRAFT_CHARS = 200_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const safeStore = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

export function loadDraft(key: string, store: Store | null = safeStore()): string {
  try { return store?.getItem(PREFIX + key) ?? ""; } catch { return ""; }
}

/** Saves (or, for empty text, removes) a draft. Returns whether the draft is now stored as given. */
export function saveDraft(key: string, text: string, store: Store | null = safeStore()): boolean {
  if (!store) return false;
  try {
    if (!text.trim()) { store.removeItem(PREFIX + key); return true; }
    if (text.length > MAX_DRAFT_CHARS) { store.removeItem(PREFIX + key); return false; }
    store.setItem(PREFIX + key, text); return true;
  } catch { return false; }
}

/** Like useState("") for a text box, but the value is restored from, and kept in, the draft store. */
export function useDraft(key: string): [string, (v: string | ((prev: string) => string)) => void] {
  const [text, setText] = useState(() => loadDraft(key));
  const set = useCallback((v: string | ((prev: string) => string)) => {
    setText((prev) => { const next = typeof v === "function" ? v(prev) : v; saveDraft(key, next); return next; });
  }, [key]);
  return [text, set];
}

/**
 * Page state that survives leaving the page. `useKept(key, initial)` works like useState, but the value lives in a
 * store outside the component: switch section mid-run and come back, and the plan, the inputs and the results are still
 * there. A setter called after the page closed (a run finishing in the background) still lands.
 * Kept for the browser tab's life; the run journal (History) keeps runs across reloads.
 */
import { useCallback, useRef } from "react";
import { create } from "zustand";

type Setter<T> = (v: T | ((prev: T) => T)) => void;
const useKeptStore = create<{ v: Record<string, unknown> }>(() => ({ v: {} }));

export function getKept<T>(key: string): T | undefined { return useKeptStore.getState().v[key] as T | undefined; }
export function setKept<T>(key: string, v: T | ((prev: T | undefined) => T)) {
  useKeptStore.setState((s) => ({ v: { ...s.v, [key]: typeof v === "function" ? (v as (p: T | undefined) => T)(s.v[key] as T | undefined) : v } }));
}
export function clearKept(prefix: string) { useKeptStore.setState((s) => ({ v: Object.fromEntries(Object.entries(s.v).filter(([k]) => !k.startsWith(prefix))) })); }

export function useKept<T>(key: string, initial: T | (() => T)): [T, Setter<T>] {
  const has = useKeptStore((s) => key in s.v);
  const value = useKeptStore((s) => s.v[key]) as T;
  const first = useRef<{ v: T } | null>(null);
  if (!has && !first.current) first.current = { v: typeof initial === "function" ? (initial as () => T)() : initial };
  const set: Setter<T> = useCallback((x) => useKeptStore.setState((s) => {
    const prev = (key in s.v ? s.v[key] : first.current?.v) as T;
    const next = typeof x === "function" ? (x as (p: T) => T)(prev) : x;
    return Object.is(prev, next) && key in s.v ? s : { v: { ...s.v, [key]: next } };
  }), [key]);
  return [has ? value : (first.current as { v: T }).v, set];
}

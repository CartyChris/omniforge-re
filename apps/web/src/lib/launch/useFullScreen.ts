import { useCallback, useEffect, useState, type RefObject } from "react";
import { exitFull, fullElement, requestFull } from "./fullscreen";

export function useFullScreen(box: RefObject<HTMLElement | null>, always = false) {
  const [native, setNative] = useState(false); const [fill, setFill] = useState(false);
  useEffect(() => { const f = () => setNative(!!box.current && fullElement() === box.current); const names = ["fullscreenchange", "webkitfullscreenchange"]; names.forEach((n) => document.addEventListener(n, f)); return () => names.forEach((n) => document.removeEventListener(n, f)); }, [box]);
  useEffect(() => { if (!fill) return; const f = (e: KeyboardEvent) => { if (e.key === "Escape") setFill(false); }; window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, [fill]);
  const toggle = useCallback(async () => { if (native) return exitFull(); if (fill) return setFill(false); if (!box.current || (await requestFull(box.current))) return; if (!always) setFill(true); }, [native, fill, box, always]);
  /** `cover`: the player must take the whole window by itself. `full`: it has the whole screen or window, either way. */
  return { cover: fill || always, full: native || fill, big: native || fill || always, toggle };
}

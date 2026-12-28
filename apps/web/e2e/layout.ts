import type { Page } from "@playwright/test";

/**
 * What does not fit on the page as it stands. The document's own width says nothing here: pages scroll inside <main>, so a page wider
 * than the phone only shows up there. Four things are reported, each with the element and by how many pixels:
 *  - wide:  something visible that reaches past the left or right edge of the window
 *  - spill: text that runs out of the box it is in, over whatever is next to it
 *  - squeezed: a button narrower than its label and padding
 *  - cut:   text that is cut off with nothing to show that it was (no ellipsis, no way to scroll to it)
 * A row meant to be swiped sideways (its own overflow-x: auto or scroll, inside the window) may hold wider content; <main> may not.
 */
export async function layoutProblems(page: Page, root = "body"): Promise<string[]> {
  return page.evaluate((root) => {
    const out: string[] = []; const W = document.documentElement.clientWidth; const css = new Map<Element, CSSStyleDeclaration>();
    const S = (e: Element) => { let s = css.get(e); if (!s) css.set(e, (s = getComputedStyle(e))); return s; };
    const name = (e: Element) => { const c = typeof e.className === "string" ? e.className.split(/\s+/).slice(0, 5).join(".") : ""; const t = (e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 50); return `<${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${c ? `.${c}` : ""}> "${t}"`; };
    const pageScroller = (e: Element) => e === document.documentElement || e === document.body || e.tagName === "MAIN";
    const xScroll = (e: Element) => /auto|scroll/.test(S(e).overflowX) && !pageScroller(e);
    const clips = (e: Element) => /hidden|clip/.test(S(e).overflowX);
    const start = document.querySelector(root) ?? document.body;
    // a scroller that is itself wider than its place is a fault of its own: only its content is excused
    for (const m of [document.documentElement, ...document.querySelectorAll("main")]) if (m.scrollWidth > m.clientWidth + 1) {
      const edge = m.getBoundingClientRect().left + m.clientWidth; let worst: Element | null = null, far = edge; for (const e of m.querySelectorAll("*")) { const r = e.getBoundingClientRect(); if (r.right <= far + 0.5) continue; let held = false; for (let p = e.parentElement; p && p !== m; p = p.parentElement) if (xScroll(p) || clips(p)) held = true; if (!held) { worst = e; far = r.right; } }
      out.push(`wide: ${m.tagName.toLowerCase()} scrolls sideways by ${m.scrollWidth - m.clientWidth}px, because of ${worst ? name(worst) : "something unseen"}`);
    }
    const seen = new Set<Element>();
    for (const e of start.querySelectorAll<HTMLElement>("*")) {
      if (e.closest("svg") && e.tagName !== "svg") continue; if (/^(SCRIPT|STYLE|OPTION|BR|SOURCE|TEMPLATE)$/.test(e.tagName)) continue;
      const s = S(e); const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || s.visibility === "hidden" || Number(s.opacity) === 0 || e.closest("[aria-hidden=true],[inert],[data-layout-ignore],.monaco-editor,.xterm")) continue;
      let inScroller = false, inClip = false, offscreen = false;
      for (let p = e.parentElement; p; p = p.parentElement) { if (xScroll(p)) { inScroller = true; break; } if (clips(p) && !pageScroller(p)) { const b = p.getBoundingClientRect(); if (r.left >= b.right || r.right <= b.left || r.top >= b.bottom || r.bottom <= b.top) offscreen = true; inClip = true; } if (seen.has(p)) { offscreen = true; break; } }
      if (offscreen) continue;
      if (!inScroller && !inClip && (r.right > W + 1 || r.left < -1)) { seen.add(e); out.push(`wide: ${name(e)} reaches ${Math.round(Math.max(r.right - W, -r.left))}px past the window`); continue; }
      const own = [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent!.trim()); if (!own.length || s.display === "inline" && !e.parentElement) continue;
      // where the text itself is drawn, not the box it was given
      const range = document.createRange(); let left = Infinity, right = -Infinity; for (const n of own) { range.selectNodeContents(n); for (const b of range.getClientRects()) if (b.width > 1) { left = Math.min(left, b.left); right = Math.max(right, b.right); } } if (right < left) continue;
      // a button squeezed until its label eats the padding: still inside its box here, over the edge on a device with a wider font
      if (e.tagName === "BUTTON" && s.textOverflow !== "ellipsis") { const room = r.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth); if (right - left > room + 2) { out.push(`squeezed: ${name(e)} needs ${Math.round(right - left)}px and has ${Math.round(room)}px`); continue; } }
      for (let p: Element | null = e, own2 = true; p && p !== document.documentElement; p = p.parentElement, own2 = false) {
        const ps = S(p); if (ps.display === "inline" || ps.display === "contents") continue; if (xScroll(p)) break; const b = p.getBoundingClientRect(); const over = Math.max(right - b.right, b.left - left);
        if (clips(p)) { if (over > 1.5 && !(own2 && ps.textOverflow === "ellipsis") && !pageScroller(p)) { const el = e.parentElement; const kind = ps.webkitLineClamp !== "none" || ps.textOverflow === "ellipsis" || (el && S(el).textOverflow === "ellipsis"); if (!kind) out.push(`cut: ${name(e)} loses ${Math.round(over)}px in ${name(p).split(" ")[0]}`); } break; }
        const hang = /^(pre-wrap|break-spaces)$/.test(s.whiteSpace) ? parseFloat(s.fontSize) * 0.4 : 0; // a space at the end of such a line hangs over the edge, unseen
        const boxed = ps.borderLeftWidth !== "0px" || ps.backgroundColor !== "rgba(0, 0, 0, 0)" || own2;
        if (boxed && over > 1.5 + hang) { out.push(`spill: ${name(e)} runs ${Math.round(over)}px out of ${name(p).split(" ")[0]}`); break; }
      }
    }
    return [...new Set(out)].slice(0, 40);
  }, root);
}

export const SIZES = {
  "small phone": { width: 320, height: 568 }, phone: { width: 393, height: 852 }, "phone sideways": { width: 852, height: 393 },
  tablet: { width: 768, height: 1024 }, "small laptop": { width: 1024, height: 700 }, laptop: { width: 1440, height: 900 },
} as const;

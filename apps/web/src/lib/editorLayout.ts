/** The parts of a Monaco editor, plain or diff, that this needs. */
export interface Resizable { layout(): void; getContainerDomNode(): HTMLElement; onDidDispose(done: () => void): unknown }

/**
 * Calls `changed` in the frame after an element's size changed, once however many reports come; returns how to stop. Acting inside the
 * ResizeObserver's own callback can change sizes that can't be reported in the same frame, and Safari then throws "ResizeObserver loop…" at the page.
 */
export function afterResize(el: Element, changed: () => void): () => void {
  let frame = 0;
  const watch = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(changed); }); watch.observe(el);
  return () => { watch.disconnect(); cancelAnimationFrame(frame); };
}

/** Keeps an editor as large as its container. Monaco's own `automaticLayout` lays the editor out inside the ResizeObserver's callback. */
export function fitToContainer(editor: Resizable): void {
  editor.layout(); editor.onDidDispose(afterResize(editor.getContainerDomNode(), () => editor.layout()));
}

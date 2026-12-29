/** The parts of a Monaco editor, plain or diff, that this needs. */
export interface Resizable { layout(): void; getContainerDomNode(): HTMLElement; onDidDispose(done: () => void): unknown }

/**
 * Keeps an editor as large as its container. Monaco's own `automaticLayout` lays the editor out inside the ResizeObserver's callback;
 * what that moves can't be reported in the same frame, and Safari throws "ResizeObserver loop…" at the page. Here it waits for the next frame.
 */
export function fitToContainer(editor: Resizable): void {
  let frame = 0;
  const watch = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => editor.layout()); });
  editor.onDidDispose(() => { watch.disconnect(); cancelAnimationFrame(frame); });
  editor.layout(); watch.observe(editor.getContainerDomNode());
}

import { useEffect, useRef, useState } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import { fitToContainer } from "@/lib/editorLayout";
import { langOf, monaco } from "@/lib/monaco";
import { useApp } from "@/lib/store";
import { Spinner } from "@/components/ui/primitives";

const opts = { fontSize: 13, fontFamily: "'JetBrains Mono Variable', ui-monospace, Menlo, monospace", minimap: { enabled: false }, scrollBeyondLastLine: false, tabSize: 2, renderWhitespace: "selection" as const, padding: { top: 12 }, smoothScrolling: true, bracketPairColorization: { enabled: true }, wordWrap: "off" as const };

/** Undo history lives in the model, so models are kept while a tab is open. `scope` (project or folder id) keeps equal paths apart. */
const modelPath = (scope: string, path: string) => `${scope}/${path}`;
export const forgetFile = (scope: string, path: string) => monaco.editor.getModel(monaco.Uri.parse(modelPath(scope, path)))?.dispose();
type CodeInstance = Parameters<NonNullable<React.ComponentProps<typeof Editor>["onMount"]>>[0];
const lf = (s: string) => s.replace(/\r\n?/g, "\n");

export function CodeEditor({ scope, jump, onJumped, path, value, onChange, readOnly, onMarkers }: { scope: string; jump?: { path: string; line: number } | null; onJumped?: () => void; path: string; value: string; onChange: (v: string) => void; readOnly?: boolean; onMarkers?: (m: { path: string; line: number; col: number; severity: "error" | "warning" | "info"; message: string }[]) => void }) {
  const theme = useApp((s) => s.settings.theme);
  const latest = useRef({ value, jump }); latest.current = { value, jump }; const ed = useRef<CodeInstance | null>(null);
  // at once, not animated: a resize while the editor opens would cancel the animation and leave the file at its top
  const go = () => { const j = latest.current.jump; if (!j || j.path !== path || !ed.current) return; ed.current.setPosition({ lineNumber: j.line, column: 1 }); ed.current.layout(); ed.current.revealLineInCenter(j.line, monaco.editor.ScrollType.Immediate); ed.current.focus(); onJumped?.(); };
  useEffect(go, [jump]); // eslint-disable-line react-hooks/exhaustive-deps
  const mounted = (e: CodeInstance) => {
    ed.current = e; fitToContainer(e); const m = e.getModel(); const now = latest.current.value;
    // the file may have changed while its tab was in the background (an accepted AI edit, a restore): catch up, as one undoable step
    if (m && lf(m.getValue()) !== lf(now)) { m.pushStackElement(); m.pushEditOperations([], [{ range: m.getFullModelRange(), text: now }], () => null); m.pushStackElement(); }
    go();
  };
  return (
    <Editor key={path} path={modelPath(scope, path)} keepCurrentModel onMount={mounted} language={langOf(path)} value={value} theme={theme === "dark" ? "vs-dark" : "light"} loading={<div className="grid h-full place-items-center"><Spinner /></div>} options={{ ...opts, readOnly }}
      onChange={(v) => onChange(v ?? "")}
      onValidate={(markers) => onMarkers?.(markers.map((m) => ({ path, line: m.startLineNumber, col: m.startColumn, severity: m.severity >= 8 ? "error" : m.severity >= 4 ? "warning" : "info", message: m.message })))} />
  );
}

export function DiffView({ path, original, modified, onChange }: { path: string; original: string; modified: string; onChange?: (v: string) => void }) {
  const theme = useApp((s) => s.settings.theme);
  const [inline, setInline] = useState(false);
  const widget = useRef<{ setModel(m: null): void } | null>(null);
  // @monaco-editor/react disposes the models before the widget lets go of them ("TextModel got disposed before DiffEditorWidget model got reset");
  // detaching the models first (our cleanup runs before the wrapper's) avoids the uncaught error when the diff is closed.
  useEffect(() => () => { try { widget.current?.setModel(null); } catch { /* already disposed */ } widget.current = null; }, []);
  useEffect(() => { const f = () => setInline(window.innerWidth < 900); f(); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  return <DiffEditor key={path} original={original} modified={modified} language={langOf(path)} theme={theme === "dark" ? "vs-dark" : "light"} loading={<div className="grid h-full place-items-center"><Spinner /></div>} options={{ ...opts, renderSideBySide: !inline, originalEditable: false }} onMount={(ed) => { widget.current = ed; fitToContainer(ed); ed.getModifiedEditor().onDidChangeModelContent(() => onChange?.(ed.getModifiedEditor().getValue())); }} />;
}

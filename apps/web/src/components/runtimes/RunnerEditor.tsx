import "@/lib/monaco"; // bundled Monaco + workers, same origin
import { useEffect, useRef } from "react";
import Editor from "@monaco-editor/react";
import { fitToContainer } from "@/lib/editorLayout";
import { useApp } from "@/lib/store";
import { Spinner } from "@/components/ui/primitives";

/** Monaco for the Code Runners: one model per file path, explicit language, Ctrl/Cmd+Enter runs. */
export default function RunnerEditor({ path, language, value, onChange, onRun }: { path: string; language: string; value: string; onChange: (v: string) => void; onRun: () => void }) {
  const theme = useApp((s) => s.settings.theme);
  const run = useRef(onRun); useEffect(() => { run.current = onRun; }, [onRun]);
  return (
    <Editor path={`runner/${path}`} language={language} value={value} theme={theme === "dark" ? "vs-dark" : "light"}
      loading={<div className="grid h-full place-items-center"><Spinner /></div>}
      options={{ fontSize: 13, fontFamily: "'JetBrains Mono Variable', ui-monospace, Menlo, monospace", minimap: { enabled: false }, scrollBeyondLastLine: false, tabSize: 4, padding: { top: 10 } }}
      onChange={(v) => onChange(v ?? "")}
      onMount={(ed, monaco) => { fitToContainer(ed); ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => run.current()); }} />
  );
}

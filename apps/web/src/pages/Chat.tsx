import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ArrowDown, Upload, BookmarkPlus, Bot, Check, CheckCircle2, CircleAlert, Copy, Download, ExternalLink, Eye, FolderOpen, Gauge, Loader2, MessageSquarePlus, Navigation, Network, PanelRightClose, Paperclip, Pencil, Pin, PinOff, Play, RefreshCw, Send, StopCircle, Trash2, User, Workflow, X, Zap } from "lucide-react";
import { bestOfN, buildHtmlDocument, chatWithContinuation, collect, composeMessage, CONTINUE_PROMPT, createSnapshot, detectPreview, extractFiles, missionTools, modelKey, oneShotRequest, pickFastModel, revertCompaction, runMission, runOrchestrator, runToolTurn, singleChatRequest, slugify, stitchContinuation, uid, visionAlternative, visionCheck, type ChatMessage, type Conversation, type GeneratedFile, type ImageAttachment, type MissionToolImpl, type ModelInfo, type OrchestratorEvent } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { loadProviders } from "@/lib/ai";
import type { PickedFile } from "@/lib/analyze";
import { useComposerAttachments, type ComposerItem } from "@/components/ai/useComposerAttachments";
import { AttachmentTray } from "@/components/ai/AttachmentTray";
import { chatHost } from "@/lib/chatHost";
import { cn } from "@/lib/utils";
import { addPrompt, chatFileName, chatToMarkdown, expandSlash, loadPrompts, matchSlash, orderChats, pluginPrompts, savePrompts, type SlashItem } from "@/lib/slash";
import { useAuthorization } from "@/components/domain/Omnibox";
import { Badge, Button, Card, EmptyState, Input, SectionTitle, Segmented, Textarea } from "@/components/ui/primitives";
import { Select } from "@/components/ui/overlay";
import { Markdown } from "@/components/ui/Markdown";
import { LivePreview, zipFiles, type ConsoleEntry } from "@/components/preview/LivePreview";
import { ExportMenu, type ExportOption } from "@/components/ui/ExportMenu";
import { exportChat as exportWorkChat, readWork } from "@/lib/exportWork";
import { hasHandoff, takeHandoff } from "@/lib/handoff";
import { SteeringPanel } from "@/components/ai/SteeringPanel";
import { steeredProvider } from "@/lib/steering";
import { openInNewTab } from "@/components/preview/DeviceFrame";
import { MissionPanel } from "@/components/ai/MissionPanel";
import { ReferencesDrawer } from "@/components/ai/ReferencesDrawer";
import { BestOfView, CitationReportView, CompactionNotice, VerifyReportView, type BestOfInfo } from "@/components/ai/AnswerChecks";
import { checkAnswer, judgeFor, missionOf, patchScope, prepareTurn, scopeOf, setMission, useMissionStore, useScope, type AnswerChecks } from "@/lib/mission";
import { asRun, finishRun, runByScope, runNote, runSteps, runText, startRun, steerRun, stopRun, useRunByScope, useRuns, type RunStep } from "@/lib/runs";
import { STATUS_NOTE, stripStatusNote } from "@/lib/recovery";
import { useDraft } from "@/lib/draft";
import { followAfterScroll } from "@/lib/followScroll";

const picked = (items: ComposerItem[]): PickedFile[] => items.filter((i) => i.file).map((i) => ({ path: i.path, file: i.file! }));
type Mode = "single" | "orchestrator" | "quick";
type Step = RunStep;
type Msg = ChatMessage & { trace?: Step[]; mode?: Mode; /** citation checks, verify report (1.6) */ checks?: AnswerChecks; bestOf?: BestOfInfo; /** the run that wrote it (History), and runs that continued it */ runId?: string; contRuns?: string[]; /** cut off by a reload or crash: offer Continue */ interrupted?: boolean };
type Chat = Omit<Conversation, "messages"> & { messages: Msg[]; mode?: Mode; pinned?: boolean; /** workspace folder its generated files are saved in */ folder?: string };
/** Quick steering notes; "fix" sends the preview console's errors. */
const STEER_CHIPS = [{ id: "mobile", text: "Make it mobile-friendly" }, { id: "dark", text: "Add dark mode" }, { id: "fix", text: "Fix errors from console" }, { id: "fun", text: "Make it more fun" }] as const;
/** A generated file path made safe to store under a workspace folder. */
const safeRel = (p: string) => p.split("/").filter((x) => x && x !== "." && x !== "..").join("/");

const PREFIX = "aichat:";
/** Attachments the orchestrator can analyse (archives, folders, specs…): every attached original file. */
const SUGGEST: Record<Mode, { emoji: string; text: string; desc: string }[]> = {
  orchestrator: [
    { emoji: "🔎", text: "Analyse https://example.com and list its features with evidence", desc: "Crawl a site and map what it really does" },
    { emoji: "🧭", text: "Analyse github.com/vercel/next.js-examples… and explain the architecture", desc: "Read a repo and explain how it fits together" },
    { emoji: "⚖️", text: "Compare my two latest investigations using subagents", desc: "Pit two investigations against each other" },
    { emoji: "🛠️", text: "Rebuild the checkout flow of my latest investigation in Next.js", desc: "Turn findings into a working app" },
  ],
  quick: [
    { emoji: "⚡", text: "What's the difference between PUT and PATCH?", desc: "One fast, tight answer" },
    { emoji: "🧮", text: "Write a regex that matches ISO dates", desc: "Turn on Best of N when it must be right" },
  ],
  single: [
    { emoji: "🔐", text: "Explain how OAuth PKCE works", desc: "A crisp explainer on a tricky topic" },
    { emoji: "🐛", text: "Review the attached file for bugs", desc: "Hunt bugs in whatever you attach" },
    { emoji: "🗂️", text: "Draft a data model for a booking app", desc: "Sketch entities, fields and relations" },
  ],
};
/** Enter that only confirms an IME word. Safari (and the Mac app) reports it after the composition ended, marked by key code 229. */
const composing = (e: React.KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;
/** Attachments of the messages sent in this tab, so Regenerate and Edit & resend send the same files again (the chat only stores their names). */
const sentFiles = new Map<string, { items: ComposerItem[]; anyway: boolean }>();
const rememberFiles = (id: string, items: ComposerItem[], anyway: boolean) => {
  if (!items.length) return;
  sentFiles.set(id, { items, anyway });
  if (sentFiles.size > 20) sentFiles.delete(sentFiles.keys().next().value!); // the oldest: images can be large
};
/** The user's text without the "📎 files" note added when it was sent. */
const stripNote = (s: string) => s.replace(/\n\n📎 [^\n]*$/u, "");
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
function CopyMsg({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <Button size="icon-sm" variant="ghost" aria-label="Copy text" title="Copy" onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1_400); }, () => toast.error("Couldn't copy: clipboard access is blocked"))}>{done ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}</Button>;
}

function Trace({ steps, open }: { steps: Step[]; open?: boolean }) {
  if (!steps.length) return null;
  const done = steps.filter((s) => s.status !== "running").length;
  return (
    <details open={open} className="rounded-lg border border-line bg-bg/60 text-[12px]" data-testid="chat-trace">
      <summary className="cursor-pointer select-none px-2.5 py-1.5 text-muted">{steps.filter((s) => s.kind === "subagent").length ? "Agents & tools" : "Tools"} · {done}/{steps.length} steps</summary>
      <ul className="space-y-1 border-t border-line px-2.5 py-2">
        {steps.map((s) => <li key={`${s.agent ?? "main"}:${s.id}`} className={cn("flex items-start gap-1.5", s.agent && "pl-4")}>
          {s.status === "running" ? <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-accent" aria-label="running" /> : s.status === "ok" ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-ok" aria-label="done" /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-danger" aria-label="failed" />}
          <span className="min-w-0 break-words"><span className="font-medium text-fg">{s.kind === "subagent" && <Workflow className="mr-1 inline size-3 align-[-1px]" />}{s.label}</span>{s.detail && <span className="text-muted"> — {s.detail}</span>}</span>
        </li>)}
      </ul>
    </details>
  );
}

export default function ChatPage() {
  const { project, mutate, models, settings } = useApp();
  const nav = useNavigate();
  const { guard, dialog } = useAuthorization();
  const chats = useMemo(() => ((project?.conversations ?? []) as Chat[]).filter((c) => c.id.startsWith(PREFIX)).reverse(), [project?.conversations]);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** id for the first chat when there are none yet, so Mission/References can be set up before the first message */
  const [draftId] = useState(() => `${PREFIX}${uid("c")}`);
  // activeId of a chat not saved yet = a fresh conversation; otherwise show the chosen (or latest) one
  const isNew = activeId !== null && !chats.some((c) => c.id === activeId);
  const active = isNew ? undefined : chats.find((c) => c.id === activeId) ?? chats[0];
  const shown = active?.messages ?? [];
  const [mode, setMode] = useState<Mode>("orchestrator");
  const [modelId, setModelId] = useState("");
  const [text, setText] = useDraft("chat"); // what is being typed survives a reload or a closed tab, until it is sent
  const att = useComposerAttachments(); const steerAtt = useComposerAttachments();
  // the answer being written lives in the run registry, not in this page: it keeps going when you switch sections and shows again when you return
  const viewId = active?.id ?? activeId ?? draftId;
  const liveRun = useRunByScope(viewId);
  const live = liveRun ? { text: liveRun.text, steps: liveRun.steps } : null;
  const liveMode = (liveRun?.data.mode as Mode | undefined) ?? mode;
  const [params] = useSearchParams(); const wanted = params.get("c");
  useEffect(() => { if (wanted && wanted !== activeId) setActiveId(wanted); }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  // a prompt handed over (Frankenstein builder): wait until a model is connected so the composer exists, then fill it
  useEffect(() => { if (!models.length) return; const h = takeHandoff(); if (h) { setActiveId(`${PREFIX}${uid("c")}`); setMode(h.mode); setText(h.text); toast.info("Prompt ready: review it, pick a model, then Send."); } }, [models.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const end = useRef<HTMLDivElement>(null); const fileRef = useRef<HTMLInputElement>(null); const input = useRef<HTMLTextAreaElement>(null);
  // power-user bits: slash menu + saved prompts, inline edit, sidebar search/rename
  const [prompts, setPrompts] = useState(loadPrompts);
  const [menuIdx, setMenuIdx] = useState(0); const [dismissed, setDismissed] = useState<string | null>(null);
  const [query, setQuery] = useState(""); const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const listed = useMemo(() => orderChats(chats, query), [chats, query]);
  // live preview + steering
  const [pvHidden, setPvHidden] = useState(false); const [pvMsg, setPvMsg] = useState<string | null>(null); const [mobileTab, setMobileTab] = useState<"chat" | "preview">("chat");
  const [pvWidth, setPvWidth] = useState(() => { try { return Number(localStorage.getItem("omniforge.chat.previewWidth")) || 560; } catch { return 560; } });
  const [steer, setSteer] = useState(""); const consoleLog = useRef<ConsoleEntry[]>([]);
  const items = useMemo(() => matchSlash(text, [...prompts, ...pluginPrompts()]), [text, prompts]); // plugin commands are `/plugin:command`
  const menuOpen = items.length > 0 && dismissed !== text;
  const idx = Math.max(0, Math.min(menuIdx, items.length - 1));

  const usable = useMemo(() => models.filter((m) => m.capabilities.includes("chat") && (!settings.localOnly || m.local) && (mode !== "orchestrator" || (m.capabilities.includes("tools") && !m.provider.startsWith("cli:")))), [models, settings.localOnly, mode]);
  const prefs = useMissionStore((s) => s.prefs); const setPrefs = useMissionStore((s) => s.setPrefs);
  useEffect(() => { if (!usable.some((m) => modelKey(m) === modelId)) { const fast = mode === "quick" ? pickFastModel(usable, prefs.fast) : undefined; setModelId(fast ? modelKey(fast) : usable[0] ? modelKey(usable[0]) : ""); } }, [usable, modelId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (mode === "quick") { const fast = pickFastModel(usable, prefs.fast); if (fast) setModelId(modelKey(fast)); } }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  // follow the answer only while the reader is at the end: scrolling up to read must not be undone by the next word
  const atEnd = useRef(true); const lastTop = useRef(0); const [away, setAway] = useState(false);
  const onLogScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    atEnd.current = followAfterScroll(atEnd.current, lastTop.current, { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight });
    lastTop.current = el.scrollTop; setAway(!atEnd.current);
  };
  const toLatest = () => { atEnd.current = true; setAway(false); end.current?.scrollIntoView({ block: "end" }); };
  useEffect(() => { toLatest(); }, [viewId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (atEnd.current) end.current?.scrollIntoView({ block: "end" }); }, [active?.messages.length, live?.text, live?.steps.length]);
  /** Back to the message box, except on touch screens, where that would open the keyboard over the answer. */
  const focusBox = () => { if (!window.matchMedia("(pointer: coarse)").matches) input.current?.focus(); };
  // Send becomes Stop in place: hand focus back to the message box, so a second Enter or Space cannot stop the answer
  const sendBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (sendBtn.current && document.activeElement === sendBtn.current) focusBox(); }, [!!live]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (active?.mode) setMode(active.mode); }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (id: string, f: (c: Chat) => Chat, title?: string) => mutate((p) => {
    const list = p.conversations as Chat[];
    return { ...p, conversations: list.some((c) => c.id === id) ? list.map((c) => (c.id === id ? f(c) : c)) : [...list, f({ id, title: title ?? "New chat", messages: [], mode })] };
  });
  const newChat = () => { setActiveId(`${PREFIX}${uid("c")}`); att.clear(); };
  const importChat = async (f: File) => {
    try {
      const w = readWork(f.name, new Uint8Array(await f.arrayBuffer()));
      if (w.kind !== "chat") throw new Error(`That is a ${w.kind} export. Import it in ${w.kind === "run" ? "History" : "Settings → Data"}.`);
      const id = `${PREFIX}${uid("c")}`; const c = w.conversation as Chat;
      save(id, () => ({ ...c, id, title: `${c.title || "Chat"} (imported)`, messages: c.messages.map((m) => ({ ...m })) }));
      setActiveId(id); toast.success(`Imported “${c.title}” with ${c.messages.length} message(s).`);
    } catch (e) { toast.error((e as Error).message); }
  };
  const chatExports = (c: Chat): ExportOption[] => [
    { label: "Markdown", hint: "readable transcript", build: () => ({ name: chatFileName(c.title), data: chatToMarkdown(c), type: "text/markdown" }) },
    { label: "JSON", hint: "re-importable here or in another browser", build: () => exportWorkChat(c, "json") },
  ];
  const del = (id: string) => { const r = runByScope(id); if (r) stopRun(r.id); mutate((p) => ({ ...p, conversations: p.conversations.filter((c) => c.id !== id) })); if (active?.id === id) setActiveId(null); };
  const selected = usable.find((m) => modelKey(m) === modelId);
  const blockedImages = att.vision(selected).blocked;
  const visionAlt = visionAlternative(usable);

  const lastCited = useRef<AnswerChecks["cited"]>([]);
  const missionRun = useRunByScope(`mission:${viewId}`); const missionRunning = !!missionRun;
  const [ctxInfo, setCtxInfo] = useState<{ used: number; budget: number; window: number } | null>(null);
  /**
   * Send `raw`. With `base`, the conversation is first cut back to `base` (edit & resend, regenerate) and attachments are left alone.
   * `o.extra`: attachments for this turn when it is a steer (the composer's own attachments are used otherwise).
   * Returns the answer and token usage (null when nothing ran or it was stopped) so Mission "Run until done" can drive turns.
   */
  const send = async (raw: string, base?: Msg[], chatId?: string, o: { tools?: Record<string, MissionToolImpl>; auto?: boolean; extra?: { items: ComposerItem[]; anyway: boolean }; /** continue this cut-off answer instead of asking something new */ cont?: Msg; /** called once nothing stops the message from going out */ onSent?: () => void } = {}): Promise<{ text: string; input: number; output: number } | null> => {
    const q = raw.trim(); const model = usable.find((m) => modelKey(m) === modelId) as ModelInfo | undefined;
    const id = chatId ?? (isNew ? activeId! : active?.id ?? draftId);
    // one answer at a time per chat (another chat can run meanwhile)
    if (q && !model && !runByScope(id)) { toast.error(usable.length ? "Pick a model first." : "No chat model is available yet: models are still loading, or none is set up (Connect)."); return null; }
    if (q && att.busy) { toast.info("Attachments are still being prepared. Send again in a moment."); return null; }
    if (!q || runByScope(id) || !model) return null;
    const extra = o.extra; const cont = o.cont;
    const fl = extra?.items ?? (base || o.auto || cont ? [] : att.items);
    const anyway = extra ? extra.anyway : att.sendAnyway;
    const vc = visionCheck(fl, model);
    if (!vc.ok && !anyway) { toast.error(`${vc.message} Pick a vision-capable model, choose “Include images anyway”, or remove the images.`); return null; }
    o.onSent?.(); setActiveId(id);
    // read the conversation fresh from the store: automatic mission turns run back to back
    const stored = ((useApp.getState().project?.conversations ?? []) as Chat[]).find((c) => c.id === id)?.messages ?? [];
    // Continue: the conversation up to the cut-off answer (without its status note); the rest is joined onto that answer
    const prior = cont ? stored.slice(0, stored.findIndex((m) => m.id === cont.id) + 1).map((m) => (m.id === cont.id ? { ...m, content: stripStatusNote(m.content) } : m)) : base ?? stored;
    const attachedNote = fl.length ? `\n\n📎 ${fl.length === 1 ? fl[0]!.path : `${fl.length} files`}` : "";
    const composed = composeMessage(q, fl);
    const userMsg: Msg = { id: uid("m"), role: "user", content: q + attachedNote, at: new Date().toISOString() };
    rememberFiles(userMsg.id, fl, anyway);
    const chatTitle = ((useApp.getState().project?.conversations ?? []) as Chat[]).find((c) => c.id === id)?.title ?? q.slice(0, 60);
    if (!cont) save(id, (c) => ({ ...c, mode, messages: [...(base ?? c.messages), userMsg] }), q.slice(0, 60));
    setPvMsg(null); let next: (() => void) | null = null;
    if (!o.auto) { atEnd.current = true; setAway(false); }
    if (!base && !o.auto && !cont) setText("");
    const run = startRun({ scope: id, kind: "chat", title: chatTitle, route: `/chat?c=${encodeURIComponent(id)}`, projectId: useApp.getState().project?.id, model: `${model.provider}/${model.id}`, detail: cont ? "" : q.slice(0, 4_000), data: { mode }, persist: { mode, ...(cont ? { continues: cont.id } : {}) } });
    const ctrl = run.abort; let steps: Step[] = []; let acc = ""; let standIn: string | undefined;
    const show = (t: string) => { acc = t; runText(run.id, t); };
    const upd = (f: (s: Step[]) => Step[]) => { steps = f(steps); runSteps(run.id, () => steps); };
    const usage = { input: 0, output: 0 };
    const onContinue = (n: number) => upd((s) => [...s, { kind: "tool", id: `continue-${n}`, label: `Continued (${n})`, status: "ok", detail: "the answer reached the model's output limit, so it was asked for the rest" }]);
    let status: "done" | "stopped" | "error" = "done"; let failure: string | undefined;
    try {
      const imgs = composed.images;
      const { providers } = await loadProviders(); const raw = providers.find((p) => p.id === model.provider);
      if (!raw) throw new Error(`${model.provider} isn't available (is it enabled and unlocked?)`);
      const provider = steeredProvider(raw, id, model); // this chat's steering (temperature, budget, reasoning, persona, prompt, notes)
      // 1.6: mission state + ledger tools, pinned references with citation ids, verifier feedback, automatic compaction
      const sc = scopeOf(id);
      const withMission = mode !== "quick" && !!sc.missionOn && !!sc.mission?.goal.trim();
      const tools = withMission ? o.tools ?? missionTools(() => missionOf(id), (m) => setMission(id, m)) : undefined;
      if (tools && !model.capabilities.includes("tools")) throw new Error(`Mission mode needs a tool-calling model; ${model.name ?? model.id} can't call tools. Pick another model or turn the mission off.`);
      const prep = await prepareTurn({ scope: id, query: q, prior, model, provider: raw, signal: ctrl.signal, withMission: mode !== "quick", baseSystemTokens: mode === "orchestrator" ? 1_100 : 350 });
      setCtxInfo(prep.tokens); lastCited.current = prep.cited;
      if (prep.compacted) toast.info(`Context compacted: ${prep.compacted.removed.length} earlier messages summarised (~${prep.compacted.tokensBefore.toLocaleString()} → ~${prep.compacted.tokensAfter.toLocaleString()} tokens).`);
      if (prep.compactError) toast.warning(prep.compactError);
      const history = prep.history;
      let answer: string; let bestOf: BestOfInfo | undefined;
      // a backup model finished this answer: it stands in the steps and is named as the author
      const took = (e: { from: string; label: string; reason: string }) => { standIn = e.label; upd((s) => [...s, { kind: "tool", id: uid("sw"), label: `${e.label} took over`, status: "ok", detail: `${e.from}: ${e.reason}` }]); };
      if (mode === "orchestrator") {
        const onEvent = (e: OrchestratorEvent) => {
          if (e.type === "text") show(e.text);
          else if (e.type === "tool") upd((s) => [...s, { kind: "tool", id: e.id, agent: e.agent, label: `${e.agent ? `${e.agent} · ` : ""}${e.name}`, status: "running", detail: JSON.stringify(e.args).slice(0, 120), args: JSON.stringify(e.args) }]);
          else if (e.type === "tool_result") upd((s) => s.map((x) => (x.id === e.id && x.agent === e.agent && x.kind === "tool" ? { ...x, status: e.ok ? "ok" : "failed", detail: e.summary || x.detail, output: e.output ?? e.summary } : x)));
          else if (e.type === "switched") took(e);
          else if (e.type === "team_agent") { const tid = `team:${e.id}`; const st = e.status === "running" ? "running" as const : e.status === "done" ? "ok" as const : "failed" as const; upd((s) => s.some((x) => x.id === tid) ? s.map((x) => (x.id === tid ? { ...x, status: st, detail: e.detail ?? x.detail } : x)) : [...s, { kind: "subagent", id: tid, label: `${e.name}${e.model ? ` · ${e.model}` : ""}`, status: st, detail: e.detail ?? e.objective.slice(0, 140) }]); }
          else if (e.type === "subagent") upd((s) => s.some((x) => x.kind === "subagent" && x.id === e.id) ? s.map((x) => (x.kind === "subagent" && x.id === e.id ? { ...x, status: e.status === "running" ? "running" : e.status === "done" ? "ok" : "failed", output: e.output } : x)) : [...s, { kind: "subagent", id: e.id, label: `${e.id} · ${e.role}`, status: "running", detail: e.objective.slice(0, 140), args: e.objective }]);
        };
        const r = await runOrchestrator({ provider, model, history, message: q, images: imgs, host: chatHost(picked(fl)), onEvent, signal: ctrl.signal, extraTools: tools, systemAppend: prep.systemAppend });
        answer = r.text; if (r.usage) { usage.input = r.usage.input; usage.output = r.usage.output; }
        if (r.investigations.length) answer += `\n\nInvestigations used: ${r.investigations.join(", ")}`;
      } else if (mode === "quick") {
        // fast path: no tools, no plan, tight prompt; optional Best of N with a judge
        const n = prefs.bestOf > 1 ? prefs.bestOf : 1;
        const req = (i: number) => ({ ...oneShotRequest({ model: model.id, message: q, history, system: prep.systemAppend || undefined, temperature: n > 1 ? Math.min(1.2, 0.3 + i * 0.3) : undefined }), signal: ctrl.signal });
        if (n > 1) {
          const judge = await judgeFor(model, raw);
          show(`Writing ${n} drafts…`);
          const r = await bestOfN({ n, task: q, judge, signal: ctrl.signal, draft: async (i, sig) => { const c = await collect(provider.chat({ ...req(i), signal: sig ?? ctrl.signal })); usage.input += c.usage.input; usage.output += c.usage.output; return c.text; } });
          answer = r.winner.text; show(answer);
          bestOf = { drafts: r.drafts, winner: r.winner.id, why: r.result?.why, scores: r.result?.scores, reasons: r.result?.reasons, note: r.note, judge: r.result?.judge };
        } else {
          for await (const e of chatWithContinuation(provider, req(0), { onContinue })) { if (e.type === "text") show(acc + e.text); else if (e.type === "switched") took(e); else if (e.type === "usage") { usage.input += e.input; usage.output += e.output; } }
          answer = acc;
        }
      } else {
        const texts = fl.filter((f) => f.kind === "text" && f.text !== undefined && !f.error && !composed.skipped.includes(f.name)).map((f) => ({ name: f.path, text: f.text! }));
        const unread = fl.filter((f) => f.kind === "file" || f.error).length + composed.skipped.length;
        const req = singleChatRequest({ model: model.id, history, message: q, attachments: texts, images: imgs });
        if (prep.systemAppend) req.system = `${req.system}\n\n${prep.systemAppend}`;
        if (tools) {
          const last = req.messages.at(-1)!.content;
          const r = await runToolTurn({ provider, model, system: req.system!, history, message: typeof last === "string" ? last : q, tools, signal: ctrl.signal, onText: (t) => show(t),
            onTool: (call, out, ok) => upd((s) => [...s, { kind: "tool", id: call.id, label: call.name, status: ok ? "ok" : "failed", detail: out.split("\n")[0]!.slice(0, 160), args: JSON.stringify(call.args), output: out }]) });
          acc = r.text; usage.input = r.input; usage.output = r.output;
        } else {
          // long one-shot answers: the model's whole output budget, and when it still stops at the limit it is asked for the rest
          for await (const e of chatWithContinuation(provider, { ...req, signal: ctrl.signal, maxTokens: Math.min(model.maxOutput ?? 8192, 64_000) }, { onContinue })) { if (e.type === "text") show(acc + e.text); else if (e.type === "switched") took(e); else if (e.type === "usage") { usage.input += e.input; usage.output += e.output; } }
        }
        answer = acc + (unread ? `\n\n_(${unread} attached file(s) were not text or too large to include; switch to Orchestrator to analyse them)_` : "");
      }
      let checks: AnswerChecks | undefined;
      const sc2 = scopeOf(id);
      if (prep.cited.length || sc2.verify) {
        upd((s) => [...s, { kind: "tool", id: "checks", label: sc2.verify && !o.auto ? "Checking citations and verifying" : "Checking citations", status: "running" }]);
        if (o.auto) patchScope(id, (x) => ({ ...x, verify: false }));
        try { checks = await checkAnswer({ scope: id, question: q, answer, cited: prep.cited, model, provider: raw, signal: ctrl.signal }); upd((s) => s.map((x) => (x.id === "checks" ? { ...x, status: "ok" } : x))); }
        finally { if (o.auto) patchScope(id, (x) => ({ ...x, verify: sc2.verify })); }
      }
      runText(run.id, answer);
      const meta = { model: standIn ?? `${model.provider}/${model.id}`, at: new Date().toISOString(), trace: steps, mode, ...(checks && (checks.citations || checks.verify || checks.cited) ? { checks } : {}), ...(bestOf ? { bestOf } : {}) };
      let full = answer;
      if (cont) save(id, (c) => ({ ...c, messages: c.messages.map((m) => { if (m.id !== cont.id) return m; full = stitchContinuation(stripStatusNote(m.content), answer); return { ...m, ...meta, content: full, trace: [...(m.trace ?? []), ...steps], interrupted: false, contRuns: [...(m.contRuns ?? []), run.id] }; }) }));
      else save(id, (c) => ({ ...c, messages: [...c.messages, { id: uid("m"), role: "assistant", content: answer || "(no answer)", runId: run.id, ...meta }] }));
      asRun(run.id, () => persistFiles(id, full, q.slice(0, 60)));
      if (!base && !extra && !o.auto && !cont) for (const f of fl) att.remove(f.id); // only what was sent: files added for the next message stay
      return { text: answer, ...usage };
    } catch (e) {
      const stopped = (e as Error).name === "AbortError"; const note = stopped ? (useRuns.getState().runs[run.id]?.steer as { text: string; items: ComposerItem[] } | null) : null;
      status = stopped ? "stopped" : "error"; failure = stopped ? (note ? "steered" : undefined) : (e as Error).message;
      if (!stopped) toast.error((e as Error).message);
      const tag = `_(${note ? "steered" : stopped ? "stopped" : `error: ${(e as Error).message.replace(/\s+/g, " ")}`})_`; // one line, or Continue would not recognise it
      const failedSteps = steps.map((s) => (s.status === "running" ? { ...s, status: "failed" as const } : s));
      let partial: Msg = { id: uid("m"), role: "assistant", content: `${acc}${acc ? "\n\n" : ""}${tag}`, model: `${model.provider}/${model.id}`, at: new Date().toISOString(), trace: failedSteps, mode, runId: run.id };
      if (cont) save(id, (c) => ({ ...c, messages: c.messages.map((m) => { if (m.id !== cont.id) return m; partial = { ...m, content: `${stitchContinuation(stripStatusNote(m.content), acc)}\n\n${tag}`, trace: [...(m.trace ?? []), ...failedSteps], contRuns: [...(m.contRuns ?? []), run.id] }; return partial; }) }));
      else save(id, (c) => ({ ...c, messages: [...c.messages, partial] }));
      asRun(run.id, () => persistFiles(id, stripStatusNote(partial.content), q.slice(0, 60))); // the finished files of a partial answer are kept too
      if (note && o.auto) { patchScope(id, (x) => ({ ...x, feedback: `The user steered: ${note.text}` })); finishRun(run.id, status, failure); return { text: acc, ...usage }; } // the mission's next turn picks it up
      // steering: continue from the partial answer with the note as a new user turn
      if (note) next = () => void send(note.text, cont ? [...prior.slice(0, -1), partial] : [...prior, userMsg, partial], id, { extra: { items: note.items, anyway: true } });
      if (!stopped && o.auto) { finishRun(run.id, status, failure); throw e; }
    } finally { if (useRuns.getState().runs[run.id]) finishRun(run.id, status, failure); }
    next?.();
    return null;
  };
  /** Mission "Run until done": automatic turns through `send` until every criterion is verified, it is blocked, or the budget runs out. */
  const runMissionAuto = async () => {
    const model = selected; if (!model || missionRunning) return;
    if (mode === "quick") { toast.error("Run until done needs Single model or Orchestrator mode (Quick has no tools)."); return; }
    if (!model.capabilities.includes("tools")) { toast.error(`${model.name ?? model.id} can't call tools, which mission runs need.`); return; }
    const id = isNew ? activeId! : active?.id ?? draftId; setActiveId(id);
    // the mission is a run of its own: it keeps going (and can be stopped from the top bar) when you leave AI Chat
    const mr = startRun({ scope: `mission:${id}`, kind: "mission", title: `Mission: ${(missionOf(id)?.goal ?? "").slice(0, 80) || "run until done"}`, route: `/chat?c=${encodeURIComponent(id)}`, projectId: useApp.getState().project?.id, model: `${model.provider}/${model.id}`, detail: missionOf(id)?.goal });
    const ctrl = mr.abort; let status: "done" | "stopped" | "error" = "done"; let detail: string | undefined;
    try {
      const { providers } = await loadProviders(); const raw = providers.find((p) => p.id === model.provider);
      if (!raw) throw new Error(`${model.provider} isn't available (is it enabled and unlocked?)`);
      const judge = await judgeFor(model, raw);
      const first = text.trim(); if (first) setText("");
      let turnNo = 0;
      const done = await runMission({ get: () => missionOf(id), set: (m) => setMission(id, m), judge, model, signal: ctrl.signal, firstMessage: first || undefined,
        references: () => (lastCited.current ?? []).map((c) => ({ id: c.cite, label: c.label, text: c.text })),
        turn: async (t) => { runNote(mr.id, `Turn ${++turnNo}: ${t.message.slice(0, 300)}`); const r = await send(t.message, undefined, id, { tools: t.tools, auto: true }); if (!r) throw new DOMException("Stopped", "AbortError"); return r; } });
      detail = `${done.status}: ${done.stopReason ?? ""}`;
      (done.status === "done" ? toast.success : toast.warning)(`Mission ${done.status}: ${done.stopReason ?? ""}`);
    } catch (e) { if ((e as Error).name === "AbortError") status = "stopped"; else { status = "error"; detail = (e as Error).message; toast.error((e as Error).message); } }
    finally { finishRun(mr.id, status, detail); }
  };
  const stopMission = () => { if (missionRun) stopRun(missionRun.id); if (liveRun) stopRun(liveRun.id); };
  /** Save an answer's files into the project workspace under chat/<slug>/ (checkpointing first when they'd overwrite). */
  const persistFiles = (id: string, text: string, title: string) => {
    const found = extractFiles(text); if (!found.length) return;
    mutate((p) => {
      const chat = (p.conversations as Chat[]).find((c) => c.id === id);
      const folder = chat?.folder ?? `chat/${slugify(chat?.title ?? title)}-${id.slice(-4).toLowerCase()}`;
      const q = Object.keys(p.workspace.files).some((k) => k.startsWith(`${folder}/`)) ? createSnapshot(p, `Before AI Chat update · ${folder}`).project : p;
      const ws = { ...q.workspace.files }; for (const f of found) { const r = safeRel(f.path); if (r) ws[`${folder}/${r}`] = f.content; }
      return { ...q, workspace: { ...q.workspace, files: ws }, conversations: (q.conversations as Chat[]).map((c) => (c.id === id ? { ...c, folder } : c)) as typeof q.conversations };
    });
  };
  const openInWorkspace = (folder: string, fs: GeneratedFile[]) => {
    const entry = fs.find((f) => /(?:^|\/)index\.html?$/.test(f.path)) ?? fs[0]; if (!entry) return;
    const path = `${folder}/${safeRel(entry.path)}`;
    mutate((p) => ({ ...p, workspace: { ...p.workspace, files: { ...Object.fromEntries(fs.map((f) => [`${folder}/${safeRel(f.path)}`, f.content])), ...p.workspace.files }, open: p.workspace.open.includes(path) ? p.workspace.open : [...p.workspace.open, path], active: path } }));
    nav("/workspace");
  };
  const steerNow = (note: string) => {
    const n = note.trim(); if (!n || !liveRun || steerAtt.busy) return;
    if (steerAtt.vision(selected).blocked) { toast.error(`${steerAtt.vision(selected).message} Choose “Include images anyway” or remove the images.`); return; }
    steerRun(liveRun.id, { text: n, items: steerAtt.items }); setSteer(""); steerAtt.clear();
  };
  const chipText = (id: (typeof STEER_CHIPS)[number]["id"], text: string) => {
    if (id !== "fix") return text;
    const errs = consoleLog.current.filter((l) => l.level === "error").map((l) => `- ${l.text}`);
    return errs.length ? `Fix these errors from the preview console:\n${errs.slice(-20).join("\n")}` : "Check the code for errors and fix them (the preview console showed none).";
  };
  const submit = (q: string, base?: Msg[], o?: Parameters<typeof send>[3]) => {
    if (liveRun) { if (q.trim()) toast.info("An answer is still being written. Your text is kept: send it when the answer is done, or use Steer."); return; }
    const go = () => void send(q, base, undefined, o);
    if (mode === "orchestrator") guard(go); else go();
  };
  const scopeId = active?.id ?? activeId ?? draftId;
  const scope = useScope(scopeId);
  const compaction = scope.compactions.at(-1);
  const compactAfter = compaction ? shown.reduce((at, m, i) => (compaction.removed.includes(m.id) ? i : at), -1) : -1;
  /** Ask message `i` again (as `q`) with the files it was sent with. An edit stays open until it really goes out. */
  const resend = (i: number, q: string) => {
    if (!q.trim()) return;
    const m = shown[i]!; const extra = sentFiles.get(m.id); const lost = !extra && stripNote(m.content) !== m.content;
    submit(q, shown.slice(0, i), { extra, onSent: () => { setEditing(null); if (lost) toast.warning("The files attached to this message are not loaded any more, so this answer can't read them. Attach them again to include them."); } });
  };
  /** Carry on a cut-off answer from where it stopped; the rest is joined onto the same message. */
  const continueAnswer = (m: Msg) => { const go = () => void send(CONTINUE_PROMPT, undefined, undefined, { cont: m }); if (mode === "orchestrator") guard(go); else go(); };
  const regenerate = () => { const j = shown.findLastIndex((m) => m.role === "user"); if (j >= 0) resend(j, stripNote(shown[j]!.content)); };
  const pick = (item: SlashItem) => { setText(expandSlash(text, item)); setMenuIdx(0); input.current?.focus(); };
  const savePrompt = () => { const { prompts: ps, name } = addPrompt(text); setPrompts(ps); toast.success(`Saved: type /${name} to use it`); };
  const dropPrompt = (name: string) => { const ps = prompts.filter((p) => p.name !== name); savePrompts(ps); setPrompts(ps); };
  const rename = () => { if (renaming?.title.trim()) save(renaming.id, (c) => ({ ...c, title: renaming.title.trim() })); setRenaming(null); };
  const exportChat = (c: Chat) => download(chatFileName(c.title), chatToMarkdown(c));
  const lastAssistant = shown.at(-1)?.role === "assistant" ? shown.at(-1)!.id : undefined;

  const liveFiles = useMemo(() => (live?.text ? extractFiles(live.text, { partial: true }) : []), [live?.text]);
  const filesByMsg = useMemo(() => new Map(shown.filter((m) => m.role === "assistant").map((m) => [m.id, extractFiles(m.content)] as const).filter(([, f]) => f.length > 0)), [shown]);
  const pvFrom = pvMsg && filesByMsg.has(pvMsg) ? pvMsg : [...filesByMsg.keys()].at(-1);
  const pvFiles = liveFiles.length ? liveFiles : pvFrom ? filesByMsg.get(pvFrom)! : [];
  const pvOpen = pvFiles.length > 0 && !pvHidden;
  const folder = active?.folder;
  useEffect(() => { if (liveFiles.length) setPvHidden(false); }, [liveFiles.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!pvFiles.length) setMobileTab("chat"); }, [pvFiles.length]);
  useEffect(() => { try { localStorage.setItem("omniforge.chat.previewWidth", String(pvWidth)); } catch { /* storage blocked */ } }, [pvWidth]);
  const resizeFrom = (e: React.PointerEvent<HTMLDivElement>) => {
    const startX = e.clientX; const startW = pvWidth; const el = e.currentTarget; el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setPvWidth(Math.max(320, Math.min(window.innerWidth - 480, startW + (startX - ev.clientX))));
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
  };
  const chips = (pvFiles.length > 0 || !!live) && <div className="flex flex-wrap gap-1" role="group" aria-label="Quick steering">{STEER_CHIPS.map((c) => <Button key={c.id} type="button" size="xs" variant="secondary" disabled={!live && !modelId} onClick={() => { const t = chipText(c.id, c.text); if (liveRun) steerRun(liveRun.id, { text: t, items: [] }); else submit(t); }}>{c.text}</Button>)}</div>;

  const noModels = !models.length;
  // on a phone the page grows with the chat: at a fixed height the composer ran past the space kept for the bottom bar, and lay under it
  return (
    <div className={cn("mx-auto flex min-h-full flex-col gap-4 p-4 sm:p-6 lg:h-full", pvOpen ? "max-w-none" : "max-w-6xl")}>
      {dialog}
      <SectionTitle title="AI Chat" sub="Talk to one model, or to an orchestrator that analyses sites, repos and files, hands work to parallel subagents and can rebuild what it finds — with every rebuild approved by you." />
      {noModels ? <Card><EmptyState icon={<Bot className="size-5" />} title="Connect a model to start chatting" body={settings.localOnly ? "Local-only mode is on: start Ollama/LM Studio (desktop app) or switch privacy mode in Settings." : "Add any provider — OpenRouter, Anthropic, OpenAI, Gemini, a local model — in AI Studio."} action={<Button variant="primary" onClick={() => nav("/studio?tab=providers")}>Add a provider</Button>} />{hasHandoff() && <p role="status" className="px-4 pb-4 text-center text-[13px] text-muted">A prompt is waiting for you (from the Frankenstein builder): it appears in the message box as soon as a model is connected.</p>}</Card> : (
        <>
        {pvOpen && <div className="lg:hidden" role="group" aria-label="Chat or preview"><Segmented size="sm" value={mobileTab} onChange={setMobileTab} options={[{ value: "chat", label: "Chat" }, { value: "preview", label: live ? "Preview · building" : "Preview" }]} /></div>}
        <div className={cn("grid min-h-0 flex-1 gap-4", pvOpen ? "lg:grid-cols-[16rem_minmax(0,1fr)_var(--pv-w)]" : "lg:grid-cols-[16rem_1fr]")} style={{ "--pv-w": `${pvWidth}px` } as React.CSSProperties}>
          <Card className="hidden min-h-0 flex-col lg:flex" aria-label="Conversations">
            <div className="space-y-2 border-b border-line p-2"><div className="flex gap-1.5"><Button className="flex-1" size="sm" icon={<MessageSquarePlus className="size-4" />} onClick={newChat}>New chat</Button><label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] text-muted hover:text-fg" title="Import a chat exported as JSON"><Upload className="size-3.5" />Import<input type="file" accept=".json,application/json" aria-label="Import chat" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importChat(f); e.target.value = ""; }} /></label></div>{chats.length > 1 && <Input type="search" aria-label="Search chats" placeholder="Search chats…" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 text-[13px]" />}</div>
            <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5" data-testid="chat-list">
              {listed.map((c) => <li key={c.id} className="group flex items-center gap-0.5" data-testid="chat-item">
                {renaming?.id === c.id
                  ? <Input autoFocus aria-label="Chat name" value={renaming.title} onChange={(e) => setRenaming({ id: c.id, title: e.target.value })} onBlur={rename} onKeyDown={(e) => { if (composing(e)) return; if (e.key === "Enter") { e.preventDefault(); rename(); } else if (e.key === "Escape") setRenaming(null); }} className="h-8 min-w-0 flex-1 text-[13px]" />
                  : <button onClick={() => setActiveId(c.id)} onDoubleClick={() => setRenaming({ id: c.id, title: c.title })} title={c.title} className={cn("min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-[13px]", c.id === active?.id ? "bg-overlay text-fg" : "text-muted hover:text-fg")}>{c.mode === "orchestrator" ? <Network className="mr-1.5 inline size-3.5 align-[-2px]" /> : <Bot className="mr-1.5 inline size-3.5 align-[-2px]" />}{c.title}</button>}
                <Button size="icon-sm" variant="ghost" aria-label={`${c.pinned ? "Unpin" : "Pin"} chat ${c.title}`} aria-pressed={!!c.pinned} title={c.pinned ? "Unpin" : "Pin to top"} className={cn("w-6", c.pinned ? "text-accent" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100")} onClick={() => save(c.id, (x) => ({ ...x, pinned: !x.pinned }))}>{c.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}</Button>
                <span className="flex opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                  <Button size="icon-sm" variant="ghost" className="w-6" aria-label={`Rename chat ${c.title}`} title="Rename" onClick={() => setRenaming({ id: c.id, title: c.title })}><Pencil className="size-3.5" /></Button>
                  <Button size="icon-sm" variant="ghost" className="w-6" aria-label={`Export chat ${c.title}`} title="Export as Markdown" onClick={() => exportChat(c)}><Download className="size-3.5" /></Button>
                  <Button size="icon-sm" variant="ghost" className="w-6" aria-label={`Delete chat ${c.title}`} title="Delete" onClick={() => del(c.id)}><Trash2 className="size-3.5" /></Button>
                </span>
              </li>)}
              {!chats.length && <li className="px-2 py-3 text-xs text-faint">Conversations are saved in this project.</li>}
              {chats.length > 0 && !listed.length && <li className="px-2 py-3 text-xs text-faint">No chats match “{query}”.</li>}
            </ul>
          </Card>
          <Card className={cn("h-[72dvh] min-h-[30rem] flex-col lg:flex lg:h-auto", pvOpen && mobileTab === "preview" ? "hidden" : "flex")} {...(live ? steerAtt.dropProps : att.dropProps)} data-testid="chat-composer">
            <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
              <div role="group" aria-label="Chat mode"><Segmented size="sm" value={mode} onChange={(v) => setMode(v)} options={[{ value: "single", label: "Single model", title: "Plain conversation with one model" }, { value: "orchestrator", label: "Orchestrator", title: "Tools + subagents: analyse, compare, rebuild" }, { value: "quick", label: "Quick", title: "Fast one-shot: no tools, no plan, tight prompt, your fastest model; optional Best of N" }]} /></div>
              <div className="w-full min-w-48 flex-1 sm:w-auto"><Select label="Model" value={modelId} onValueChange={setModelId} options={usable.map((m) => ({ value: modelKey(m), label: m.name ?? m.id, hint: m.local ? "local" : m.provider.replace(/^cli:/, "") }))} placeholder={mode === "orchestrator" ? "No tool-calling model connected" : "No chat model"} /></div>
              <SteeringPanel scopeId={active?.id ?? activeId ?? undefined} />
              {scopeId && <MissionPanel scope={scopeId} models={usable} running={missionRunning} onRun={() => void runMissionAuto()} onStop={stopMission} contextInfo={ctxInfo && selected ? { ...ctxInfo, modelKey: modelKey(selected) } : selected ? { used: 0, budget: 0, window: 0, modelKey: modelKey(selected) } : undefined} />}
              {scopeId && <ReferencesDrawer scope={scopeId} />}
              {mode === "quick" && selected && <Button size="sm" variant={prefs.fast.includes(modelKey(selected)) ? "soft" : "ghost"} icon={<Zap className="size-3.5" />} aria-pressed={prefs.fast.includes(modelKey(selected))} title="Mark this model as fast: Quick mode picks your fastest marked model" onClick={() => { const k = modelKey(selected); setPrefs({ fast: prefs.fast.includes(k) ? prefs.fast.filter((x) => x !== k) : [...prefs.fast, k] }); }}>{prefs.fast.includes(modelKey(selected)) ? "Fast" : "Mark fast"}</Button>}
              {mode === "quick" && <div className="w-36"><Select label="Best of N" value={String(prefs.bestOf)} onValueChange={(v) => setPrefs({ bestOf: Number(v) })} options={[{ value: "1", label: "One answer" }, { value: "3", label: "Best of 3" }, { value: "5", label: "Best of 5" }]} /></div>}
              {active && active.messages.length > 0 && <ExportMenu what="this chat" options={chatExports(active)} />}
              <Button size="sm" variant="ghost" className="lg:hidden" icon={<MessageSquarePlus className="size-4" />} onClick={newChat}>New</Button>
              {pvFiles.length > 0 && pvHidden && <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} onClick={() => setPvHidden(false)}>Show preview</Button>}
            </div>
            {mode === "orchestrator" && !usable.length && <p role="status" className="border-b border-line bg-warn/10 px-3 py-2 text-[13px] text-warn">The orchestrator needs a model that supports tool calling (most current Anthropic, OpenAI, Gemini, OpenRouter and many local models). Use Single model, or connect one in AI Studio.</p>}
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite" onScroll={onLogScroll} data-testid="chat-log">
              {!shown.length && !live && <div className="grid h-full place-items-center text-center"><div className="max-w-xl space-y-3">{mode === "orchestrator" ? <Network className="mx-auto size-6 text-accent" /> : mode === "quick" ? <Gauge className="mx-auto size-6 text-accent" /> : <Bot className="mx-auto size-6 text-accent" />}<p className="text-sm text-muted">{mode === "quick" ? "Quick answers: one tight request to the fastest model you marked, without tools or a plan. Pick Best of 3 or 5 when one excellent answer matters — a judge picks the best draft and says why." : mode === "orchestrator" ? "Paste a website or GitHub link, or attach files — the orchestrator analyses them, delegates to subagents and answers from the evidence." : "Chat with any connected model. Attached text files are included as context; screenshots and images go to vision-capable models."}</p><div className="grid gap-2 sm:grid-cols-2" data-testid="chat-starters">{SUGGEST[mode].map((s, i) => <button key={s.text} onClick={() => { setText(s.text); input.current?.focus(); }} style={{ animationDelay: `${i * 70}ms` }} className="starter-card group flex items-start gap-2.5 rounded-xl border border-line bg-bg px-3 py-2.5 text-left transition hover:-translate-y-0.5 hover:border-accent/50 hover:shadow-md focus-visible:-translate-y-0.5"><span aria-hidden="true" className="starter-emoji text-xl leading-none">{s.emoji}</span><span className="min-w-0"><span className="block text-[13px] font-medium text-fg">{s.text}</span><span className="block text-xs text-faint">{s.desc}</span></span></button>)}</div><p className="text-xs text-faint">Tip: type <kbd className="rounded border border-line px-1 font-mono">/</kbd> for commands and saved prompts.</p></div></div>}
              {shown.map((m, i) => <div key={m.id} className={cn("group flex gap-3", m.role === "user" && "flex-row-reverse")} data-testid="chat-message" data-role={m.role}>
                <div className={cn("grid size-7 shrink-0 place-items-center rounded-full", m.role === "user" ? "bg-overlay" : "bg-accent-soft text-accent")}>{m.role === "user" ? <User className="size-4" /> : m.mode === "orchestrator" ? <Network className="size-4" /> : <Bot className="size-4" />}</div>
                {editing?.id === m.id ? <div className="min-w-0 flex-1 space-y-2">
                  <Textarea autoFocus aria-label="Edited prompt" value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} onKeyDown={(e) => { if (composing(e)) return; if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); resend(i, editing.text); } else if (e.key === "Escape") setEditing(null); }} className="min-h-20 text-base sm:text-sm" />
                  <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button><Button size="sm" variant="primary" icon={<Send className="size-3.5" />} disabled={!editing.text.trim() || !!live} onClick={() => resend(i, editing.text)}>Save & resend</Button></div>
                </div> : <>
                <div className={cn("min-w-0 max-w-[85%] space-y-2 rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed", m.role === "user" ? "bg-accent text-accent-fg" : "border border-line bg-bg")}>
                  {m.trace && <Trace steps={m.trace} />}
                  <div><Markdown text={m.content} /></div>
                  {filesByMsg.has(m.id) && (() => { const fs = filesByMsg.get(m.id)!; const dir = folder ?? `chat/${slugify(active?.title ?? "chat")}`; const web = detectPreview(fs) === "html"; return <div className="flex flex-wrap items-center gap-1 border-t border-line pt-1.5 text-xs" data-testid="chat-files">
                    <span className="mr-1 text-muted">{fs.length} file{fs.length > 1 ? "s" : ""} saved to <code className="font-mono text-fg">{dir}/</code></span>
                    <Button size="xs" variant="ghost" icon={<Eye className="size-3.5" />} onClick={() => { setPvMsg(m.id); setPvHidden(false); setMobileTab("preview"); }}>Preview</Button>
                    <Button size="xs" variant="ghost" icon={<FolderOpen className="size-3.5" />} onClick={() => openInWorkspace(dir, fs)}>Open in Workspace</Button>
                    <Button size="xs" variant="ghost" icon={<Download className="size-3.5" />} onClick={() => zipFiles(fs, dir.split("/").pop())}>Download</Button>
                    {web && <Button size="xs" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => { if (!openInNewTab(buildHtmlDocument(fs))) toast.error("The browser blocked the new tab"); }}>Open in new tab</Button>}
                  </div>; })()}
                  {m.bestOf && <BestOfView info={m.bestOf} />}
                  {m.checks?.citations && <CitationReportView report={m.checks.citations} cited={m.checks.cited ?? []} />}
                  {m.checks?.verify && <VerifyReportView report={m.checks.verify} />}
                  {m.role === "assistant" && m.id === lastAssistant && !live && (m.interrupted || STATUS_NOTE.test(m.content)) && <div className="flex flex-wrap items-center gap-2 border-t border-line pt-1.5 text-xs" data-testid="chat-continue">
                    <span className="text-muted">{m.interrupted ? "This answer was cut off before it finished." : "This answer stopped early."}</span>
                    <Button size="xs" variant="soft" icon={<Play className="size-3.5" />} disabled={!modelId} onClick={() => continueAnswer(m)}>Continue</Button>
                  </div>}
                  {m.model && <div className="border-t border-line pt-1 text-[11px] text-faint">AI-generated · {m.model}{m.runId && <> · <button type="button" className="underline decoration-dotted underline-offset-2 hover:text-fg" onClick={() => nav(`/history?run=${encodeURIComponent(m.runId!)}`)}>trace</button></>}</div>}
                </div>
                <div role="toolbar" aria-label="Actions" className="flex shrink-0 flex-col gap-0.5 self-end opacity-0 transition group-hover:opacity-100 focus-within:opacity-100 sm:flex-row">
                  <CopyMsg text={m.role === "user" ? stripNote(m.content) : m.content} />
                  {m.role === "user" && <Button size="icon-sm" variant="ghost" aria-label="Edit and resend" title="Edit & resend" disabled={!!live} onClick={() => setEditing({ id: m.id, text: stripNote(m.content) })}><Pencil className="size-3.5" /></Button>}
                  {m.id === lastAssistant && <Button size="icon-sm" variant="ghost" aria-label="Regenerate answer" title="Regenerate" disabled={!!live || !modelId} onClick={regenerate}><RefreshCw className="size-3.5" /></Button>}
                </div></>}
              </div>).flatMap((el, i) => (i === compactAfter && compaction && scopeId ? [el, <CompactionNotice key={`cmp-${compaction.id}`} c={compaction} count={compaction.removed.length} onUndo={() => patchScope(scopeId, (x) => ({ ...x, compactions: revertCompaction(x.compactions, compaction.id) }))} />] : [el]))}
              {missionRunning && <p role="status" className="text-xs text-muted" data-testid="mission-running"><Loader2 className="mr-1 inline size-3.5 animate-spin" />Mission running — turn {(scope.mission?.usage.turns ?? 0) + 1} of up to {scope.mission?.budget.maxTurns}. Open Mission to watch or edit the plan, or Stop.</p>}
              {live && <div className="flex gap-3" aria-live="off" data-testid="chat-live"><div className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">{liveMode === "orchestrator" ? <Network className="size-4" /> : <Bot className="size-4" />}</div><div className="min-w-0 max-w-[85%] space-y-2 rounded-2xl border border-line bg-bg px-3.5 py-2.5 text-sm leading-relaxed"><Trace steps={live.steps} open />{live.text ? <Markdown text={live.text} /> : <span className="text-faint">{live.steps.length ? "Working…" : "Thinking…"}</span>}<p className="border-t border-line pt-1 text-[11px] text-faint">Keeps going if you switch sections; every step is saved to History.</p></div></div>}
              <div ref={end} />
            </div>
            {away && <div className="relative"><Button type="button" size="sm" variant="secondary" icon={<ArrowDown className="size-3.5" />} className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 shadow-lg" onClick={() => { toLatest(); focusBox(); }}>Jump to latest</Button></div>}
            <AttachmentTray att={att} model={selected} switchTo={visionAlt && visionAlt !== selected ? visionAlt : undefined} onSwitch={(m) => setModelId(modelKey(m))} prefix="chat" className="border-t border-line px-3 pt-2" />
            {live && <form className="space-y-1.5 border-t border-line bg-elevated px-3 py-2" aria-label="Steer the answer" data-testid="chat-steer" onSubmit={(e) => { e.preventDefault(); steerNow(steer); }}>
              <div className="flex items-center gap-2"><Navigation className="size-4 shrink-0 text-accent" aria-hidden="true" /><Input aria-label="Steer" placeholder="Steer while it writes, e.g. use a blue theme (paste screenshots too)" value={steer} onChange={(e) => setSteer(e.target.value)} onPaste={steerAtt.onPaste} className="h-8 flex-1 text-[13px]" /><Button type="submit" size="sm" variant="primary" disabled={!steer.trim() || steerAtt.busy}>Steer</Button></div>
              <AttachmentTray att={steerAtt} model={selected} prefix="steer" />
              {chips}
            </form>}
            {!live && pvFiles.length > 0 && <div className="border-t border-line px-3 pt-2">{chips}</div>}
            <form className="relative flex items-end gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
              <input ref={fileRef} type="file" multiple hidden aria-label="Attach files" onChange={async (e) => { if (e.target.files) await att.pick(e.target.files); e.target.value = ""; }} />
              <Button type="button" size="icon" variant="ghost" aria-label="Attach files" title="Attach files (or drop them here)" onClick={() => fileRef.current?.click()}><Paperclip className="size-4" /></Button>
              {menuOpen && <ul id="chat-slash-menu" role="listbox" aria-label="Commands and saved prompts" className="absolute inset-x-3 bottom-full z-20 mb-1 max-h-64 overflow-y-auto rounded-xl border border-line bg-bg p-1 shadow-lg">
                {items.map((it, i) => <li key={`${it.kind}:${it.name}`} id={`chat-slash-${i}`} role="option" aria-selected={i === idx} onMouseDown={(e) => { e.preventDefault(); pick(it); }} onMouseEnter={() => setMenuIdx(i)} className={cn("flex cursor-pointer items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-[13px]", i === idx ? "bg-overlay text-fg" : "text-muted")}>
                  <span className="shrink-0 font-mono font-medium text-fg">/{it.name}</span>{it.kind === "command" && it.args && <span className="shrink-0 font-mono text-xs text-faint">{it.args}</span>}<span className="min-w-0 flex-1 truncate">{it.description}</span>
                  {it.kind === "prompt" && <><Badge>saved</Badge><button type="button" tabIndex={-1} aria-label={`Delete saved prompt ${it.name}`} className="self-center text-faint hover:text-danger" onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); dropPrompt(it.name); }}><X className="size-3.5" /></button></>}
                </li>)}
              </ul>}
              <Textarea ref={input} value={text} onChange={(e) => { setText(e.target.value); setMenuIdx(0); }} onPaste={att.onPaste} rows={1} className="min-h-11 flex-1 resize-none text-base sm:text-sm" placeholder={mode === "orchestrator" ? "Ask, paste a URL / GitHub repo, or type / for commands…" : mode === "quick" ? "Quick question…" : "Message, or type / for commands…"} aria-label="Message" aria-controls={menuOpen ? "chat-slash-menu" : undefined} aria-activedescendant={menuOpen ? `chat-slash-${idx}` : undefined} aria-autocomplete="list" onKeyDown={(e) => {
                if (composing(e)) return;
                if (menuOpen) {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMenuIdx((idx + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length); return; }
                  if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") { e.preventDefault(); pick(items[idx]!); return; }
                  if (e.key === "Escape") { e.preventDefault(); setDismissed(text); return; }
                }
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(text); }
              }} />
              {text.trim() && !text.startsWith("/") && <Button type="button" size="icon" variant="ghost" aria-label="Save as prompt" title="Save as prompt (reuse it with /name)" onClick={savePrompt}><BookmarkPlus className="size-4" /></Button>}
              {live ? <Button ref={sendBtn} type="button" variant="danger" size="icon" aria-label="Stop" onClick={(e) => { if (liveRun && e.detail < 2) stopRun(liveRun.id); /* the 2nd click of a double-click on Send lands here */ }}><StopCircle className="size-4" /></Button> : <Button ref={sendBtn} type="submit" variant="primary" size="icon" aria-label="Send" disabled={!text.trim() || !modelId || blockedImages || att.busy} title={blockedImages ? "The selected model can't read images" : att.busy ? "Preparing attachments…" : undefined}><Send className="size-4" /></Button>}
            </form>
          </Card>
          {pvOpen && <Card className={cn("relative min-h-0 flex-col overflow-hidden lg:flex lg:h-auto", mobileTab === "preview" ? "flex h-[72dvh]" : "hidden")} data-testid="chat-preview">
            <div role="separator" aria-orientation="vertical" aria-label="Resize preview" aria-valuenow={pvWidth} aria-valuemin={320} aria-valuemax={1600} tabIndex={0} onPointerDown={resizeFrom} onKeyDown={(e) => { if (e.key === "ArrowLeft") setPvWidth((w) => Math.min(1600, w + 40)); else if (e.key === "ArrowRight") setPvWidth((w) => Math.max(320, w - 40)); }} className="absolute inset-y-0 left-0 z-20 hidden w-1.5 cursor-col-resize hover:bg-accent/40 focus-visible:bg-accent/60 lg:block" />
            <LivePreview files={pvFiles} streaming={!!live && liveFiles.length > 0} name={(folder ?? "chat").split("/").pop()} onConsoleChange={(l) => { consoleLog.current = l; }} onOpenWorkspace={folder ? () => openInWorkspace(folder, pvFiles) : undefined} actions={<Button size="icon-sm" variant="ghost" aria-label="Hide preview" title="Hide preview" onClick={() => { setPvHidden(true); setMobileTab("chat"); }}><PanelRightClose className="size-3.5" /></Button>} />
          </Card>}
        </div>
        </>
      )}
    </div>
  );
}

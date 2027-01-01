/**
 * Keeping an answer going when a model fails. `resilient()` wraps a provider so that every caller (chat, orchestrator, build
 * agents, teams, one-shot prompts) gets the same recovery:
 *  - a busy server or a dropped connection is tried again after a short pause;
 *  - an answer cut off half way is continued from where it stopped, not restarted;
 *  - a prompt that is too long for the model is shortened (old tool output first) and sent again;
 *  - a model that keeps failing, went missing, or whose account is out of quota is replaced by the best backup that can do the
 *    same job (tools, pictures), and is left alone for a while so the next request does not fail on it again;
 *  - a stream that goes silent is given up on instead of hanging for ever.
 * What it never does: bring in a model that costs money (or whose price is not known) unless the user turned paid backups on or
 * named that fallback themselves; move a request from a local model to a cloud one, or from a free model to a paid one; get round a
 * cost limit; or hide the switch (a `switched` event says who answered and why). When only a paid model could help, the error
 * carries it as `offer`, so the app can ask.
 */
import { CONTINUE_PROMPT, continuationTail } from "./continuation.js";
import { contextWindowOf } from "./models.js";
import { chooseModel, modelKey, type RoutingPrefs } from "./router.js";
import { ProviderError, type ChatEvent, type ChatRequest, type Message, type ModelInfo, type Provider } from "./types.js";

export type FailureKind = "stopped" | "limit" | "account" | "quota" | "missing" | "context" | "busy" | "offline" | "cut" | "silent" | "request";

/** What went wrong, from the error a provider adapter throws. */
export function failureKind(e: unknown): FailureKind {
  const err = e as Partial<ProviderError> & { name?: string; message?: string };
  const m = String(err?.message ?? e);
  if (err?.name === "AbortError") return "stopped";
  if (/^Cost limit of /.test(m)) return "limit";
  if (/went silent for/.test(m)) return "silent";
  if (/before the answer was finished/.test(m)) return "cut";
  if (/^Cannot reach /.test(m)) return "offline";
  const s = err?.status;
  if (/context[ _-]?(?:length|window|size)|maximum context|prompt is too long|too many (?:input )?tokens|input (?:is )?too long|exceeds? the (?:model'?s? )?(?:maximum|available) (?:context|number of tokens)|reduce the length/i.test(m) && s !== 401 && s !== 429) return "context";
  if (s === 402 || /insufficient[ _](?:quota|credits?|balance|funds)|exceeded your current quota|credit balance is too low|out of credits|billing/i.test(m)) return "quota";
  if (s === 401 || s === 403) return "account";
  if (s === 404 || s === 410 || (s === 400 && /model/i.test(m) && /not (?:found|exist|support|available|a valid)|does not|unsupported|invalid model|decommission|deprecat|no endpoints/i.test(m))) return "missing";
  if (s === 413) return "context";
  if (s === 408 || s === 425 || s === 429 || (s !== undefined && s >= 500) || /overloaded|rate[ -]?limit|temporarily unavailable|capacity/i.test(m)) return "busy";
  if (/network|fetch failed|Failed to fetch|ECONN|ETIMEDOUT|socket|Load failed/i.test(m)) return "offline";
  return "request";
}

/** The reason in a few plain words, for the line that says a backup answered. */
export const FAILURE_WORDS: Record<FailureKind, string> = {
  stopped: "stopped", limit: "its cost limit is reached", account: "its key was refused", quota: "its account has no quota left", missing: "the model is not available",
  context: "the conversation is too long for it", busy: "it is overloaded", offline: "it can't be reached", cut: "the connection kept dropping", silent: "it stopped answering", request: "it refused the request",
};

/** Models and providers that just failed, so the next request starts with one that works. Kept in memory only. */
export class ModelHealth {
  private until = new Map<string, { at: number; why: FailureKind }>();
  constructor(private clock: () => number = Date.now) {}
  note(m: Pick<ModelInfo, "provider" | "id">, why: FailureKind) {
    const mins = why === "account" || why === "quota" || why === "missing" ? 10 : why === "offline" ? 1 : why === "busy" || why === "cut" || why === "silent" ? 2 : 0;
    if (!mins) return;
    // a refused key, an empty account and a server that is down concern every model of that provider
    const key = why === "account" || why === "quota" || why === "offline" ? `${m.provider}::*` : modelKey(m);
    this.until.set(key, { at: this.clock() + mins * 60_000, why });
  }
  ok(m: Pick<ModelInfo, "provider" | "id">) { this.until.delete(modelKey(m)); this.until.delete(`${m.provider}::*`); }
  resting(m: Pick<ModelInfo, "provider" | "id">): FailureKind | undefined {
    for (const k of [modelKey(m), `${m.provider}::*`]) { const u = this.until.get(k); if (!u) continue; if (u.at > this.clock()) return u.why; this.until.delete(k); }
    return undefined;
  }
  clear() { this.until.clear(); }
}

export type BackupScope = "off" | "provider" | "any";

export interface ResilienceOptions {
  /** Every model that is connected now. */
  models: () => ModelInfo[];
  /** The raw provider of a model (not one that is itself wrapped by `resilient`). */
  providerFor: (m: ModelInfo) => Provider | undefined;
  prefs: () => RoutingPrefs;
  /** off: never switch · provider: only to models of the same provider · any: to any connected model. Default "any". */
  backups?: () => BackupScope;
  /** Whether a model that costs money, or whose price is not known, may step in by itself. Default: no. */
  paid?: () => boolean;
  /** A provider the user chose as the fallback of this one: it is tried first, and the local/free rules do not hold it back. */
  fallbackProviderId?: string;
  health?: ModelHealth;
  /** Extra tries on the same model after a busy or dropped answer (default 2). */
  retries?: number;
  /** Silence after which a stream is given up, in ms: before the first event, and between events. 0 turns it off. */
  silence?: { first: number; next: number };
  /** Test seam. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(t); reject(new DOMException("Aborted", "AbortError")); };
  const t = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
});

const hasImages = (ms: Message[]) => ms.some((m) => typeof m.content !== "string" && m.content.some((p) => p.type === "image"));
const priced = (m?: ModelInfo) => (m?.pricePerMTok ? m.pricePerMTok.input + m.pricePerMTok.output : undefined);

/** The models that may stand in for `from` on this request, best first. */
export function backupModels(from: ModelInfo | undefined, req: Pick<ChatRequest, "messages" | "tools">, providerId: string, o: ResilienceOptions): ModelInfo[] {
  const scope = o.backups?.() ?? "any";
  if (scope === "off" && !o.fallbackProviderId) return [];
  const prefs = o.prefs();
  const local = from?.local ?? false; const cost = priced(from);
  const fits = (m: ModelInfo, named: boolean) => {
    if (from && modelKey(m) === modelKey(from)) return false;
    if (prefs.privacy === "local-only" && !m.local) return false;
    if (!m.capabilities.includes("chat") || (req.tools?.length && !m.capabilities.includes("tools")) || (hasImages(req.messages) && !m.capabilities.includes("vision"))) return false;
    if (o.health?.resting(m)) return false;
    if (named) return true;
    if (!m.local && priced(m) !== 0 && !o.paid?.()) return false; // spending is the user's decision
    if (local && !m.local) return false; // what runs on this device stays on it
    if (cost === 0 && !m.local && priced(m) !== 0) return false; // free stays free
    return true;
  };
  const rank = (pool: ModelInfo[]) => {
    const out: ModelInfo[] = []; let rest = pool;
    while (rest.length && out.length < 3) { const c = chooseModel(req.tools?.length ? "code" : "research", rest, { ...prefs, assignments: {}, avoid: [] }); if (!c) break; out.push(c.model); rest = rest.filter((m) => m !== c.model); }
    return out;
  };
  const all = o.models().filter((m) => m.provider === providerId || o.providerFor(m));
  const named = o.fallbackProviderId ? all.filter((m) => m.provider === o.fallbackProviderId && fits(m, true)) : [];
  const same = scope === "off" ? [] : all.filter((m) => m.provider === providerId && m.provider !== o.fallbackProviderId && fits(m, false));
  const other = scope === "any" ? all.filter((m) => m.provider !== providerId && m.provider !== o.fallbackProviderId && fits(m, false)) : [];
  // the same model under another provider is the closest stand-in
  const twin = from ? [...named, ...other].filter((m) => m.id.split("/").pop() === from.id.split("/").pop()) : [];
  const seen = new Set<ModelInfo>();
  return [...twin.filter((m) => named.includes(m)), ...rank(named), ...twin, ...rank(same), ...rank(other)].filter((m) => !seen.has(m) && !!seen.add(m)).slice(0, 5);
}

/* ---------------- a prompt that fits ---------------- */

const size = (m: Message) => (typeof m.content === "string" ? m.content.length : m.content.reduce((a, p) => a + (p.type === "text" ? p.text.length : 4_000), 0)) + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0);
const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, Math.ceil(max * 0.7))}\n… [${(s.length - max).toLocaleString("en")} characters left out to save space; call the tool again if you need them]\n${s.slice(-Math.floor(max * 0.3))}`);

/**
 * The same conversation in at most about `maxChars` characters. Old tool output is shortened first (it can be fetched again), then the
 * long arguments of tool calls that already ran, then old long messages. The first message, the last four and every tool call id
 * stay, so the conversation keeps its shape. Returns the input itself when it already fits.
 */
export function shortenMessages(messages: Message[], maxChars: number): Message[] {
  let total = messages.reduce((a, m) => a + size(m), 0);
  if (total <= maxChars) return messages;
  const out = [...messages]; const last = messages.length - 4;
  const set = (i: number, m: Message) => { total += size(m) - size(out[i]!); out[i] = m; };
  for (const keep of [1_600, 400]) {
    for (let i = 0; i < last && total > maxChars; i++) { const m = out[i]!; if (m.role === "tool" && typeof m.content === "string" && m.content.length > keep * 1.3) set(i, { ...m, content: cut(m.content, keep) }); }
    for (let i = 0; i < last && total > maxChars; i++) {
      const m = out[i]!; if (!m.toolCalls) continue;
      const calls = m.toolCalls.map((c) => ({ ...c, args: Object.fromEntries(Object.entries(c.args).map(([k, v]) => [k, typeof v === "string" && v.length > keep * 1.3 ? cut(v, keep) : v])) }));
      if (calls.some((c, k) => JSON.stringify(c.args) !== JSON.stringify(m.toolCalls![k]!.args))) set(i, { ...m, toolCalls: calls });
    }
  }
  for (let i = 1; i < last && total > maxChars; i++) { const m = out[i]!; if (m.role !== "tool" && typeof m.content === "string" && m.content.length > 1_200) set(i, { ...m, content: cut(m.content, 900) }); }
  // still too long: what is left is the newest output and the first message
  for (let i = Math.max(0, last); i < out.length && total > maxChars; i++) { const m = out[i]!; if (m.role === "tool" && typeof m.content === "string") set(i, { ...m, content: cut(m.content, Math.max(2_000, Math.floor(maxChars / 6))) }); }
  return total < messages.reduce((a, m) => a + size(m), 0) ? out : messages;
}

/** Characters a model's prompt may take: its window, minus the answer and the fixed parts, at a careful 3.2 characters per token. */
export function promptChars(model: Pick<ModelInfo, "id" | "contextWindow" | "local">, fixedChars: number, maxTokens = 8_192): number {
  const window = contextWindowOf(model);
  return Math.max(6_000, Math.floor((window - Math.min(maxTokens, window / 3)) * 3.2) - fixedChars);
}

/* ---------------- the wrapper ---------------- */

/** One provider call that gives up when the stream goes silent. */
async function* watched(p: Provider, req: ChatRequest, silence: { first: number; next: number }): AsyncGenerator<ChatEvent> {
  if (!silence.first && !silence.next) { yield* p.chat(req); return; }
  const ctrl = new AbortController(); const stop = () => ctrl.abort();
  if (req.signal?.aborted) stop(); else req.signal?.addEventListener("abort", stop, { once: true });
  const it = p.chat({ ...req, signal: ctrl.signal })[Symbol.asyncIterator](); let first = true; let over = false;
  try {
    for (;;) {
      const ms = first ? silence.first : silence.next; let t: ReturnType<typeof setTimeout> | undefined;
      const step = it.next(); step.catch(() => {}); // it may still reject after we stopped waiting
      const r = ms ? await Promise.race([step, new Promise<never>((_, no) => { t = setTimeout(() => no(new ProviderError(`${p.label} went silent for ${Math.round(ms / 1000)} seconds`, undefined, p.id, true)), ms); })]).finally(() => clearTimeout(t)) : await step;
      if (r.done) { over = true; return; }
      first = false; yield r.value;
    }
  } catch (e) {
    if (req.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    throw e;
  } finally { req.signal?.removeEventListener("abort", stop); if (!over) { ctrl.abort(); void Promise.resolve(it.return?.(undefined)).catch(() => {}); } } // an engine on this device would take a late stop for the next answer
}

export function resilient(primary: Provider, o: ResilienceOptions): Provider {
  const health = o.health; const wait = o.wait ?? pause; const retries = o.retries ?? 2;
  return {
    id: primary.id, kind: primary.kind, label: primary.label, local: primary.local,
    listModels: (s) => primary.listModels(s), health: (s) => primary.health(s), embed: primary.embed?.bind(primary),
    async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
      const from = o.models().find((m) => m.provider === primary.id && m.id === req.model);
      const self = from ?? ({ id: req.model, provider: primary.id, local: primary.local, capabilities: [], capabilitySource: "heuristic" } as ModelInfo);
      const resting = health?.resting(self);
      let queue: { model: ModelInfo; provider: Provider }[] | undefined; // asked for only when something fails
      const backups = () => (queue ??= backupModels(from ?? self, req, primary.id, o).flatMap((model) => { const provider = model.provider === primary.id ? primary : o.providerFor(model); return provider ? [{ model, provider }] : []; }));
      let now: { model: ModelInfo; provider: Provider } = { model: self, provider: primary };
      let why: FailureKind | undefined; let firstError: unknown;
      const announce = function* (): Generator<ChatEvent> { yield { type: "switched", from: self.name ?? self.id, model: now.model.id, provider: now.provider.id, label: now.model.name ?? now.model.id, reason: FAILURE_WORDS[why!] }; };
      // a model that failed a moment ago is skipped while it rests, when something else can do the job
      if (resting && backups().length) { now = backups().shift()!; why = resting; yield* announce(); }
      let text = ""; let acted = false; let tries = 0; let resumed = 0; let messages = req.messages; let squeezed = false;
      for (;;) {
        const r: ChatRequest = { ...req, model: now.model.id, ...(req.maxTokens && now.model !== self && now.model.maxOutput ? { maxTokens: Math.min(req.maxTokens, now.model.maxOutput) } : {}), messages: text ? [...messages, { role: "assistant", content: text }, { role: "user", content: CONTINUE_PROMPT }] : messages };
        // the start of a continuation is held back until it is long enough to tell whether it repeats what is already there
        let head = ""; let joined = !text; const before = text; let grew = false; let held: ChatEvent | undefined;
        const join = (): ChatEvent | undefined => { joined = true; const add = continuationTail(before, head); text += add; return add ? { type: "text", text: add } : undefined; };
        try {
          const s = o.silence ?? (now.model.local ? { first: 900_000, next: 300_000 } : { first: 300_000, next: 120_000 });
          for await (const e of watched(now.provider, r, s)) {
            if (e.type === "text") {
              grew = true;
              if (joined) { text += e.text; yield e; continue; }
              head += e.text; if (head.length < 600) continue;
              const j = join(); if (j) yield j;
            } else if (e.type === "done") held = e;
            else { if (e.type === "tool_call") acted = true; yield e; }
          }
          if (!joined && head) { const j = join(); if (j) yield j; }
          health?.ok(now.model);
          yield held ?? { type: "done", finish: "stop" };
          return;
        } catch (e) {
          const kind = failureKind(e); firstError ??= e;
          if (!joined && head) { const j = join(); if (j) yield j; } // keep what arrived
          if (kind === "stopped" || kind === "limit" || acted || req.signal?.aborted) throw e; // a tool call already went out: repeating the turn could run it twice
          if (kind === "context" && !squeezed) {
            const total = messages.reduce((a, m) => a + size(m), 0);
            const shorter = shortenMessages(messages, Math.min(promptChars(now.model, (req.system ?? "").length + JSON.stringify(req.tools ?? []).length, req.maxTokens), Math.floor(total * 0.6)));
            squeezed = true; if (shorter !== messages) { messages = shorter; continue; }
          }
          const again = kind === "busy" || kind === "cut" || (kind === "offline" && !now.model.local);
          if (grew && kind === "cut" && resumed++ < 6) tries = 0; // it was making progress, so it may drop a few more times
          if (again && tries < retries && !(kind === "busy" && (e as ProviderError).message.includes("try again in"))) { await wait(700 * 3 ** tries + Math.floor(Math.random() * 300), req.signal); tries++; continue; }
          health?.note(now.model, kind);
          const next = kind === "request" ? undefined : backups().shift();
          if (!next) {
            const err = now.model === self ? e : firstError;
            if (kind !== "request" && !o.paid?.() && (o.backups?.() ?? "any") !== "off" && err instanceof ProviderError) err.offer = backupModels(from ?? self, req, primary.id, { ...o, fallbackProviderId: undefined, paid: () => true })[0];
            throw err;
          }
          now = next; why = kind; tries = 0; squeezed = false; yield* announce();
        }
      }
    },
  };
}

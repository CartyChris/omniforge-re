/**
 * Test driver for the sandboxed preview runner, so a QA agent can exercise a generated app for real.
 *
 * The runner (/preview-frame.html) stays an opaque-origin sandbox without allow-same-origin: the app never touches the
 * page's DOM directly. Instead TEST_DRIVER is injected into the rendered document (next to CONSOLE_BRIDGE) and answers
 * requests its PARENT posts:
 *
 *   parent → frame  { type: "omniforge-test", id, op, selector?, text?, attr?, timeoutMs?, enter? }
 *   frame → parent  { source: "omniforge-preview", type: "test-result", id, ok, result?, error? }
 *   frame → parent  { source: "omniforge-preview", type: "driver-ready", title }   (once, when the document has loaded)
 *
 * ops: "ping", "query" (text + attributes of matching elements), "click", "type", "wait" (selector and/or text),
 * "console" (errors and warnings captured since load). Selectors are CSS, or `text=Label` for the first visible
 * element whose text is Label (buttons and links first). No screenshots: everything is read from the DOM.
 */

export type DriverOp = "ping" | "query" | "click" | "type" | "wait" | "console";
export interface DriverRequest { type: "omniforge-test"; id: string; op: DriverOp; selector?: string; text?: string; attr?: string; timeoutMs?: number; enter?: boolean }
export interface DriverResponse { source: "omniforge-preview"; type: "test-result"; id: string; ok: boolean; result?: unknown; error?: string }
export interface QueryItem { tag: string; text: string; visible: boolean; attrs: Record<string, string> }
export interface QueryResult { count: number; items: QueryItem[] }
export interface ConsoleResult { errors: string[]; warnings: string[]; logs: number }

export const DRIVER_OPS: DriverOp[] = ["ping", "query", "click", "type", "wait", "console"];

/** The in-page half. Plain ES5 so it runs in whatever the generated page is. */
export const TEST_DRIVER = `<script>(function(){var P=window.parent;if(!P||P===window||window.__omniforgeDriver)return;window.__omniforgeDriver=1;
var errs=[],warns=[],logs=0;function s(v){try{if(v instanceof Error)return v.stack||String(v);if(typeof v==="object")return JSON.stringify(v).slice(0,500);return String(v)}catch(e){return String(v)}}
["error","warn","log","info"].forEach(function(l){var o=console[l];console[l]=function(){var t=[].slice.call(arguments).map(s).join(" ").slice(0,1000);if(l==="error")errs.push(t);else if(l==="warn")warns.push(t);else logs++;return o&&o.apply(console,arguments)}});
window.addEventListener("error",function(e){errs.push(String(e.message||"Error")+(e.lineno?" (line "+e.lineno+")":""))});
window.addEventListener("unhandledrejection",function(e){errs.push("Unhandled rejection: "+s(e.reason))});
function post(m){m.source="omniforge-preview";try{P.postMessage(m,"*")}catch(e){}}
function vis(el){if(!el||!el.getClientRects)return false;var st=getComputedStyle(el);return el.getClientRects().length>0&&st.visibility!=="hidden"&&st.display!=="none"}
function txt(el){return String(el.innerText!==undefined&&el.innerText!==null?el.innerText:el.textContent||"").replace(/\\s+/g," ").trim()}
function find(sel){if(!sel)throw new Error("selector is required");if(sel.indexOf("text=")===0){var want=sel.slice(5).trim().toLowerCase();var all=[].slice.call(document.querySelectorAll("button,a,[role=button],input[type=submit],input[type=button],label,summary,h1,h2,h3,h4,li,td,th,p,span,div"));var exact=all.filter(function(e){return vis(e)&&(txt(e).toLowerCase()===want||String(e.value||"").toLowerCase()===want)});if(exact.length)return exact;return all.filter(function(e){return vis(e)&&txt(e).toLowerCase().indexOf(want)>=0}).slice(-1)}
return [].slice.call(document.querySelectorAll(sel))}
var KEEP=["id","class","name","type","href","src","value","placeholder","role","disabled","checked","aria-label","aria-pressed","aria-expanded","aria-checked","data-testid","title","alt"];
function item(el,attr){var a={};if(attr){var v=attr==="value"?el.value:el.getAttribute(attr);if(v!==null&&v!==undefined)a[attr]=String(v)}else{KEEP.forEach(function(k){var v=k==="value"&&"value" in el?el.value:k==="checked"&&"checked" in el?(el.checked?"true":null):el.getAttribute(k);if(v!==null&&v!==undefined&&v!=="")a[k]=String(v).slice(0,200)})}return{tag:el.tagName.toLowerCase(),text:txt(el).slice(0,300),visible:vis(el),attrs:a}}
function one(sel){var l=find(sel);if(!l.length)throw new Error("No element matches "+sel);return l[0]}
function setVal(el,v){var proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:el.tagName==="SELECT"?HTMLSelectElement.prototype:HTMLInputElement.prototype;var d=Object.getOwnPropertyDescriptor(proto,"value");if(d&&d.set)d.set.call(el,v);else el.value=v}
function key(el,k){["keydown","keypress","keyup"].forEach(function(t){el.dispatchEvent(new KeyboardEvent(t,{key:k,code:k,bubbles:true,cancelable:true}))})}
var ops={
ping:function(){return{title:document.title,url:String(location.href).slice(0,40)}},
query:function(m){var l=find(m.selector);return{count:l.length,items:l.slice(0,20).map(function(e){return item(e,m.attr)})}},
click:function(m){var el=one(m.selector);if(!vis(el))throw new Error(m.selector+" is not visible");if(el.disabled)throw new Error(m.selector+" is disabled");el.scrollIntoView&&el.scrollIntoView({block:"center"});["pointerdown","mousedown","pointerup","mouseup"].forEach(function(t){el.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,view:window}))});el.click();return{clicked:item(el)}},
type:function(m){var el=one(m.selector);if(el.disabled||el.readOnly)throw new Error(m.selector+" is not editable");el.focus();if(el.isContentEditable){el.textContent=m.text||""}else{setVal(el,m.text||"")}el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));if(m.enter){key(el,"Enter");if(el.form&&el.form.requestSubmit){try{el.form.requestSubmit()}catch(e){}}}return{typed:item(el,"value")}},
console:function(){return{errors:errs.slice(-50),warnings:warns.slice(-50),logs:logs}}
};
function wait(m,done){var t0=Date.now(),lim=Math.min(Math.max(Number(m.timeoutMs)||3000,50),15000);(function tick(){var okSel=true,okTxt=true;try{if(m.selector)okSel=find(m.selector).some(vis);if(m.text)okTxt=txt(document.body).toLowerCase().indexOf(String(m.text).toLowerCase())>=0}catch(e){return done(false,null,String(e.message||e))}if(okSel&&okTxt)return done(true,{waitedMs:Date.now()-t0});if(Date.now()-t0>=lim)return done(false,null,"Timed out after "+lim+" ms waiting for "+(m.selector?m.selector:"")+(m.selector&&m.text?" with ":"")+(m.text?"text \\""+m.text+"\\"":""));setTimeout(tick,50)})()}
window.addEventListener("message",function(e){if(e.source!==P)return;var m=e.data;if(!m||m.type!=="omniforge-test"||typeof m.id!=="string")return;var done=function(ok,r,err){post({type:"test-result",id:m.id,ok:ok,result:r,error:err})};
if(m.op==="wait")return wait(m,done);var f=ops[m.op];if(!f)return done(false,null,"Unknown op "+m.op);
try{var r=f(m);if(m.op==="click"||m.op==="type"){setTimeout(function(){done(true,r)},60)}else done(true,r)}catch(err){done(false,null,String(err&&err.message||err))}});
function ready(){post({type:"driver-ready",title:document.title})}if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",ready);else setTimeout(ready,0);
})();</script>`;

/** Inject the driver into a document built by buildHtmlDocument (after its <head> opening tag, or at the start). */
export function withTestDriver(html: string): string {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (h) => h + TEST_DRIVER);
  return TEST_DRIVER + html;
}

/** The parent half: correlates requests and responses by id, with timeouts. Transport-agnostic (tests pass a fake). */
export class PreviewDriverClient {
  private pending = new Map<string, { resolve: (r: DriverResponse) => void; timer: ReturnType<typeof setTimeout> }>();
  private seq = 0;
  constructor(private post: (m: DriverRequest) => void, private defaultTimeoutMs = 10_000) {}
  /** Feed every message received from the frame here. Returns true when it was a driver response. */
  handle(data: unknown): boolean {
    const d = data as DriverResponse | null;
    if (!d || d.source !== "omniforge-preview" || d.type !== "test-result" || typeof d.id !== "string") return false;
    const p = this.pending.get(d.id); if (!p) return false;
    clearTimeout(p.timer); this.pending.delete(d.id); p.resolve(d);
    return true;
  }
  call(op: DriverOp, args: Omit<DriverRequest, "type" | "id" | "op"> = {}, timeoutMs?: number): Promise<DriverResponse> {
    if (!DRIVER_OPS.includes(op)) return Promise.resolve({ source: "omniforge-preview", type: "test-result", id: "", ok: false, error: `Unknown op ${op}` });
    const id = `t${++this.seq}`;
    const limit = (timeoutMs ?? this.defaultTimeoutMs) + (op === "wait" ? Math.min(args.timeoutMs ?? 3000, 15_000) : 0);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ source: "omniforge-preview", type: "test-result", id, ok: false, error: `The preview did not answer within ${limit} ms (is the app loaded, or is it stuck in a loop?)` }); }, limit);
      this.pending.set(id, { resolve, timer });
      try { this.post({ type: "omniforge-test", id, op, ...args }); } catch (e) { clearTimeout(timer); this.pending.delete(id); resolve({ source: "omniforge-preview", type: "test-result", id, ok: false, error: (e as Error).message }); }
    });
  }
  /** Fail everything in flight (the document was replaced). */
  reset(reason = "The preview was reloaded") { for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ source: "omniforge-preview", type: "test-result", id, ok: false, error: reason }); } this.pending.clear(); }
}

/** What the QA tools need from a host: load a document, and talk to the driver in it. */
export interface PreviewHost {
  /** Render `html` (already including the driver) and resolve once the driver says it is ready. */
  load(html: string, o?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ title: string }>;
  call: PreviewDriverClient["call"];
}

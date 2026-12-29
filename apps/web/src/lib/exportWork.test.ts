import { describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { hashText, importProject, type AgentTask, type Conversation, type TraceEvent, type TraceRun } from "@omniforge/core";
import { chatMarkdown, exportChat, exportFolder, exportOneProject, exportRunZip, exportSnapshot, exportTasks, folderFiles, readWork, runFinalFiles, runMarkdown, safeZipPath, saveOneProject, type RunExport } from "./exportWork";

const conv: Conversation = { id: "c1", title: "Build a timer", messages: [
  { id: "m1", role: "user", content: "Make a timer app", at: "2026-12-01T10:00:00.000Z" },
  { id: "m2", role: "assistant", content: "Here it is:\n```html index.html\n<p>t</p>\n```", model: "local/qwen", at: "2026-12-01T10:00:05.000Z" },
] };

const v1 = "<p>one</p>", v2 = "<p>two</p>", css = "body{}";
const run: TraceRun = { id: "run_abc123", kind: "chat", title: "Timer chat", scope: "aichat:c1", status: "done", startedAt: Date.parse("2026-12-01T10:00:00Z"), endedAt: Date.parse("2026-12-01T10:01:00Z"), chunks: 1, events: 6, bytes: 0, files: 3, tools: 1, model: "local/qwen" };
const events: TraceEvent[] = [
  { g: 1, t: run.startedAt, type: "start" },
  { g: 2, t: run.startedAt + 1, type: "text", add: "Writing files. " },
  { g: 3, t: run.startedAt + 2, type: "tool", id: "t1", name: "write_file", args: "{\"path\":\"index.html\"}" },
  { g: 4, t: run.startedAt + 3, type: "file", path: "index.html", before: null, after: hashText(v1) },
  { g: 5, t: run.startedAt + 4, type: "file", path: "index.html", before: hashText(v1), after: hashText(v2) },
  { g: 6, t: run.startedAt + 5, type: "file", path: "style.css", before: null, after: hashText(css) },
  { g: 7, t: run.startedAt + 6, type: "file", path: "style.css", before: hashText(css), after: null },
  { g: 8, t: run.startedAt + 7, type: "text", add: "Done." },
  { g: 9, t: run.endedAt!, type: "end", status: "done" },
];
const rx: RunExport = { run, events, blobs: { [hashText(v1)]: v1, [hashText(v2)]: v2, [hashText(css)]: css } };

describe("export any single piece of work", () => {
  it("a chat exports as Markdown with every message, and as JSON that reads back", () => {
    const md = chatMarkdown(conv);
    expect(md).toContain("# Build a timer"); expect(md).toContain("## You · 2026-12-01 10:00:00"); expect(md).toContain("Assistant (local/qwen)"); expect(md).toContain("```html index.html");
    const j = exportChat(conv, "json"); expect(j.name).toBe("chat-build-a-timer.json");
    const back = readWork(j.name, new TextEncoder().encode(j.data as string));
    expect(back).toEqual({ kind: "chat", conversation: conv });
  });

  it("a run exports its timeline, final text and the last version of every file it wrote (deleted files left out)", () => {
    expect(runFinalFiles(rx)).toEqual({ "index.html": v2 });
    const md = runMarkdown(rx);
    expect(md).toContain("# Timer chat"); expect(md).toContain("- Status: done"); expect(md).toContain("Writing files. Done.");
    expect(md).toMatch(/write_file/); expect(md).toMatch(/index\.html/);
    const z = unzipSync(exportRunZip(rx).data as Uint8Array);
    expect(Object.keys(z).sort()).toEqual(["files/index.html", "run.json", "transcript.md"]);
    expect(strFromU8(z["files/index.html"]!)).toBe(v2);
  });

  it("a run ZIP reads back as a run that History can import (and so does a backup's history JSON)", () => {
    const f = exportRunZip(rx);
    const back = readWork(f.name, f.data as Uint8Array);
    expect(back.kind).toBe("run"); if (back.kind !== "run") return;
    expect(back.runs[0]!.run.id).toBe("run_abc123"); expect(back.runs[0]!.events).toHaveLength(events.length); expect(back.runs[0]!.blobs[hashText(v2)]).toBe(v2);
    const legacy = readWork("history/run_abc123.json", new TextEncoder().encode(JSON.stringify(rx)));
    expect(legacy.kind).toBe("run");
  });

  it("a folder exports only its own files, keeping the folder as the top directory; the whole workspace when no folder is given", () => {
    const files = { "craft/acme-1a2b/index.html": "<h1>A</h1>", "craft/acme-1a2b/css/site.css": "h1{}", "craft/acme-1a2bX/other.html": "no", "README.md": "# r" };
    expect(Object.keys(folderFiles(files, "craft/acme-1a2b")).sort()).toEqual(["craft/acme-1a2b/css/site.css", "craft/acme-1a2b/index.html"]);
    const f = exportFolder(files, "craft/acme-1a2b/");
    expect(f.name).toBe("acme-1a2b.zip");
    expect(Object.keys(unzipSync(f.data as Uint8Array)).sort()).toEqual(["acme-1a2b/css/site.css", "acme-1a2b/index.html"]);
    expect(Object.keys(unzipSync(exportFolder(files, "", "My Site").data as Uint8Array))).toHaveLength(4);
    expect(() => exportFolder(files, "nope")).toThrow(/Nothing in nope/);
  });

  it("zip paths never escape the archive", () => {
    expect(safeZipPath("../../etc/passwd")).toBe("etc/passwd"); expect(safeZipPath("a\\..\\b/./c")).toBe("a/b/c"); expect(safeZipPath("..")).toBe("file");
    const z = unzipSync(exportSnapshot({ id: "s", label: "Before refactor", at: "", files: { "../x.txt": "x", "src/a.ts": "a" } }).data as Uint8Array);
    expect(Object.keys(z).sort()).toEqual(["src/a.ts", "x.txt"]);
  });

  it("tasks export with status, acceptance, tests and output (output fenced even if it contains fences), and read back", () => {
    const tasks: AgentTask[] = [{ id: "t1", objective: "Write the timer", role: "builder" as AgentTask["role"], inputs: [], tools: [], dependsOn: [], acceptance: ["starts and stops"], status: "done", logs: [], output: "```js\nx\n```", tests: [{ name: "starts", pass: true }, { name: "stops", pass: false, detail: "no stop button" }] }];
    const md = exportTasks(tasks, "md", "Studio plan").data as string;
    expect(md).toContain("# Studio plan"); expect(md).toContain("1 task(s): 1 done, 0 failed"); expect(md).toContain("  - FAIL stops — no stop button");
    expect(md).toContain("````\n```js\nx\n```\n````");
    const j = exportTasks(tasks, "json");
    expect(readWork(j.name, new TextEncoder().encode(j.data as string))).toEqual({ kind: "tasks", tasks });
  });

  it("one project exports as a project file that imports back", () => {
    const p = importProject(exportOneProject({ schemaVersion: 1 as never, id: "proj_123456", name: "Timer", description: "", createdAt: "", updatedAt: "2026-12-01T00:00:00Z", localOnly: true, investigations: [], workspace: { files: { "index.html": v2 }, open: [] }, snapshots: [], conversations: [conv], tasks: [], builds: [], deployments: [], featureLibrary: [] }).data as Uint8Array);
    expect(p.workspace.files["index.html"]).toBe(v2); expect(p.conversations[0]!.title).toBe("Build a timer");
  });

  it("a project saved piece by piece holds the same files as the one built in memory", async () => {
    const p = { schemaVersion: 1 as never, id: "proj_123456", name: "Timer", description: "", createdAt: "", updatedAt: "2026-12-01T00:00:00Z", localOnly: true, investigations: [], workspace: { files: { "index.html": v2, "😀.txt": "x😀" }, open: [] }, snapshots: [], conversations: [conv], tasks: [], builds: [], deployments: [], featureLibrary: [] } as Parameters<typeof exportOneProject>[0];
    const parts: Uint8Array[] = []; const dl = vi.spyOn(await import("./utils"), "download").mockImplementation((_n, b) => void parts.push(b as never));
    try {
      const r = await saveOneProject(p); const built = exportOneProject(p); expect(r.name).toBe(built.name); expect(dl).toHaveBeenCalledTimes(1);
      const bytes = new Uint8Array(await (parts[0] as unknown as Blob).arrayBuffer()); expect(r.size).toBe(bytes.length); expect(unzipSync(bytes)).toEqual(unzipSync(built.data as Uint8Array));
    } finally { dl.mockRestore(); }
  });

  it("refuses files it did not make", () => {
    expect(() => readWork("x.json", new TextEncoder().encode("{\"hello\":1}"))).toThrow(/can import/);
    expect(() => readWork("x.bin", new Uint8Array([1, 2, 3]))).toThrow(/not JSON or ZIP/);
  });
});

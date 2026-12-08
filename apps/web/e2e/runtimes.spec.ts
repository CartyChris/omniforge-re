import { createRequire } from "node:module";
import { build } from "esbuild";
import { expect, test, type Page } from "@playwright/test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

/*
 * Code Runners. Every on-device engine really runs (Pyodide, esbuild-wasm + the sandboxed runner frame, sql.js, wasmoon) under the
 * production CSP. Third-party network services are mocked here only: Compiler Explorer (godbolt.org) and esm.sh (which serves
 * React to the React runner) — the esm.sh mock serves the real React from node_modules, bundled to ESM.
 */
test.describe.configure({ mode: "serial" });

const out = (page: Page) => page.getByTestId("runner-output");
async function open(page: Page, files: Record<string, string>) {
  await page.getByTestId("runner-open").setInputFiles(Object.entries(files).map(([name, s]) => ({ name, mimeType: "text/plain", buffer: Buffer.from(s) })));
}
async function runAndWait(page: Page) {
  await page.getByTestId("runner-run").click();
  await expect(page.getByTestId("runner-run")).toBeVisible({ timeout: 120_000 }); // the Stop button turns back into Run
  await expect(page.getByTestId("runner-duration")).toBeVisible();
}
async function start(page: Page) {
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/runtimes");
  await expect(page.getByRole("heading", { name: "Code Runners" })).toBeVisible();
  return errors;
}

test("Python runs in Pyodide under the production CSP: output, exit codes, tracebacks, stdin, multi-file imports", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await start(page);
  await open(page, { "main.py": "print(sum(range(10)))\n" });
  const t0 = Date.now();
  await runAndWait(page);
  console.log(`[runtimes] Python first run (cold Pyodide load) ${Date.now() - t0} ms`);
  await expect(out(page)).toHaveText("45\n");
  await expect(page.getByText("exit 0", { exact: true })).toBeVisible();
  await expect(page.getByTestId("runner-status")).toContainText(/Pyodide 314\.\d+\.\d+/);
  await expect(page.getByTestId("runner-status")).toContainText("runs on this device");

  await open(page, { "main.py": "from helper import boom\nprint('before')\nboom()\n", "helper.py": "def boom():\n    return 1 / 0\n" });
  await runAndWait(page);
  await expect(out(page)).toContainText("before");
  await expect(out(page)).toContainText("Traceback (most recent call last)");
  await expect(out(page)).toContainText('helper.py", line 2, in boom');
  await expect(out(page)).toContainText("ZeroDivisionError: division by zero");
  await expect(page.getByText("exit 1", { exact: true })).toBeVisible();

  await open(page, { "main.py": "import sys\nname = input()\nprint('hi', name, sys.argv[1:])\nsys.exit(3)\n" });
  await page.getByLabel("Standard input").fill("Ada\n");
  await page.getByLabel("Program arguments").fill('--x "two words"');
  await runAndWait(page);
  await expect(out(page)).toHaveText("hi Ada ['--x', 'two words']\n");
  await expect(page.getByText("exit 3", { exact: true })).toBeVisible();
  noErrors(errors);
});

test("TypeScript is bundled by esbuild-wasm and runs in the sandboxed runner; JS errors give exit 1", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await start(page);
  await open(page, { "main.ts": 'import { total } from "./math";\ninterface Item { name: string; qty: number }\nconst items: Item[] = [{ name: "a", qty: 2 }, { name: "b", qty: 4 }];\nconsole.log(`total: ${total(items.map((i): number => i.qty))}`);\nconsole.error("to stderr");\n', "math.ts": "export const total = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);\n" });
  await runAndWait(page);
  await expect(out(page)).toContainText("total: 6");
  await expect(out(page)).toContainText("to stderr");
  await expect(page.getByText("exit 0", { exact: true })).toBeVisible();
  await expect(page.getByTestId("runner-status")).toContainText("esbuild");

  await open(page, { "main.ts": "const n: number = 1;\nthrow new TypeError(`bad ${n}`);\n" });
  await runAndWait(page);
  await expect(out(page)).toContainText("TypeError: bad 1");
  await expect(page.getByText("exit 1", { exact: true })).toBeVisible();

  await open(page, { "main.ts": "const x: number = ;\n" });
  await runAndWait(page);
  await expect(out(page)).toContainText("main.ts:1:");
  await expect(page.getByText("exit 1", { exact: true })).toBeVisible();
  noErrors(errors);
});

test("a React component renders in the preview (React from esm.sh, mocked with the real React)", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await start(page);
  // esm.sh mock: the real react / react-dom from node_modules, bundled once to ESM, re-exported under the pinned URLs
  const require = createRequire(import.meta.url);
  const bundle = await build({ stdin: { contents: 'export * as R from "react"; export * as D from "react-dom/client"; export * as J from "react/jsx-runtime";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false, platform: "browser", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent" });
  const reexport = (ns: string, mod: string) => `import { ${ns} } from "https://esm.sh/__test-react-bundle.js";\nexport default ${ns};\nexport const { ${Object.keys(require(mod)).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default").join(", ")} } = ${ns};\n`;
  const mods: Record<string, string> = {
    "/__test-react-bundle.js": bundle.outputFiles[0]!.text,
    "/react@19.2.0": reexport("R", "react"), "/react@19.2.0/jsx-runtime": reexport("J", "react/jsx-runtime"), "/react-dom@19.2.0/client": reexport("D", "react-dom/client"),
  };
  await page.route("https://esm.sh/**", (route) => {
    const body = mods[new URL(route.request().url()).pathname];
    return body ? route.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body }) : route.fulfill({ status: 404, body: "not mocked" });
  });
  await open(page, { "App.tsx": 'import { useState } from "react";\nimport { Label } from "./Label";\nexport default function App() {\n  const [n, setN] = useState(41);\n  return <main><Label text="Rendered by React" /><button onClick={() => setN(n + 1)}>count {n}</button></main>;\n}\n', "Label.tsx": "export const Label = ({ text }: { text: string }) => <h1>{text}</h1>;\n" });
  await runAndWait(page);
  const frame = page.frameLocator('[data-testid="runner-preview"] iframe');
  await expect(frame.getByRole("heading", { name: "Rendered by React" })).toBeVisible();
  await frame.getByRole("button", { name: "count 41" }).click();
  await expect(frame.getByRole("button", { name: "count 42" })).toBeVisible();
  await expect(page.getByText("exit 0", { exact: true })).toBeVisible();
  noErrors(errors);
});

test("SQL runs in SQLite (sql.js) and Lua in wasmoon, with errors as exit 1", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await start(page);
  await open(page, { "main.sql": "CREATE TABLE t(name TEXT, n INT);\nINSERT INTO t VALUES ('a', 1), ('b', 41);\nSELECT name, n + 1 AS next FROM t ORDER BY n;\n" });
  await runAndWait(page);
  await expect(out(page)).toContainText("name | next");
  await expect(out(page)).toContainText("b    | 42");
  await expect(out(page)).toContainText("(2 rows)");
  await expect(page.getByTestId("runner-status")).toContainText("SQLite");

  await open(page, { "main.sql": "SELECT * FROM missing;\n" });
  await runAndWait(page);
  await expect(out(page)).toContainText("no such table: missing");
  await expect(page.getByText("exit 1", { exact: true })).toBeVisible();

  await open(page, { "main.lua": 'local u = require("util")\nprint("lua", u.answer(), _VERSION)\nio.write("name=", io.read(), "\\n")\n', "util.lua": "return { answer = function() return 6 * 7 end }\n" });
  await page.getByLabel("Standard input").fill("Ada\n");
  await runAndWait(page);
  await expect(out(page)).toContainText("lua\t42\tLua 5.4");
  await expect(out(page)).toContainText("name=Ada");
  await expect(page.getByText("exit 0", { exact: true })).toBeVisible();

  await open(page, { "main.lua": 'error("kaput")\n' });
  await runAndWait(page);
  await expect(out(page)).toContainText("kaput");
  await expect(page.getByText("exit 1", { exact: true })).toBeVisible();
  noErrors(errors);
});

test("Rust runs on Compiler Explorer only after consent; the exact request is sent; build errors and rate limits are shown", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await start(page);
  const bodies: unknown[] = []; let mode: "ok" | "build-error" | "429" = "ok";
  await page.route("https://godbolt.org/**", async (route) => {
    const u = new URL(route.request().url()); const cors = { "access-control-allow-origin": "*" };
    if (u.pathname === "/api/languages") return route.fulfill({ json: [{ id: "rust", defaultCompiler: "r11000" }], headers: cors });
    if (u.pathname === "/api/compilers/rust") {
      expect(route.request().headers().accept).toBe("application/json");
      return route.fulfill({ json: [{ id: "r11000", name: "rustc 1.100.0", lang: "rust", supportsExecute: true, semver: "1.100.0", instructionSet: "amd64" }, { id: "r1900", name: "rustc 1.90.0", lang: "rust", supportsExecute: true, semver: "1.90.0", instructionSet: "amd64" }], headers: cors });
    }
    if (u.pathname === "/api/compiler/r11000/compile" && route.request().method() === "POST") {
      bodies.push(route.request().postDataJSON());
      if (mode === "429") return route.fulfill({ status: 429, headers: { ...cors, "retry-after": "17", "access-control-expose-headers": "retry-after" } /* not CORS-safelisted: hidden unless exposed */, body: "slow down" });
      if (mode === "build-error") return route.fulfill({ headers: cors, json: { code: -1, didExecute: false, stdout: [], stderr: [{ text: "Build failed" }], buildResult: { code: 1, stdout: [], stderr: [{ text: "\u001b[1m\u001b[91merror[E0308]\u001b[0m: mismatched types" }] } } });
      return route.fulfill({ headers: cors, json: { code: 0, stdout: [{ text: "hi 42" }], stderr: [], didExecute: true, buildResult: { code: 0, stdout: [], stderr: [] } } });
    }
    return route.fulfill({ status: 404, headers: cors, body: "unexpected" });
  });
  const src = 'fn main(){println!("hi {}", 6*7);}';
  await open(page, { "main.rs": src });
  await expect(page.getByTestId("runner-status")).toContainText("sends code to godbolt.org");
  await page.getByTestId("runner-run").click();
  // nothing is sent before the user agrees
  await expect(page.getByRole("dialog", { name: "Send this code to godbolt.org?" })).toBeVisible();
  expect(bodies).toHaveLength(0);
  await page.getByTestId("runner-consent").click();
  await expect(out(page)).toHaveText("hi 42\n", { timeout: 30_000 });
  await expect(page.getByText("exit 0", { exact: true })).toBeVisible();
  expect(bodies).toEqual([{ source: src, options: { userArguments: "", executeParameters: { args: [], stdin: "" }, compilerOptions: { executorRequest: true }, filters: { execute: true }, tools: [] }, lang: "rust", allowStoreCodeDebug: false }]);
  await expect(page.getByTestId("runner-status")).toContainText("rustc 1.100.0");

  // remembered: the next run goes straight out; ANSI-coloured compiler errors are shown as plain text with the compiler's exit code
  mode = "build-error";
  await runAndWait(page);
  await expect(out(page)).toContainText("error[E0308]: mismatched types");
  await expect(out(page)).not.toContainText("\u001b");
  await expect(out(page)).toContainText("Build failed (exit 1).");
  await expect(page.getByText("exit 1", { exact: true })).toBeVisible();

  mode = "429";
  await page.getByTestId("runner-run").click();
  await expect(out(page)).toContainText("godbolt.org is rate-limiting requests (HTTP 429) — try again in 17 s.");
  expect(bodies).toHaveLength(3);
  noErrors(errors.filter((e) => !/status of 429 \(Too Many Requests\) @ https:\/\/godbolt\.org/.test(e))); // the browser logs the deliberate 429
});

test("the engine files ship with the app (same origin)", async ({ request }) => {
  for (const [path, min] of [["/runtimes/pyodide/314.0.8/pyodide.asm.wasm", 5_000_000], ["/runtimes/pyodide/314.0.8/python_stdlib.zip", 1_000_000], ["/runtimes/esbuild/0.28.2/esbuild.wasm", 5_000_000], ["/runtimes/sqljs/1.17.0/sql-wasm-browser.wasm", 300_000], ["/runtimes/wasmoon/1.16.0/glue.wasm", 100_000]] as const) {
    const r = await request.get(path); expect(r.status(), path).toBe(200);
    expect((await r.body()).length, path).toBeGreaterThan(min);
  }
});

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { animationsDone, mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

type Call = { method: string; path: string; body: any };
/** Real GitHub responses for pmndrs/zustand, recorded by scripts/record-pack-fixture.mts (see the file's _note). */
const PACK = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/github/zustand.json", import.meta.url), "utf8")) as { responses: Record<string, { status: number; body: unknown }> };

/**
 * A stateful stand-in for api.github.com + raw.githubusercontent.com: replays the recorded zustand pack fixture, and fakes the
 * Git Data / repo / PR endpoints OmniForge writes to, per repository, so every request and ref change can be asserted.
 */
async function fakeGitHub(page: Page) {
  const calls: Call[] = [];
  const refs: Record<string, Record<string, string>> = { "octo/demo": { main: "headsha" } };
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PATCH,PUT,OPTIONS" };
  const handler = async (route: import("@playwright/test").Route) => {
    const req = route.request(); const u = new URL(req.url()); const method = req.method(); const path = u.pathname;
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const rec = PACK.responses[`${method} ${req.url()}`];
    if (rec) return route.fulfill({ status: rec.status, headers: { ...cors, "content-type": typeof rec.body === "string" ? "text/plain" : "application/json" }, body: typeof rec.body === "string" ? rec.body : JSON.stringify(rec.body) });
    if (u.host !== "api.github.com") return route.fulfill({ status: 404, headers: cors, body: "404: Not Found" });
    const body = req.postData() ? JSON.parse(req.postData()!) : undefined; calls.push({ method, path, body });
    const json = (status: number, o: unknown) => route.fulfill({ status, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(o) });
    if (method === "GET" && path === "/user") return json(200, { login: "octo", name: "Octo" });
    if (method === "GET" && path === "/user/repos") return json(200, [{ full_name: "octo/demo", private: true, default_branch: "main", html_url: "https://github.com/octo/demo" }]);
    if (method === "POST" && path === "/user/repos") { refs[`octo/${body.name}`] = {}; return json(201, { full_name: `octo/${body.name}`, html_url: `https://github.com/octo/${body.name}`, default_branch: "main", private: body.private }); }
    const m = path.match(/^\/repos\/(octo\/[\w.-]+)\/(.*)$/); const r = m && refs[m[1]!];
    if (!m || !r) return json(404, { message: `unexpected ${method} ${path}` });
    const rest = m[2]!; const ref = rest.match(/^git\/refs?\/heads\/(.+)$/);
    if (method === "GET" && ref) { const sha = r[decodeURIComponent(ref[1]!)]; return sha ? json(200, { object: { sha } }) : json(404, { message: "Not Found" }); }
    if (method === "GET" && rest.startsWith("commits")) return Object.keys(r).length ? json(200, [{ sha: r.main }]) : json(409, { message: "Git Repository is empty." });
    if (method === "PUT" && rest.startsWith("contents/")) { r.main = "seedsha"; return json(201, { commit: { sha: "seedsha" } }); }
    if (method === "GET" && rest.startsWith("git/commits/")) return json(200, { tree: { sha: "basetree" } });
    if (method === "POST" && rest === "git/blobs") return json(201, { sha: `blob${calls.length}` });
    if (method === "POST" && rest === "git/trees") return json(201, { sha: "newtree" });
    if (method === "POST" && rest === "git/commits") return json(201, { sha: "newcommit1234", html_url: `https://github.com/${m[1]}/commit/newcommit1234` });
    if (method === "POST" && rest === "git/refs") { r[String(body.ref).replace("refs/heads/", "")] = body.sha; return json(201, {}); }
    if (method === "PATCH" && ref) { r[decodeURIComponent(ref[1]!)] = body.sha; return json(200, {}); }
    if (method === "POST" && rest === "pulls") return json(201, { number: 7, html_url: `https://github.com/${m[1]}/pull/7` });
    return json(404, { message: `unexpected ${method} ${path}` });
  };
  await page.route("https://api.github.com/**", handler);
  await page.route("https://raw.githubusercontent.com/**", handler);
  return { calls, refs };
}

test("Remake: fixture site → single HTML file with a GitHub framework pack, live preview, then publish to a new branch (no PR) and a new repo", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frames */ } }, mockProvider);
  const gh = await fakeGitHub(page);
  const prompts: string[] = [];
  page.on("request", (r) => { if (r.url().startsWith("http://127.0.0.1:4599/v1/chat/completions") && r.method() === "POST") prompts.push(r.postData() ?? ""); });

  // GitHub connected (token goes to the vault; the fake API accepts any token)
  await page.goto("/#/integrations");
  await page.getByLabel("Personal access token").fill("e2e-fake-token-not-real-0000");
  await page.getByRole("button", { name: "Verify & save" }).first().click();
  await expect(page.getByText("Connected as octo")).toBeVisible();

  // 1 · source: analyse the fixture site from the Remake page
  await page.goto("/#/remake");
  await page.getByLabel("Website URL").fill("http://127.0.0.1:4010/");
  await page.getByRole("button", { name: "Analyze", exact: true }).click();
  const generate = page.getByRole("button", { name: "Generate remake plan" });
  await expect(generate).toBeEnabled({ timeout: 120_000 });

  // 2 · stack: search the gallery, filter by tag, pick the single-file HTML target
  await page.getByRole("button", { name: "single-file", exact: true }).click();
  await page.getByLabel("Search stacks").fill("html");
  const gallery = page.getByRole("radiogroup", { name: "Target stack" });
  await expect(gallery.getByRole("radio")).not.toHaveCount(0);
  await expect(gallery.getByRole("radio", { name: /Phaser/ })).toHaveCount(0); // filtered out: not single-file
  await gallery.getByRole("radio", { name: /Single HTML file/ }).click();
  await expect(page.getByTestId("stack-preview-note")).toContainText("Renders instantly");

  // 3 · fidelity
  await page.getByRole("radiogroup", { name: "Fidelity" }).getByRole("radio", { name: /Pixel/ }).click();

  // 4 · framework pack built from (recorded) GitHub responses, attached
  await page.getByLabel("GitHub repository for a framework pack").fill("pmndrs/zustand");
  await page.getByRole("button", { name: "Build pack" }).click();
  await expect(page.getByTestId("pack-status")).toContainText("Built pmndrs/zustand@5.1.0", { timeout: 30_000 });
  await expect(page.getByLabel("Attach pmndrs/zustand")).toBeChecked();

  // plan, citing the pack files it was grounded in
  await generate.click();
  await expect(page.getByTestId("remake-cites")).toContainText("pmndrs/zustand");
  await page.getByRole("button", { name: "Run remake" }).click();

  // files land in the workspace and render live, side by side with the original
  const preview = page.getByTestId("remake-preview");
  await expect(page.getByTestId("remake-original")).toBeVisible({ timeout: 60_000 });
  const frame = page.frameLocator('[data-testid="remake-preview"] iframe[title="App preview"]');
  await expect(frame.getByRole("heading", { name: "Remade by the scripted mock model" })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole("button", { name: "Publish…" })).toBeVisible({ timeout: 120_000 });
  await animationsDone(page);
  await frame.getByRole("button", { name: /Clicked/ }).click();
  await expect(frame.locator("#count")).toHaveText("1");
  await expect(preview).toBeVisible();

  // what the model was actually told: the stack guide, the single-file rule, the pixel-close mode and the pack excerpts
  const all = prompts.join("\n");
  expect(all).toContain("STACK GUIDE");
  expect(all).toContain("SINGLE-FILE DELIVERABLE");
  expect(all).toContain("[pack:pmndrs/zustand/");
  expect(all).toMatch(/file_exists:index\.html/);
  expect(all).not.toMatch(/file_exists:README\.md/); // single-file: no extra files demanded

  // 5 · publish: existing repo → NEW branch, no pull request
  await page.getByRole("button", { name: "Publish…" }).click();
  const pub = page.getByTestId("publish-dialog");
  await pub.getByRole("radio", { name: "Existing repository" }).click();
  await pub.getByRole("button", { name: "Pick from my repositories" }).click();
  await expect(pub.getByRole("combobox", { name: "Repository" })).toContainText("octo/demo");
  await pub.getByLabel("Open a pull request").uncheck();
  await pub.getByLabel("New branch").fill("remake/e2e-single-html");
  await pub.getByLabel("Commit message").fill("Remake as a single HTML file");
  const writesBefore = gh.calls.filter((c) => c.method !== "GET").length;
  await pub.getByRole("button", { name: "Push branch" }).click();
  const approve = page.getByRole("dialog").filter({ hasText: "Push to a new branch of octo/demo?" });
  await expect(approve).toContainText("remake/e2e-single-html");
  expect(gh.calls.filter((c) => c.method !== "GET").length).toBe(writesBefore); // nothing written before approval
  await approve.getByRole("button", { name: "Allow once" }).click();
  await expect(pub.getByTestId("publish-result")).toBeVisible({ timeout: 20_000 });
  const demo = gh.calls.filter((c) => c.path.startsWith("/repos/octo/demo/"));
  expect(demo.filter((c) => c.method === "POST" && c.path.endsWith("/git/refs")).map((c) => c.body.ref)).toEqual(["refs/heads/remake/e2e-single-html"]);
  expect(demo.some((c) => c.method === "PATCH" || c.method === "PUT")).toBe(false); // the base ref is never updated
  expect(demo.some((c) => c.path.endsWith("/pulls"))).toBe(false); // and no PR
  expect(demo.find((c) => c.method === "POST" && c.path.endsWith("/git/commits"))!.body.parents).toEqual(["headsha"]);
  expect(gh.refs["octo/demo"]!.main).toBe("headsha");
  expect(gh.refs["octo/demo"]!["remake/e2e-single-html"]).toBe("newcommit1234");

  // 6 · publish: new PUBLIC repository
  await pub.getByRole("radio", { name: "New repository" }).click();
  await pub.getByLabel("Repository name").fill("remade-site");
  await pub.getByRole("radio", { name: "Public" }).click();
  await pub.getByRole("button", { name: "Create repository & push" }).click();
  const approve2 = page.getByRole("dialog").filter({ hasText: "Create GitHub repository “remade-site”?" });
  await expect(approve2).toContainText("PUBLIC");
  await approve2.getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByText("Created octo/remade-site")).toBeVisible({ timeout: 20_000 });
  const create = gh.calls.filter((c) => c.method === "POST" && c.path === "/user/repos");
  expect(create).toHaveLength(1);
  expect(create[0]!.body).toMatchObject({ name: "remade-site", private: false, auto_init: false });
  expect(gh.calls.some((c) => c.method === "POST" && c.path === "/repos/octo/remade-site/git/blobs" && typeof c.body.content === "string")).toBe(true);

  // the remake really is in the workspace
  await page.keyboard.press("Escape");
  await page.goto("/#/workspace");
  await expect(page.getByText("index.html").first()).toBeVisible();
  // GitHub answers 404 for refs that don't exist yet (probing the new branch / empty repo); the browser logs that by itself.
  noErrors(errors.filter((e) => !/status of (404|409)/.test(e)));
});

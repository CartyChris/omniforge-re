import { expect, test, type Page } from "./test";
import { noErrors, prepare } from "./helpers";

/** Things that used to lose work or break the app: two tabs on one project, a damaged backup, a page file missing after a deploy. */
const upload = (page: Page, name: string, text: string) => page.locator("input[type=file]").first().setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
type Stored = { name: string; workspace: { files: Record<string, unknown> } };
const stored = (page: Page) => page.evaluate(() => new Promise<unknown[]>((res) => {
  const r = indexedDB.open("omniforge");
  r.onsuccess = () => { const s = r.result.transaction("kv").objectStore("kv"); const k = s.getAllKeys(); const v = s.getAll(); v.onsuccess = () => { r.result.close(); res(v.result.filter((_, i) => /^project:/.test(String(k.result[i])))); }; };
})) as Promise<Stored[]>;
const files = async (page: Page) => (await stored(page)).map((p) => ({ name: p.name, text: JSON.stringify(p.workspace.files) }));

test("two tabs editing one project: both versions are kept, and the user is told", async ({ context }) => {
  const a = await context.newPage(); const b = await context.newPage();
  const errors = [await prepare(a), await prepare(b)];
  await a.goto("/#/workspace"); await upload(a, "shared.txt", "from the start");
  await expect.poll(async () => (await files(a)).some((p) => p.text.includes("from the start"))).toBe(true);
  await b.goto("/#/workspace"); await expect(b.getByText("shared.txt").first()).toBeVisible();
  await upload(a, "first-tab.txt", "work done in the first tab");
  await expect.poll(async () => (await files(a)).some((p) => p.text.includes("work done in the first tab"))).toBe(true);
  await upload(b, "second-tab.txt", "work done in the second tab");
  await expect(b.getByText(/was also changed in another tab/)).toBeVisible();
  await expect.poll(async () => { const all = await files(b); return [all.some((p) => p.text.includes("work done in the second tab")), all.some((p) => /from another tab/.test(p.name) && p.text.includes("work done in the first tab"))]; }).toEqual([true, true]);
  for (const e of errors) noErrors(e);
});

test("a page file missing after a deploy shows Reload, the rest of the app works, and reloading brings the page back", async ({ page }) => {
  await prepare(page); // the browser itself logs the failed file
  await page.goto("/#/"); await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.route(/\/assets\/DevTools-[^/]*\.js/, (r) => r.fulfill({ status: 404, body: "" }));
  await page.evaluate(() => { location.hash = "#/tools"; });
  const error = page.getByTestId("page-error");
  await expect(error).toContainText("This page could not be loaded");
  await error.getByRole("button", { name: "Go to the dashboard" }).click();
  await expect(error).toBeHidden(); await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.unroute(/\/assets\/DevTools-[^/]*\.js/);
  await page.goto("/#/tools"); await page.reload();
  await expect(page.getByTestId("page-error")).toBeHidden(); await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
});

test("a backup is checked before it is restored: contents are listed, a damaged file changes nothing", async ({ page, browser }) => {
  const errors = await prepare(page);
  await page.goto("/#/workspace"); await upload(page, "kept.txt", "text inside the backup");
  await expect.poll(async () => (await files(page)).some((p) => p.text.includes("text inside the backup"))).toBe(true);
  await page.goto("/#/settings"); await page.getByRole("tab", { name: "Data" }).click().catch(() => {});
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Export everything/ }).first().click()]);
  const zip = await (await import("node:fs/promises")).readFile((await dl.path())!);

  const other = await browser.newPage(); const otherErrors = await prepare(other);
  await other.goto("/#/history");
  const pick = other.getByText("Check a backup").locator("input[type=file]");
  await pick.setInputFiles({ name: "cut-off.zip", mimeType: "application/zip", buffer: zip.subarray(0, Math.floor(zip.length / 2)) });
  await expect(other.getByText(/Nothing was changed/)).toBeVisible();
  await pick.setInputFiles({ name: "backup.zip", mimeType: "application/zip", buffer: zip });
  const report = other.getByTestId("backup-check");
  await expect(report).toContainText("1 project"); await expect(report).toContainText("will be added");
  expect((await files(other)).some((p) => p.text.includes("text inside the backup"))).toBe(false); // looking is not restoring
  await report.getByRole("button", { name: "Restore" }).click();
  await expect.poll(async () => (await files(other)).some((p) => p.text.includes("text inside the backup"))).toBe(true);
  noErrors(errors); noErrors(otherErrors); await other.close();
});

test("restoring a partly damaged backup in Settings: the damage is named first, and saying no changes nothing", async ({ page }) => {
  const errors = await prepare(page); const { zipSync, strToU8 } = await import("fflate");
  await page.goto("/#/workspace"); await upload(page, "kept.txt", "text inside the backup");
  await expect.poll(async () => (await files(page)).some((p) => p.text.includes("text inside the backup"))).toBe(true);
  const [mine] = await stored(page); const other = { ...mine!, id: "prj_from_backup", name: "From the backup" };
  const zip = Buffer.from(zipSync({ "good.omniforge.zip": zipSync({ "project.json": strToU8(JSON.stringify(other)) }), "broken.omniforge.zip": strToU8("PK cut off") }));
  await page.goto("/#/settings"); await page.getByRole("tab", { name: "Data" }).click().catch(() => {});
  const pick = async () => { const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Restore backup" }).click()]); await chooser.setFiles({ name: "backup.zip", mimeType: "application/zip", buffer: zip }); };
  const names = async () => (await files(page)).map((p) => p.name);
  await pick(); const ask = page.getByRole("dialog"); await expect(ask).toContainText("broken.omniforge.zip"); await expect(ask).toContainText("Nothing has been changed yet"); expect(await names()).not.toContain("From the backup");
  await ask.getByRole("button", { name: "Deny" }).click(); await expect(page.getByText("Restore cancelled. Nothing was changed.")).toBeVisible(); expect(await names()).not.toContain("From the backup");
  await pick(); await page.getByRole("dialog").getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByText(/Restored 1 project.*Not restored.*broken\.omniforge\.zip/)).toBeVisible(); await expect.poll(names).toContain("From the backup");
  noErrors(errors);
});

test("a restore the browser can't finish can be undone in one click", async ({ page }) => {
  const errors = await prepare(page); const { zipSync, strToU8 } = await import("fflate");
  await page.goto("/#/workspace"); await upload(page, "mine.txt", "my own work");
  await expect.poll(async () => (await files(page)).some((p) => p.text.includes("my own work"))).toBe(true);
  const [mine] = await stored(page); const other = { ...mine!, id: "prj_from_backup", name: "From the backup" };
  const run = { run: { id: "run_x", kind: "chat", title: "x", scope: "x", status: "done", startedAt: 1, chunks: 1, events: 1, bytes: 0, files: 0, tools: 0 }, events: [{ g: 1, t: 1, type: "start" }], blobs: {} };
  const zip = Buffer.from(zipSync({ "good.omniforge.zip": zipSync({ "project.json": strToU8(JSON.stringify(other)) }), "history/run_x.json": strToU8(JSON.stringify(run)) }));
  await page.goto("/#/settings"); await page.getByRole("tab", { name: "Data" }).click().catch(() => {});
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v: unknown, k?: IDBValidKey) { if (String(k).startsWith("run_x")) throw new DOMException("The disk is full", "QuotaExceededError"); return put.call(this, v, k); }; });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Restore backup" }).click()]); await chooser.setFiles({ name: "backup.zip", mimeType: "application/zip", buffer: zip });
  await expect(page.getByText(/Not restored: run history/)).toBeVisible(); await expect.poll(async () => (await files(page)).map((p) => p.name)).toContain("From the backup");
  await page.getByRole("button", { name: "Undo this restore" }).click();
  await expect(page.getByText(/as they were before the restore/)).toBeVisible();
  const now = await files(page); expect(now.map((p) => p.name)).toEqual([mine!.name]); expect(now[0]!.text).toContain("my own work");
  noErrors(errors);
});

test("workspace: text is found across files and a result opens at its line", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/workspace");
  await upload(page, "long.txt", `${"filler\n".repeat(80)}the needle is here\n${"filler\n".repeat(80)}`);
  await page.getByPlaceholder("Find files or text").fill("the needle");
  const hits = page.getByTestId("text-matches");
  await expect(hits).toContainText("long.txt:81");
  await hits.getByRole("button").first().click();
  await expect(page.locator(".monaco-editor .view-lines")).toContainText("needle is here");
  noErrors(errors);
});

test("New project asks in the app, not in a browser prompt (which the macOS app does not have)", async ({ page }) => {
  const errors = await prepare(page); let prompts = 0; page.on("dialog", (d) => { prompts++; void d.dismiss(); });
  await page.goto("/#/");
  await page.getByRole("button", { name: "Switch project" }).click();
  await page.getByRole("menuitem", { name: /New project/ }).click();
  await page.getByLabel("Project name").fill("Second project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("button", { name: "Switch project" })).toContainText("Second project");
  expect(prompts).toBe(0);
  noErrors(errors);
});

test("no page scrolls sideways on a phone", async ({ page }) => {
  const errors = await prepare(page); await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/"); await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  const wide: string[] = [];
  for (const r of ["", "analyze", "chat", "agents", "repo-rip", "investigations", "applications", "features", "frankenstein", "remake", "studio", "workspace", "linux", "computer", "tools", "hardware", "binary", "history", "models", "integrations", "deployments", "settings"]) {
    await page.evaluate((h) => { location.hash = `#/${h}`; }, r);
    await page.waitForTimeout(500);
    const over = await page.evaluate(() => { const m = document.getElementById("main")!; return Math.max(m.scrollWidth - m.clientWidth, document.documentElement.scrollWidth - innerWidth); });
    if (over > 1) wide.push(`${r}: ${over}px`); // 1px is rounding
  }
  expect(wide).toEqual([]);
  noErrors(errors);
});

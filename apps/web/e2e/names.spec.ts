import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./test";
import { layoutProblems, SIZES } from "./layout";
import { animationsDone, mockModelSettings, mockProvider, noErrors, prepare, underProductionCsp } from "./helpers";

const fnText = (i: number) => `x[${i}]=function(e,t){var n=document.getElementById("cart"),r=t.userName;return n&&e+r+${i}};`;
const small = `!function(){${Array.from({ length: 30 }, (_, i) => fnText(i)).join("")}}();`; // one long line, like a minifier's output
const large = `!function(){${Array.from({ length: 1_500 }, (_, i) => fnText(i)).join("")}}();`; // over 100 KB: analysed in the worker

test("Files: short names become readable by rules, then with a model that only sends names, and are saved as a reconstructed file", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await underProductionCsp(page);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  const { strToU8, zipSync } = await import("fflate");
  const zip = zipSync({ "shop/app.min.js": strToU8(small), "shop/large.min.js": strToU8(large), "shop/readable.js": strToU8("function addToCart(product) {\n  return product.price;\n}\n"), "shop/README.md": strToU8("# shop") });
  await page.goto("/#/analyze");
  await page.locator("input[type=file]").first().setInputFiles({ name: "shop.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  await page.getByText("Open results").waitFor({ timeout: 90_000 });
  await page.getByRole("button", { name: "Open results" }).click();
  await page.getByRole("tab", { name: /^Files/ }).click();

  // only the minified files get the offer
  await page.getByRole("button", { name: /readable\.js/ }).click();
  await expect(page.getByText(/addToCart/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Make names readable" })).toHaveCount(0);

  await page.getByRole("button", { name: /large\.min\.js/ }).click();
  await page.getByRole("button", { name: "Make names readable" }).click();
  await expect(page.getByText(/variables renamed\. Checked: only names changed/)).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Close", exact: true }).click(); // a toast on screen has a "Close toast" button

  await page.getByRole("button", { name: /app\.min\.js/ }).click();
  await page.getByRole("button", { name: "Make names readable" }).click();
  const dialog = page.getByRole("dialog", { name: "Readable names" });
  await expect(dialog.getByText("60 of 120 variables renamed. Checked: only names changed.")).toBeVisible();
  await expect(dialog.getByTestId("names-code")).toContainText('var cartElement=document.getElementById("cart"),userName=t.userName');
  await expect(dialog.getByText("read from .userName, line 1").first()).toBeVisible();
  await dialog.getByRole("radio", { name: "Before" }).click();
  await expect(dialog.getByTestId("names-code")).toContainText('var n=document.getElementById("cart"),r=t.userName');
  await dialog.getByRole("radio", { name: "After" }).click();

  // the model: an estimate first, then names for the labels it was shown; code or unusable names in its answer do nothing
  await expect(dialog.getByTestId("names-estimate")).toContainText(/Up to 1 request for 60 names, about [\d,.]+ tokens \(estimate\)/);
  const prompts: string[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { messages: { content: unknown }[]; model: string }; const text = body.messages.map((m) => String(m.content)).join("\n"); prompts.push(text);
    const labels = /^Labels to name: (.*)$/m.exec(text)![1]!.split(", "); const names = Object.fromEntries(labels.map((l, i) => [l, i % 2 ? "customer" : "greeting"])); names[labels[0]!] = "alert(1)";
    const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: `${chunk({ role: "assistant", content: JSON.stringify(names) }, null)}${chunk({}, "stop")}data: [DONE]\n\n` });
  });
  await dialog.getByRole("button", { name: "Ask for names" }).click();
  await expect(dialog.getByText(/^59 more names from .* 1 suggestion was not usable as a name\.$/)).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByTestId("names-code")).toContainText("userName=customer.userName;return cartElement&&greeting+userName+1");
  expect(prompts.length).toBe(1); expect(prompts[0]).toContain('label="minified-code"');

  await animationsDone(page);
  const axe = await new AxeBuilder({ page }).include("[role=dialog]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), "a11y").toEqual([]);
  const size = page.viewportSize()!; await page.setViewportSize(SIZES["small phone"]); expect(await layoutProblems(page)).toEqual([]); await page.setViewportSize(size);

  await dialog.getByRole("button", { name: "Save as a new file" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: /readable\/.*app\.min\.js.*reconstructed/ })).toBeVisible();
  await expect(page.getByText(/^Origin: .*app\.min\.js \[readable names: 119 variables renamed by .*rules\]$/)).toBeVisible();
  noErrors(errors);
});

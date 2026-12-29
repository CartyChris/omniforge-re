import { readFile } from "node:fs/promises";
import { expect, test } from "./test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

const call = (method: string, url: string, status: number, res: unknown, req?: unknown) => ({ time: 5, request: { method, url, headers: [{ name: "Authorization", value: "Bearer not-a-real-token" }], ...(req ? { postData: { mimeType: "application/json", text: JSON.stringify(req) } } : {}) }, response: { status, headers: [], content: { mimeType: "application/json", text: JSON.stringify(res) } } });
const HAR = JSON.stringify({ log: { version: "1.2", creator: { name: "e2e" }, entries: [
  call("GET", "https://api.shop.example/users/42/orders?limit=5", 200, [{ id: 1, buyer: { email: "ada@example.com" }, total: 9.5 }]),
  call("GET", "https://api.shop.example/users/43/orders", 200, [{ id: 2, buyer: { email: "bob@example.com" }, total: 3, coupon: "SUMMERTIME" }]),
  call("POST", "https://api.shop.example/users/42/orders", 201, { id: 3 }, { sku: "XYLOPHONE" }),
] } });

test("a HAR capture becomes endpoint shapes, and the API exports are written from them without a recorded value", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await prepare(page); await underProductionCsp(page);
  await page.goto("/#/analyze");
  await page.locator("input[type=file]").first().setInputFiles({ name: "session.har", mimeType: "application/json", buffer: Buffer.from(HAR) });
  await page.getByText("Open results").waitFor({ timeout: 90_000 });
  await page.getByRole("button", { name: "Open results" }).click();
  await page.getByRole("tab", { name: /^APIs/ }).click();
  await expect(page.getByTestId("api-shapes")).toContainText("Shapes are known for 2 of 2 endpoints");

  // the row opens from the keyboard and shows names and types
  const row = page.getByRole("button", { name: "Shape of GET https://api.shop.example/users/{userId}/orders" });
  await expect(row).toHaveAttribute("aria-expanded", "false"); await row.focus(); await page.keyboard.press("Enter"); await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Seen 2 times in the recorded traffic · Sign-in: bearer token")).toBeVisible();
  const fields = page.getByRole("list", { name: "Response 200 fields" });
  await expect(fields).toContainText("coupon (optional): string"); await expect(fields).toContainText("email: string (email)"); await expect(fields).toContainText("total: number");
  const planted = ["ada@example.com", "bob@example.com", "SUMMERTIME", "XYLOPHONE", "not-a-real-token"];
  for (const v of planted) expect(await page.content(), v).not.toContain(v);

  for (const [name, file, has] of [["OpenAPI 3.1", /\.openapi\.yaml$/, "openapi: \"3.1.0\""], ["Postman collection", /\.postman_collection\.json$/, "v2.1.0"], ["TypeScript client", /-client\.ts$/, "export class ApiShopExampleClient"], ["Mock API server", /-mock-server\.mjs$/, "createServer("]] as const) {
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) }).click()]);
    expect(dl.suggestedFilename()).toMatch(file); const text = await readFile((await dl.path())!, "utf8"); expect(text).toContain(has); expect(text).toMatch(/inferred from observed traffic/i);
    for (const v of planted) expect(text, `${name}: ${v}`).not.toContain(v);
  }
  noErrors(errors);
});

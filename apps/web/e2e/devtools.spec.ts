import { expect, test } from "@playwright/test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

test("Dev Tools: JSON, JWT, encoders, hashes, regex, time, colour, bases, case, URL, cron, IDs and the HTTP client work under the production CSP", async ({ page }) => {
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/tools");
  await expect(page.getByRole("heading", { name: "Dev Tools" })).toBeVisible();
  const tool = async (name: string) => { await page.getByRole("navigation", { name: "Tools" }).getByRole("button", { name }).click(); await expect(page.locator("#tool-title")).toHaveText(name); };

  // JSON
  await page.getByLabel("JSON input", { exact: true }).fill('{"b":1,"a":{"c":[true]}}');
  await page.getByRole("radio", { name: "Sort keys" }).click();
  await expect(page.getByTestId("json-out")).toHaveText('{\n  "a": {\n    "c": [\n      true\n    ]\n  },\n  "b": 1\n}');
  await page.getByRole("radio", { name: "→ TypeScript" }).click();
  await expect(page.getByTestId("json-out")).toContainText("export interface Root {");
  await page.getByLabel("JSON input", { exact: true }).fill('{"a": }');
  await expect(page.getByTestId("json-out")).toHaveAttribute("role", "alert");

  // JWT (decoded locally)
  await tool("JWT decoder");
  await page.getByLabel("JWT", { exact: true }).fill("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEiLCJleHAiOjF9.sig");
  await expect(page.getByTestId("jwt-payload")).toContainText('"sub": "ada"');
  await expect(page.getByText("Expired", { exact: true })).toBeVisible();

  // Base64 round trip with Unicode
  await tool("Encode / decode");
  await page.getByLabel("Input text", { exact: true }).fill("héllo ✓");
  await expect(page.getByTestId("encode-out")).toHaveText("aMOpbGxvIOKckw==");
  await page.getByRole("button", { name: "Swap ⇄" }).click();
  await expect(page.getByTestId("encode-out")).toHaveText("héllo ✓");

  // SHA-256 via Web Crypto
  await tool("Hashes");
  await page.getByLabel("Text to hash", { exact: true }).fill("abc");
  await expect(page.getByTestId("hash-out")).toContainText("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

  // regex
  await tool("Regex tester");
  await expect(page.getByTestId("regex-count")).toHaveText("2 matches");
  await page.getByLabel("Flags", { exact: true }).fill("i"); // no g: matches are still listed (the tool adds it), replace changes only the first
  await expect(page.getByTestId("regex-count")).toHaveText("2 matches");

  await tool("Timestamps");
  await page.getByLabel("Timestamp or date", { exact: true }).fill("1700000000");
  await expect(page.getByTestId("time-out")).toContainText("2023-11-14T22:13:20.000Z");

  await tool("Colours");
  await page.getByLabel("Foreground", { exact: true }).fill("#000");
  await page.getByLabel("Background", { exact: true }).fill("#fff");
  await expect(page.getByTestId("contrast-ratio")).toHaveText("21:1");

  await tool("Number bases");
  await page.getByLabel("Number", { exact: true }).fill("255");
  await expect(page.getByTestId("base-out")).toContainText("11111111");

  await tool("Case & text");
  await page.getByLabel("Text", { exact: true }).fill("hello big world");
  await expect(page.getByTestId("case-out")).toContainText("hello_big_world");

  await tool("URL parser");
  await page.getByLabel("URL", { exact: true }).fill("https://e.com:81/p?x=1");
  await expect(page.getByTestId("url-out")).toContainText("e.com");
  await page.getByLabel("Query value 1", { exact: true }).fill("2");
  await expect(page.getByLabel("URL", { exact: true })).toHaveValue("https://e.com:81/p?x=2");

  await tool("Cron");
  await page.getByLabel("Cron expression", { exact: true }).fill("0 0 1 1 *");
  await expect(page.getByTestId("cron-out")).toContainText("-01-01T00:00:00.000Z");

  await tool("UUID / ULID");
  await expect(page.getByTestId("uuid-out")).toHaveText(/^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n?){5}$/);

  // HTTP client: the request really goes out of the page (answered here by a stub host with CORS)
  await page.route("https://api.example.test/echo", (r) => r.fulfill({ status: 201, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify({ got: r.request().method(), body: r.request().postData() }) }));
  await tool("HTTP client");
  await page.getByLabel("Method", { exact: true }).selectOption("POST");
  await page.getByLabel("Request URL", { exact: true }).fill("https://api.example.test/echo");
  await page.getByLabel("Request body", { exact: true }).fill("ping");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("http-status")).toContainText("201");
  await expect(page.getByTestId("http-out")).toContainText('"got": "POST"');
  await expect(page.getByTestId("http-out")).toContainText('"body": "ping"');

  // deep link
  await page.goto("/#/tools?tool=cron");
  await expect(page.locator("#tool-title")).toHaveText("Cron");
  noErrors(errors);
});

import { describe, expect, it } from "vitest";
import type { Investigation } from "@omniforge/core";
import { stoppedEarly } from "./analyze";

const stub = { id: "inv_1", name: "a.test", status: "running", pages: [], evidence: [], findings: [], limitations: ["Earlier note"] } as unknown as Investigation;
const page = { id: "pg_1", url: "https://a.test/about", status: 200, title: "About", depth: 1, via: "link", from: "https://a.test/" };

describe("a website analysis that stops before the end", () => {
  it("keeps the pages it was told about and says what is missing", () => {
    const inv = stoppedEarly(stub, [page], "cancelled");
    expect(inv.status).toBe("cancelled");
    expect(inv.finishedAt).toBeTruthy();
    expect(inv.pages).toMatchObject([{ url: "https://a.test/about", status: 200, title: "About", discoveredVia: "link", discoveredFrom: "https://a.test/", hash: "", links: [] }]);
    expect(inv.limitations[0]).toMatch(/^Cancelled before it finished\. Only the address, status and title of the 1 page\(s\)/);
    expect(inv.limitations[1]).toBe("Earlier note");
  });
  it("names an error as an error", () => {
    expect(stoppedEarly(stub, [], "error")).toMatchObject({ status: "error", pages: [] });
    expect(stoppedEarly(stub, [], "error").limitations[0]).toMatch(/^Stopped by an error/);
  });
});

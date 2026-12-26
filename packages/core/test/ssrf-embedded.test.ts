import { describe, expect, it } from "vitest";
import { validateUrl, validateUrlResolved } from "../src/index";

describe("private IPv4 addresses hidden in other notations", () => {
  it.each(["http://[2002:7f00:1::]/", "http://[2002:a9fe:a9fe::1]/", "http://[::ffff:0:10.0.0.1]/", "http://[64:ff9b:1::a00:1]/", "http://[::ffff:127.0.0.1]/", "http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/"])("refuses %s", (u) => expect(() => validateUrl(u)).toThrow(/Address .* is /));
  it("refuses a DNS answer that embeds one, and keeps public addresses working", async () => {
    await expect(validateUrlResolved("https://x.example.com/", { resolver: async () => ["2002:c0a8:101::"] })).rejects.toThrow(/6to4 private/);
    expect(validateUrl("http://[2002:808:808::1]/").hostname).toBe("[2002:808:808::1]");
    expect(validateUrl("http://[2606:4700::1111]/").hostname).toBe("[2606:4700::1111]");
  });
});

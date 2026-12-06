import { describe, expect, it } from "vitest";
import * as T from "../src/devtools/tools";

const val = <V>(r: T.Result<V>): V => { if (!r.ok) throw new Error(r.error); return r.value; };

describe("dev tools", () => {
  it("formats, minifies, sorts JSON and points at errors", () => {
    expect(val(T.formatJson('{"b":1,"a":[1,2]}', 2, true))).toBe('{\n  "a": [\n    1,\n    2\n  ],\n  "b": 1\n}');
    expect(val(T.formatJson('{ "a" : 1 }', "min"))).toBe('{"a":1}');
    const bad = T.formatJson('{\n  "a": 1,\n  oops\n}'); expect(bad.ok).toBe(false); if (!bad.ok) expect(bad.error).toMatch(/line 3/);
    expect(val(T.jsonToYaml('{"a":[1,"x"]}'))).toBe("a:\n  - 1\n  - x\n");
    expect(val(T.yamlToJson("a: 1\nb: [x]", 0))).toBe('{"a":1,"b":["x"]}');
  });
  it("derives TypeScript interfaces from JSON, with optional fields and unions", () => {
    const ts = val(T.jsonToTypeScript('{"id":1,"name":"x","tags":["a"],"owner":{"login":"o"},"items":[{"n":1},{"n":2,"extra":true}],"weird-key":null}'));
    expect(ts).toContain("export interface Root {");
    expect(ts).toContain("  tags: string[];");
    expect(ts).toContain("  owner: Owner;");
    expect(ts).toContain("export interface Item {\n  n: number;\n  extra?: boolean;\n}");
    expect(ts).toContain('  "weird-key": null;');
    expect(val(T.jsonToTypeScript("[1,2]"))).toBe("export type Root = number[];");
  });
  it("encodes and decodes Base64 (Unicode, url-safe), URLs and HTML", () => {
    expect(T.base64Encode("héllo ✓")).toBe("aMOpbGxvIOKckw==");
    expect(T.base64Encode("\u00ff\u00fe", true)).toBe("w7_Dvg");
    expect(val(T.base64Decode("aMOpbGxvIOKckw"))).toBe("héllo ✓");
    expect(T.base64Decode("//79").ok).toBe(false); // not UTF-8
    expect(T.urlEncode("a b&c")).toBe("a%20b%26c"); expect(val(T.urlDecode("a+b%26c"))).toBe("a b&c");
    expect(T.htmlEscape(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    expect(T.htmlUnescape("&lt;&#65;&#x42;&amp;&nbsp;&bogus;")).toBe("<AB&\u00a0&bogus;");
  });
  it("decodes a JWT without verifying it and reports expiry", () => {
    const tok = `${T.base64Encode('{"alg":"HS256","typ":"JWT"}', true)}.${T.base64Encode('{"sub":"42","iat":1700000000,"exp":1700003600}', true)}.sig`;
    const d = val(T.decodeJwt(tok, 1_800_000_000_000));
    expect(d.header.alg).toBe("HS256"); expect(d.payload.sub).toBe("42");
    expect(d.expiresAt).toBe("2023-11-14T23:13:20.000Z"); expect(d.expired).toBe(true);
    expect(val(T.decodeJwt(tok, 1_700_000_100_000)).expired).toBe(false);
    expect(T.decodeJwt("a.b").ok).toBe(false);
  });
  it("lists regex matches with groups, and replaces", () => {
    const m = val(T.regexMatches("(?<y>\\d{4})-(\\d{2})", "", "on 2024-05 and 1999-12"));
    expect(m.map((x) => [x.index, x.text, x.named?.y])).toEqual([[3, "2024-05", "2024"], [15, "1999-12", "1999"]]);
    expect(T.regexMatches("(", "", "x").ok).toBe(false);
    expect(val(T.regexReplace("(\\w+)@(\\w+)", "g", "a@b c@d", "$2/$1"))).toBe("b/a d/c");
  });
  it("converts timestamps both ways", () => {
    const now = Date.UTC(2026, 0, 1);
    expect(val(T.parseTime("1700000000", now)).iso).toBe("2023-11-14T22:13:20.000Z");
    expect(val(T.parseTime("1700000000123", now)).unixSeconds).toBe(1700000000);
    expect(val(T.parseTime("2026-01-02T00:00:00Z", now)).relative).toBe("in 1 day");
    expect(T.parseTime("not a date").ok).toBe(false);
  });
  it("parses colours and measures WCAG contrast", () => {
    expect(val(T.parseColor("#0af"))).toEqual({ r: 0, g: 170, b: 255, a: 1 });
    expect(val(T.parseColor("rgb(255 0 0 / 50%)"))).toEqual({ r: 255, g: 0, b: 0, a: 0.5 });
    expect(val(T.parseColor("hsl(120, 100%, 25%)"))).toEqual({ r: 0, g: 128, b: 0, a: 1 });
    expect(T.rgbToHsl({ r: 0, g: 128, b: 0 })).toEqual({ h: 120, s: 100, l: 25 });
    expect(T.toHex({ r: 255, g: 0, b: 0, a: 0.5 })).toBe("#ff000080");
    expect(T.contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBe(21);
    expect(T.contrastRatio({ r: 118, g: 118, b: 118 }, { r: 255, g: 255, b: 255 })).toBe(4.54);
    expect(T.wcagGrade(4.54)).toEqual({ aaNormal: true, aaLarge: true, aaaNormal: false, aaaLarge: true });
    expect(T.parseColor("blue-ish").ok).toBe(false);
  });
  it("converts number bases (big integers), case styles and text stats", () => {
    expect(val(T.convertBase("ff", 16))).toEqual({ bin: "11111111", oct: "377", dec: "255", hex: "ff" });
    expect(val(T.convertBase("18446744073709551616", 10)).hex).toBe("10000000000000000");
    expect(T.convertBase("102", 2).ok).toBe(false);
    expect(T.caseStyles("parseHTTPResponse body")).toMatchObject({ camel: "parseHttpResponseBody", snake: "parse_http_response_body", kebab: "parse-http-response-body", constant: "PARSE_HTTP_RESPONSE_BODY", pascal: "ParseHttpResponseBody" });
    expect(T.textStats("héllo world\nok")).toEqual({ chars: 14, bytes: 15, words: 3, lines: 2 });
  });
  it("parses and rebuilds URLs", () => {
    const u = val(T.parseUrl("https://user@example.com:8080/p/a?q=1&q=2&x=a%20b#h"));
    expect(u).toMatchObject({ protocol: "https:", username: "user", host: "example.com", port: "8080", pathname: "/p/a", hash: "#h" });
    expect(u.params).toEqual([["q", "1"], ["q", "2"], ["x", "a b"]]);
    expect(val(T.buildUrl("https://e.com/s?old=1", [["a", "1 2"], ["", "skip"]]))).toBe("https://e.com/s?a=1+2");
    expect(T.parseUrl("example.com").ok).toBe(false);
  });
  it("computes the next cron runs (UTC, Vixie day rule)", () => {
    const from = Date.UTC(2026, 0, 1, 10, 30); // Thu 2026-01-01 10:30
    expect(val(T.cronNext("*/15 * * * *", 3, from))).toEqual(["2026-01-01T10:45:00.000Z", "2026-01-01T11:00:00.000Z", "2026-01-01T11:15:00.000Z"]);
    expect(val(T.cronNext("0 9 * * mon-fri", 2, from))).toEqual(["2026-01-02T09:00:00.000Z", "2026-01-05T09:00:00.000Z"]);
    expect(val(T.cronNext("@monthly", 1, from))).toEqual(["2026-02-01T00:00:00.000Z"]);
    expect(val(T.cronNext("0 0 13 * 5", 2, from))).toEqual(["2026-01-02T00:00:00.000Z", "2026-01-09T00:00:00.000Z"]); // 13th OR Friday
    expect(T.cronNext("61 * * * *").ok).toBe(false); expect(T.cronNext("* * *").ok).toBe(false);
    expect(T.cronNext("0 0 31 2 *").ok).toBe(false);
  });
  it("makes sortable ULIDs", () => {
    const a = T.ulid(1, () => new Uint8Array(16)); expect(a).toBe("00000000010000000000000000");
    expect(T.ulid(2) > T.ulid(1)).toBe(true); expect(T.ulid()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});

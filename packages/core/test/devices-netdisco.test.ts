import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DNS_TYPE, DnsDecodeError, MDNS_SERVICES, SSDP_ADDR, SSDP_PORT, SSDP_TARGETS, decodeDnsMessage, decodeXmlEntities, encodeDnsQuery,
  isPrivateAddress, mdnsBrowseQuery, mdnsToDevices, parseSsdpMessage, parseUpnpDescription, safeDescriptionUrl, ssdpSearchRequest, upnpToDevice,
  type DnsMessage, type DnsRecord,
} from "../src/hardware/devices/netdisco";

const FIX = path.join(__dirname, "fixtures/devices");
const readJson = (p: string) => JSON.parse(fs.readFileSync(path.join(FIX, p), "utf8"));
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const ssdpReq = (st: string, mx?: number) => (mx === undefined ? ssdpSearchRequest(st) : ssdpSearchRequest(st, mx));

/* ─────────────── SSDP ─────────────── */

describe("SSDP", () => {
  it("builds an exact M-SEARCH request", () => {
    expect(SSDP_ADDR).toBe("239.255.255.250");
    expect(SSDP_PORT).toBe(1900);
    expect(ssdpReq("roku:ecp")).toBe('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: roku:ecp\r\n\r\n');
    expect(ssdpReq("ssdp:all", 9)).toContain("\r\nMX: 5\r\n");
    expect(ssdpReq("ssdp:all", 0)).toContain("\r\nMX: 1\r\n");
    expect(() => ssdpReq("a\r\nX: y")).toThrow();
    expect(() => ssdpReq("")).toThrow();
    expect(SSDP_TARGETS).toEqual([
      "ssdp:all", "upnp:rootdevice", "urn:schemas-upnp-org:device:MediaRenderer:1", "urn:dial-multiscreen-org:service:dial:1", "roku:ecp",
      "urn:samsung.com:device:RemoteControlReceiver:1", "urn:schemas-upnp-org:device:MediaServer:1",
    ]);
    // Our own request parses back as a search with the right headers.
    expect(parseSsdpMessage(ssdpReq("upnp:rootdevice"))).toEqual({ kind: "search", headers: { host: "239.255.255.250:1900", man: '"ssdp:discover"', mx: "2", st: "upnp:rootdevice" } });
  });

  const ssdp = readJson("upnp/ssdp.json") as { name: string; from: string; text: string }[];
  const expected = readJson("upnp/expected.json").ssdp as Record<string, unknown>;
  for (const m of ssdp) {
    it(`parses ${m.name} exactly like Python's http.client`, () => {
      expect(plain(parseSsdpMessage(m.text))).toEqual(expected[m.name]);
    });
  }

  it("ignores folded lines, stops at the blank line, rejects unknown start lines", () => {
    const r = parseSsdpMessage("HTTP/1.1 200 OK\r\nST: roku:ecp\r\n continued-junk\r\nLOCATION: http://192.168.1.2:8060/\r\n\r\nX-After: body\r\n");
    expect(r).toEqual({ kind: "response", status: 200, headers: { st: "roku:ecp", location: "http://192.168.1.2:8060/" } });
    expect(parseSsdpMessage("GET / HTTP/1.1\r\nHost: x\r\n\r\n")).toEqual({ kind: null, headers: {} });
    expect(parseSsdpMessage("")).toEqual({ kind: null, headers: {} });
    expect(parseSsdpMessage("HTTP/1.1 404 Not Found\n\n").status).toBe(404);
    const proto = parseSsdpMessage("NOTIFY * HTTP/1.1\r\n__proto__: x\r\nconstructor: y\r\n\r\n");
    expect(Object.getPrototypeOf(proto.headers)).toBe(Object.prototype);
    expect(proto.headers.__proto__).toBe("x");
    expect(parseSsdpMessage(`HTTP/1.1 200 OK\r\n${"X: 1\r\n".repeat(100000)}`).kind).toBe("response");
  });
});

/* ─────────────── addresses ─────────────── */

describe("isPrivateAddress / safeDescriptionUrl", () => {
  it("classifies addresses", () => {
    for (const ip of ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1", "169.254.10.20", "fd12:3456::1", "fc00::1", "fe80::1", "fe80::1%en0", "FE80::ABCD", "::ffff:192.168.1.5", "febf::1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["127.0.0.1", "0.0.0.0", "8.8.8.8", "172.32.0.1", "172.15.0.1", "192.169.1.1", "100.64.0.1", "224.0.0.251", "255.255.255.255", "::1", "::", "2001:db8::1",
      "fec0::1", "::ffff:8.8.8.8", "::ffff:127.0.0.1", "010.0.0.1", "10.0.0", "10.0.0.1.2", "10.0.0.256", "1:2:3:4:5:6:7:8:9", "fe80:::1", "fe80::1::2", "localhost", "", "0x0a.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("only allows plain http to the responder's own private IP literal", () => {
    expect(safeDescriptionUrl("http://192.168.1.134:8060/", "192.168.1.134")?.href).toBe("http://192.168.1.134:8060/");
    expect(safeDescriptionUrl("http://192.168.1.40:7676/smp_15_", "192.168.1.40")?.port).toBe("7676");
    expect(safeDescriptionUrl("http://[fe80::1]:49152/d.xml", "fe80::1%eth0")?.pathname).toBe("/d.xml");
    expect(safeDescriptionUrl("http://[fd00::0:1]/d.xml", "fd00::1")).not.toBeNull();
    for (const [loc, from] of [
      ["https://192.168.1.2/", "192.168.1.2"], // not http
      ["http://192.168.1.3/", "192.168.1.2"], // another host
      ["http://203.0.113.9/evil.xml", "192.168.1.60"],
      ["http://127.0.0.1:8080/", "127.0.0.1"], // loopback refused
      ["http://8.8.8.8/", "8.8.8.8"], // public
      ["http://router.local/desc.xml", "192.168.1.1"], // names are not IP literals
      ["http://user:pw@192.168.1.2/", "192.168.1.2"],
      ["file:///etc/passwd", "192.168.1.2"],
      ["javascript:alert(1)", "192.168.1.2"],
      ["not a url", "192.168.1.2"],
      [`http://192.168.1.2/${"a".repeat(3000)}`, "192.168.1.2"],
    ] as const) {
      expect(safeDescriptionUrl(loc, from), `${loc} from ${from}`).toBeNull();
    }
    // WHATWG URL normalises numeric host forms; they still have to equal the responder.
    expect(safeDescriptionUrl("http://3232235778/", "192.168.1.2")?.hostname).toBe("192.168.1.2");
    expect(safeDescriptionUrl("http://3232235778/", "192.168.1.3")).toBeNull();
  });
});

/* ─────────────── UPnP descriptions ─────────────── */

describe("UPnP description parsing (cross-checked with xml.etree)", () => {
  const expected = readJson("upnp/expected.json").descriptions as Record<string, unknown>;
  const files = fs.readdirSync(path.join(FIX, "upnp")).filter((f) => f.endsWith(".xml")).sort();
  it("has a Python expectation for every XML fixture", () => {
    expect(files.length).toBeGreaterThanOrEqual(13);
    expect(Object.keys(expected).sort()).toEqual(files);
  });
  for (const f of files) {
    it(`${f} matches xml.etree`, () => {
      const d = parseUpnpDescription(fs.readFileSync(path.join(FIX, "upnp", f), "utf8"));
      expect(d).not.toBeNull();
      expect(plain(d)).toEqual(expected[f]);
    });
  }

  it("decodes entities once, numerically and by name", () => {
    expect(decodeXmlEntities("a &amp;lt; b &lt; c &#65;&#x42;&#x1F600; &bogus; &#0; &#xD800; &#x110000;")).toBe("a &lt; b < c AB😀 &bogus; &#0; &#xD800; &#x110000;");
  });

  it("is tolerant but bounded", () => {
    const ok = (body: string) => `<root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:x:device:Y:1</deviceType>${body}</device></root>`;
    // Undeclared prefixes (real devices ship these) and odd whitespace still parse.
    expect(parseUpnpDescription(ok("<dlna:X_DLNADOC>DMS-1.50</dlna:X_DLNADOC><friendlyName>\n  Box \n</friendlyName>"))).toMatchObject({ friendlyName: "Box", extensions: { X_DLNADOC: "DMS-1.50" } });
    // A DOCTYPE's entities are never expanded (no billion laughs, no external entities).
    const laughs = `<?xml version="1.0"?><!DOCTYPE root [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY x SYSTEM "file:///etc/passwd">]>${ok("<friendlyName>&b;&x;</friendlyName>")}`;
    expect(parseUpnpDescription(laughs)?.friendlyName).toBe("&b;&x;");
    // Attributes with ">" inside quotes do not end the tag.
    expect(parseUpnpDescription(ok(`<x:Cap name="a>b" v='>'/><friendlyName>T</friendlyName>`))?.friendlyName).toBe("T");
    // Truncated documents give what was read; mismatched end tags are ignored.
    expect(parseUpnpDescription(ok("<friendlyName>Half</friendlyName><modelName>Cut").slice(0, -16))?.modelName).toBe("Cut");
    expect(parseUpnpDescription(ok("</bogus><friendlyName>F</friendlyName>"))?.friendlyName).toBe("F");
    // Not a device description.
    expect(parseUpnpDescription("<root><specVersion/></root>")).toBeNull();
    expect(parseUpnpDescription("<root><device><friendlyName>no type</friendlyName></device></root>")).toBeNull();
    expect(parseUpnpDescription("")).toBeNull();
    expect(parseUpnpDescription("not xml at all")).toBeNull();
    expect(parseUpnpDescription(undefined as unknown as string)).toBeNull();
    // Size cap: 256 KB of characters, and of UTF-8 bytes.
    expect(parseUpnpDescription(ok(`<!--${"x".repeat(256 * 1024)}-->`))).toBeNull();
    expect(parseUpnpDescription(ok(`<!--${"€".repeat(100 * 1024)}-->`))).toBeNull();
    expect(parseUpnpDescription(ok(`<!--${"x".repeat(200 * 1024)}-->`))).not.toBeNull();
    // Very deep nesting neither recurses nor hangs.
    const t0 = Date.now();
    expect(parseUpnpDescription(`<root>${"<a>".repeat(80000)}`)).toBeNull();
    expect(parseUpnpDescription(ok(`${"<x>".repeat(60000)}`))?.deviceType).toBe("urn:x:device:Y:1");
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("upnpToDevice", () => {
  const load = (f: string) => parseUpnpDescription(fs.readFileSync(path.join(FIX, "upnp", f), "utf8"))!;
  const table: [string, string, string, Partial<{ st: string; server: string }>?][] = [
    ["roku-ultra.xml", "media-player", "Roku Ultra - YH00AA123456", { st: "roku:ecp" }],
    ["roku-tv.xml", "tv", '55" TCL Roku TV', { st: "roku:ecp" }],
    ["samsung-tv-rcr.xml", "tv", "[TV] Samsung Q80 Series (65)", { st: "urn:samsung.com:device:RemoteControlReceiver:1", server: "SHP, UPnP/1.0, Samsung UPnP SDK/1.0" }],
    ["lg-webos-tv.xml", "tv", "[LG] webOS TV OLED55C1AUB"],
    ["chromecast-dial.xml", "media-player", "Living Room TV", { st: "urn:dial-multiscreen-org:service:dial:1" }],
    ["sonos-one.xml", "speaker", "Kitchen (Sonos One)"],
    ["denon-avr-x1600h.xml", "speaker", "Denon AVR-X1600H"],
    ["synology-dms.xml", "storage", "DiskStation"],
    ["hp-printer.xml", "printer", "HP LaserJet Pro M404n [A1B2C3]"],
    ["async-upnp-client-igd.xml", "network", "Dummy Router"],
    ["async-upnp-client-dmr.xml", "other", "Dummy TV"],
    ["async-upnp-client-dms.xml", "other", "Dummy server"],
    ["edge-prefixed-cdata.xml", "other", 'Den <Projector> & "Sound"'],
  ];
  for (const [f, kind, name, extra] of table) {
    it(`${f} → ${kind}`, () => {
      const d = upnpToDevice(load(f), { address: "192.168.1.9", location: "http://192.168.1.9:8060/", ...extra });
      expect(d.kind).toBe(kind);
      expect(d.name).toBe(name);
      expect(d.transport).toBe("network");
      expect(d.via).toEqual(["ssdp"]);
      expect(d.details?.address).toBe("192.168.1.9");
      expect(d.details?.deviceType).toBe(load(f).deviceType);
      expect(d.reasons?.length).toBeGreaterThanOrEqual(2);
    });
  }
  it("fills id, vendor, model, serial and server details", () => {
    const d = upnpToDevice(load("samsung-tv-rcr.xml"), { address: "192.168.1.40", server: "SHP, UPnP/1.0, Samsung UPnP SDK/1.0", st: "urn:samsung.com:device:RemoteControlReceiver:1" });
    expect(d).toMatchObject({
      id: "net:uuid:2b6c4f3e-0a1b-4c2d-9e8f-7a6b5c4d3e2f", vendor: "Samsung Electronics", serial: "20090804RCR",
      details: { model: "QN65Q80TAFXZA 1.0", server: "SHP, UPnP/1.0, Samsung UPnP SDK/1.0", manufacturer: "Samsung Electronics" },
    });
    // No UDN → the address is the identity.
    const bare = parseUpnpDescription("<root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><manufacturer>Hisense</manufacturer></device></root>")!;
    expect(upnpToDevice(bare, { address: "192.168.1.77" })).toMatchObject({ id: "net:192.168.1.77", kind: "tv", name: "Hisense" });
    // DIAL from a TV maker is a TV; network text is cleaned of control characters.
    const dial = parseUpnpDescription("<root><device><deviceType>urn:dial-multiscreen-org:device:dial:1</deviceType><friendlyName>Den\u0007‮TV</friendlyName><manufacturer>Sony Corporation</manufacturer></device></root>")!;
    expect(upnpToDevice(dial, { address: "192.168.1.78" })).toMatchObject({ kind: "tv", name: "Den TV" });
    // A Philips Hue bridge (Basic device) is not a TV just because Philips makes TVs.
    const hue = parseUpnpDescription("<root><device><deviceType>urn:schemas-upnp-org:device:Basic:1</deviceType><manufacturer>Signify</manufacturer><modelName>Philips hue bridge 2015</modelName></device></root>")!;
    expect(upnpToDevice(hue, { address: "192.168.1.79" }).kind).toBe("other");
  });

  it("end to end: SSDP answer → safe description URL → description → device", () => {
    const ssdp = readJson("upnp/ssdp.json") as { name: string; from: string; text: string }[];
    const roku = ssdp.find((m) => m.name === "roku-ecp-response")!;
    const h = parseSsdpMessage(roku.text).headers;
    expect(safeDescriptionUrl(h.location!, roku.from)?.href).toBe("http://192.168.1.134:8060/");
    const dev = upnpToDevice(load("roku-ultra.xml"), { address: roku.from, location: h.location, st: h.st, server: h.server });
    expect(dev).toMatchObject({ kind: "media-player", details: { searchTarget: "roku:ecp", location: "http://192.168.1.134:8060/" } });
    const evil = ssdp.find((m) => m.name === "mixed-case-duplicate-headers")!;
    expect(parseSsdpMessage(evil.text).headers.location).toBe("http://192.168.1.60:49152/description.xml");
  });
});

/* ─────────────── DNS / mDNS ─────────────── */

interface PyRecord { name: string; type: number; class: number; cache_flush: boolean; ttl: number; data: Record<string, unknown> & { kind: string } }
const mdnsExpected = readJson("mdns/expected.json") as {
  dnslib: string;
  packets: { name: string; from: string; hex: string; dnslib: { header: Record<string, unknown>; questions: unknown[]; answers: PyRecord[]; authorities: PyRecord[]; additionals: PyRecord[] } }[];
  malformed: { name: string; hex: string; dnslib: "accepted" | "rejected" }[];
  queries: { label: string; id: number; hex: string; dnslib: { id: number; qr: boolean; rd: boolean; questions: { name: string; type: number; class: number; unicastResponse: boolean }[] } }[];
};

/** Our record in the fixture's (dnslib-derived) shape. */
function asPy(r: DnsRecord, want: PyRecord): PyRecord {
  const d = r.data;
  let data: PyRecord["data"];
  switch (d.kind) {
    case "A": data = { kind: "A", address: d.address }; break;
    case "AAAA": data = { kind: "AAAA", address: d.address, dnslib: want.data.dnslib }; break;
    case "PTR": data = { kind: "PTR", target: d.target }; break;
    case "SRV": data = { kind: "SRV", priority: d.priority, weight: d.weight, port: d.port, target: d.target }; break;
    case "TXT": data = { kind: "TXT", strings_hex: d.strings.map(toHex), txt: d.txt }; break;
    default: data = { kind: "raw", dnslib: want.data.dnslib, ...(want.data.raw_hex !== undefined ? { raw_hex: toHex(d.bytes) } : {}) };
  }
  return { name: r.name, type: r.type, class: r.class, cache_flush: r.cacheFlush, ttl: r.ttl, data };
}

describe("DNS decoding (cross-checked with dnslib)", () => {
  it(`fixtures were generated with dnslib ${mdnsExpected.dnslib}`, () => {
    expect(mdnsExpected.dnslib).toBe("0.9.26");
    expect(mdnsExpected.packets.length).toBeGreaterThanOrEqual(10);
  });
  for (const p of mdnsExpected.packets) {
    it(`${p.name} decodes exactly like dnslib`, () => {
      const m = decodeDnsMessage(fromHex(p.hex));
      const { header, questions } = p.dnslib;
      expect(plain(m.header)).toEqual(header);
      expect(plain(m.questions)).toEqual(questions);
      for (const sec of ["answers", "authorities", "additionals"] as const) {
        const want = p.dnslib[sec];
        expect(m[sec].length).toBe(want.length);
        m[sec].forEach((r, i) => expect(plain(asPy(r, want[i]!))).toEqual(want[i]));
      }
    });
  }
  it("exercises name compression (dnslib compresses) and the cache-flush bit", () => {
    const cc = mdnsExpected.packets.find((p) => p.name === "chromecast")!;
    expect(cc.hex).toContain("c00c"); // pointer back to the first name
    const m = decodeDnsMessage(fromHex(cc.hex));
    expect(m.additionals.every((r) => r.cacheFlush && r.class === 1)).toBe(true);
    expect(m.answers[0]!.cacheFlush).toBe(false);
  });
  it("binary-safe TXT: raw strings kept, keys lowercased, first duplicate wins, bare keys are true", () => {
    const edge = decodeDnsMessage(fromHex(mdnsExpected.packets.find((p) => p.name === "edge")!.hex));
    const t = edge.answers[0]!.data;
    expect(t.kind).toBe("TXT");
    if (t.kind !== "TXT") return;
    expect(Array.from(t.strings[5]!)).toEqual([0x62, 0x69, 0x6e, 0x3d, 0xff, 0xfe, 0x00, 0x01]);
    expect(t.txt).toEqual({ key: "Value", flag: true, empty: "", bin: "��\u0000\u0001", upper: "Case" });
    expect(edge.answers[0]!.name).toBe("My\\.Printer._http._tcp.local");
  });

  for (const b of mdnsExpected.malformed) {
    it(`malformed ${b.name} throws DnsDecodeError (dnslib: ${b.dnslib})`, () => {
      let err: unknown;
      try { decodeDnsMessage(fromHex(b.hex)); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(DnsDecodeError);
      expect((err as DnsDecodeError).offset).toBeGreaterThanOrEqual(0);
    });
  }
  it("rejects oversized and non-byte input, and never throws anything else on mutated packets", () => {
    expect(() => decodeDnsMessage(new Uint8Array(70000))).toThrow(DnsDecodeError);
    expect(() => decodeDnsMessage([1, 2, 3] as unknown as Uint8Array)).toThrow(DnsDecodeError);
    let seed = 0x9e3779b9;
    const rnd = () => ((seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 2 ** 32);
    let decoded = 0, rejected = 0;
    for (let i = 0; i < 3000; i++) {
      const src = fromHex(mdnsExpected.packets[i % mdnsExpected.packets.length]!.hex);
      const b = src.slice(0, Math.max(0, Math.floor(src.length * (rnd() < 0.3 ? rnd() : 1))));
      const flips = 1 + Math.floor(rnd() * 4);
      for (let k = 0; k < flips && b.length; k++) b[Math.floor(rnd() * b.length)] = rnd() < 0.5 ? 0xc0 | Math.floor(rnd() * 64) : Math.floor(rnd() * 256);
      try { decodeDnsMessage(b); decoded++; } catch (e) { expect(e).toBeInstanceOf(DnsDecodeError); rejected++; }
    }
    expect(decoded + rejected).toBe(3000);
    expect(rejected).toBeGreaterThan(100);
  });
});

describe("DNS query encoding (decoded by dnslib)", () => {
  for (const q of mdnsExpected.queries) {
    it(`${q.label}`, () => {
      expect(q.dnslib.qr).toBe(false);
      expect(q.dnslib.id).toBe(q.id);
      if (q.label.startsWith("browse all")) {
        expect(toHex(mdnsBrowseQuery(true))).toBe(q.hex);
        expect(q.dnslib.questions.map((x) => x.name)).toEqual(MDNS_SERVICES.map((s) => `${s.service}.local`));
        expect(q.dnslib.questions.every((x) => x.type === DNS_TYPE.PTR && x.unicastResponse && x.class === 1)).toBe(true);
        return;
      }
      const spec = readJson("mdns/queries.json").find((x: { label: string }) => x.label === q.label) as { questions: { name: string; type: number; unicastResponse?: boolean }[] };
      expect(toHex(encodeDnsQuery(spec.questions, q.id))).toBe(q.hex);
      expect(q.dnslib.questions).toEqual(spec.questions.map((s) => ({ name: s.name.replace(/\.$/, ""), type: s.type, class: 1, unicastResponse: !!s.unicastResponse })));
      // And our decoder agrees with dnslib on our own bytes.
      expect(plain(decodeDnsMessage(fromHex(q.hex)).questions)).toEqual(q.dnslib.questions);
    });
  }
  it("refuses names DNS cannot carry", () => {
    expect(() => encodeDnsQuery([{ name: `${"a".repeat(64)}.local`, type: 12 }])).toThrow(/63/);
    expect(() => encodeDnsQuery([{ name: Array(9).fill("a".repeat(40)).join("."), type: 12 }])).toThrow(/255/);
    expect(() => encodeDnsQuery([{ name: "x.local", type: 70000 }])).toThrow();
    expect(toHex(encodeDnsQuery([{ name: ".", type: 1 }]))).toBe("000000000001000000000000" + "00" + "00010001");
  });
});

describe("mdnsToDevices", () => {
  const packet = (name: string) => {
    const p = mdnsExpected.packets.find((x) => x.name === name)!;
    return { from: p.from, msg: decodeDnsMessage(fromHex(p.hex)) as DnsMessage };
  };
  const all = mdnsExpected.packets.filter((p) => p.name !== "goodbye").map((p) => packet(p.name));
  const devices = mdnsToDevices(all);
  const byId = Object.fromEntries(devices.map((d) => [d.id, d]));

  it("produces one device per physical host", () => {
    expect(devices.map((d) => d.id)).toEqual([
      "net:mdns:3f1c2b7a-9d0e-4c5f-8a6b-1c2d3e4f5a6b.local",
      "net:mdns:6b1e0c2a-1111-2222-3333-444455556666.local",
      "net:mdns:android-2.local",
      "net:mdns:eve-energy-1a2b.local",
      "net:mdns:hpa1b2c3.local",
      "net:mdns:janes-macbook-pro.local",
      "net:mdns:living-room.local",
      "net:mdns:my\\.printer._http._tcp.local",
      "net:mdns:sonos-48a6b8c0ffee.local",
    ]);
    for (const d of devices) {
      expect(d.transport).toBe("network");
      expect(d.via).toEqual(["mdns"]);
      expect(d.reasons?.length).toBeGreaterThan(0);
    }
  });

  it("names and classifies each device", () => {
    const summary = Object.fromEntries(devices.map((d) => [d.id.replace("net:mdns:", ""), [d.kind, d.name, d.vendor ?? null]]));
    expect(summary).toEqual({
      "3f1c2b7a-9d0e-4c5f-8a6b-1c2d3e4f5a6b.local": ["media-player", "Living Room TV", "Google"],
      "6b1e0c2a-1111-2222-3333-444455556666.local": ["tv", "Bedroom TV", null],
      "android-2.local": ["phone", "Android device (wireless debugging)", null],
      "eve-energy-1a2b.local": ["other", "Eve Energy 1A2B", null],
      "hpa1b2c3.local": ["printer", "HP LaserJet Pro M404n [A1B2C3]", "HP"],
      "janes-macbook-pro.local": ["other", "Jane’s MacBook Pro", "Apple"],
      "living-room.local": ["media-player", "Living Room", "Apple"],
      "my\\.printer._http._tcp.local": ["other", "My.Printer", null],
      "sonos-48a6b8c0ffee.local": ["speaker", "Kitchen", "Sonos"],
    });
  });

  it("joins PTR → SRV → TXT → A/AAAA into details", () => {
    expect(byId["net:mdns:3f1c2b7a-9d0e-4c5f-8a6b-1c2d3e4f5a6b.local"]).toMatchObject({
      modes: ["Google Cast"], details: { address: "192.168.1.50", port: "8009", model: "Chromecast Ultra", castId: "3f1c2b7a9d0e4c5f8a6b1c2d3e4f5a6b" },
    });
    expect(byId["net:mdns:living-room.local"]).toMatchObject({
      modes: ["AirPlay", "Apple device", "AirPlay audio (RAOP)"],
      details: { address: "192.168.1.60", addresses: "192.168.1.60, fe80::1c2b:3cff:fe4d:5e6f, fd12:3456:789a:1::60", model: "AppleTV11,1", port: "7000" },
    });
    expect(byId["net:mdns:6b1e0c2a-1111-2222-3333-444455556666.local"]).toMatchObject({
      modes: ["Android TV Remote", "Google Cast"], details: { host: "6b1e0c2a-1111-2222-3333-444455556666.local, Android.local", model: "BRAVIA 4K VH2" },
    });
    expect(byId["net:mdns:eve-energy-1a2b.local"]?.details).toMatchObject({ address: "fd00::2a0:c9ff:fe12:3456", model: "Eve Energy 20EBO8301" }); // AAAA only, ULA preferred over link-local
    expect(byId["net:mdns:hpa1b2c3.local"]).toMatchObject({ modes: ["IPP printer", "Scanner (eSCL)"], details: { model: "HP LaserJet Pro M404n", uuid: "564e4333-4830-3938-3735-a0b1c2d3e4f5", port: "631" } });
    expect(byId["net:mdns:janes-macbook-pro.local"]).toMatchObject({ modes: ["Apple device", "Device info", "SMB file sharing"], details: { model: "MacBookPro18,3" } });
    expect(byId["net:mdns:android-2.local"]?.details).toMatchObject({ adbService: "adb-R58N12ABCDE-Xy1Z2a", port: "37145" });
    expect(byId["net:mdns:my\\.printer._http._tcp.local"]?.details?.address).toBe("192.168.1.110"); // no SRV/A: the responder address
  });

  it("ignores queries' known answers and honours goodbyes (TTL 0)", () => {
    expect(mdnsToDevices([packet("query_known_answer")])).toEqual([]);
    expect(mdnsToDevices([packet("chromecast")]).map((d) => d.name)).toEqual(["Living Room TV"]);
    expect(mdnsToDevices([packet("chromecast"), packet("goodbye")])).toEqual([]);
    expect(mdnsToDevices([packet("goodbye"), packet("chromecast")]).length).toBe(1);
    expect(mdnsToDevices([])).toEqual([]);
  });

  it("classifies by service table and model hints", () => {
    const enc = (records: { name: string; type: number; data: DnsRecord["data"] }[]): DnsMessage => ({
      header: { id: 0, qr: true, opcode: 0, aa: true, tc: false, rd: false, ra: false, rcode: 0, qdcount: 0, ancount: records.length, nscount: 0, arcount: 0 },
      questions: [], authorities: [], additionals: [],
      answers: records.map((r) => ({ ...r, class: 1, cacheFlush: false, ttl: 120 })),
    });
    const txt = (kv: Record<string, string>) => ({ kind: "TXT" as const, strings: [], txt: kv });
    const one = (svc: string, label: string, kv: Record<string, string> = {}) =>
      mdnsToDevices([{ from: "192.168.1.200", msg: enc([
        { name: `${svc}.local`, type: 12, data: { kind: "PTR", target: `${label}.${svc}.local` } },
        { name: `${label}.${svc}.local`, type: 33, data: { kind: "SRV", priority: 0, weight: 0, port: 1, target: "h.local" } },
        { name: `${label}.${svc}.local`, type: 16, data: txt(kv) },
      ]) }])[0]!;
    expect(one("_airplay._tcp", "Lounge", { model: "AudioAccessory5,1" }).kind).toBe("speaker");
    expect(one("_airplay._tcp", "Samsung Q80", { manufacturer: "Samsung", model: "QN65Q80T" }).kind).toBe("tv");
    expect(one("_airplay._tcp", "Office", { model: "Mac14,2" }).kind).toBe("other");
    expect(one("_googlecast._tcp", "Nest-Mini-1", { md: "Google Nest Mini", fn: "Kitchen speaker" })).toMatchObject({ kind: "speaker", name: "Kitchen speaker" });
    expect(one("_googlecast._tcp", "TCL-1", { md: "TCL Android TV", fn: "TV" }).kind).toBe("tv");
    expect(one("_amzn-wplay._tcp", "amzn\\.dmgr:ABC", { n: "Fire TV Stick" })).toMatchObject({ kind: "media-player", vendor: "Amazon", name: "Fire TV Stick" });
    expect(one("_apple-mobdev2._tcp", "a1:b2:c3:d4:e5:f6@fe80::1").kind).toBe("phone");
    expect(one("_raop._tcp", "001122334455@Bedroom Speaker")).toMatchObject({ kind: "speaker", name: "Bedroom Speaker" });
    expect(one("_ipps._tcp", "Brother MFC", { ty: "Brother MFC-L2710DW" })).toMatchObject({ kind: "printer", details: { model: "Brother MFC-L2710DW" } });
    expect(one("_smb._tcp", "NAS").kind).toBe("storage");
    expect(one("_unknown-thing._tcp", "x")).toBeUndefined(); // only services in MDNS_SERVICES become devices
    expect(MDNS_SERVICES.map((s) => s.service)).toEqual(expect.arrayContaining([
      "_googlecast._tcp", "_airplay._tcp", "_raop._tcp", "_androidtvremote2._tcp", "_amzn-wplay._tcp", "_spotify-connect._tcp", "_sonos._tcp", "_ipp._tcp", "_ipps._tcp",
      "_printer._tcp", "_pdl-datastream._tcp", "_scanner._tcp", "_uscan._tcp", "_hap._tcp", "_companion-link._tcp", "_apple-mobdev2._tcp", "_adb-tls-connect._tcp",
      "_adb-tls-pairing._tcp", "_smb._tcp", "_afpovertcp._tcp", "_http._tcp", "_device-info._tcp",
    ]));
  });
});

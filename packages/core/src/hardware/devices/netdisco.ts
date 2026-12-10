/**
 * Network discovery parsing for connected-hardware sensing: SSDP/UPnP (TVs, streamers, speakers, printers, routers, NAS)
 * and mDNS/DNS-SD (RFC 6762/6763: Chromecast, AirPlay, printers, Android wireless debugging, HomeKit…).
 *
 * Pure and isomorphic: no sockets, no `node:` imports, no DOM. The desktop engine owns the UDP sockets and the HTTP
 * fetch of UPnP descriptions (only for URLs `safeDescriptionUrl` accepts); everything here turns bytes/text into
 * `SensedDevice`s. All input is untrusted LAN traffic, so every parser is bounded (sizes, depths, pointer jumps).
 */
import type { DeviceKind, SensedDevice } from "./types";

/* ───────────────────────────── shared helpers ───────────────────────────── */

/** Network-supplied text for display: control characters removed, whitespace collapsed, length capped. */
function clean(s: string | undefined, max = 120): string {
  if (!s) return "";
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Own-property record from entries (a key such as "__proto__" stays a plain key). */
const record = <V>(entries: Iterable<readonly [string, V]>): Record<string, V> => Object.fromEntries(entries) as Record<string, V>;

function setDetail(d: Record<string, string>, k: string, v: string | undefined, max = 200) {
  const c = clean(v, max);
  if (c) d[k] = c;
}

/** Brands whose UPnP/DIAL/Cast endpoints are (almost always) television sets. */
const TV_BRAND_RE = /\b(samsung|lg|lge|lg electronics|sony|bravia|tcl|hisense|vizio|philips|panasonic|viera|sharp|aquos|toshiba|regza|roku tv)\b/i;

/* ───────────────────────────── IP addresses ───────────────────────────── */

function parseIpv4(s: string): number[] | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return null; // no leading zeros (octal ambiguity), decimal only
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** Eight 16-bit words, or null. Accepts "::" compression, an embedded dotted quad and a "%zone" suffix. */
function parseIpv6(input: string): number[] | null {
  let s = input;
  const pct = s.indexOf("%");
  if (pct >= 0) {
    if (!/^[A-Za-z0-9_.-]{1,32}$/.test(s.slice(pct + 1))) return null;
    s = s.slice(0, pct);
  }
  if (!s || s.length > 45 || !/^[0-9A-Fa-f:.]+$/.test(s)) return null;
  if (s.includes(".")) {
    // Embedded dotted quad (e.g. ::ffff:192.168.1.2): rewrite it as two hex groups.
    const lastColon = s.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = parseIpv4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  for (const g of [...head, ...rest]) if (!/^[0-9A-Fa-f]{1,4}$/.test(g)) return null;
  const total = head.length + rest.length;
  if (halves.length === 1 ? total !== 8 : total > 7) return null;
  const zeros = halves.length === 2 ? 8 - total : 0;
  return [...head.map((g) => parseInt(g, 16)), ...Array<number>(zeros).fill(0), ...rest.map((g) => parseInt(g, 16))];
}

/** RFC 5952 text for eight 16-bit words (lowercase, longest run of ≥2 zero words compressed, leftmost on ties). */
export function formatIpv6(words: readonly number[]): string {
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (words[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && words[j] === 0) j++;
    if (j - i > bestLen) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = words.map((w) => w.toString(16));
  if (bestLen < 2) return hex.join(":");
  return `${hex.slice(0, best).join(":")}::${hex.slice(best + bestLen).join(":")}`;
}

/**
 * True for addresses a LAN device may legitimately answer from: IPv4 RFC 1918 (10/8, 172.16/12, 192.168/16) and
 * link-local 169.254/16; IPv6 unique-local fc00::/7 and link-local fe80::/10 (also IPv4-mapped private addresses).
 * Loopback, unspecified, public, multicast and malformed addresses are false — loopback is deliberately refused so a
 * spoofed SSDP LOCATION can never make the engine fetch from the user's own machine.
 */
export function isPrivateAddress(ip: string): boolean {
  const v4 = parseIpv4(ip);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  const w = parseIpv6(ip);
  if (!w) return false;
  if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
    return isPrivateAddress(`${w[6]! >> 8}.${w[6]! & 255}.${w[7]! >> 8}.${w[7]! & 255}`);
  }
  return (w[0]! & 0xfe00) === 0xfc00 || (w[0]! & 0xffc0) === 0xfe80;
}

/** Canonical comparison form of an IP literal (zone dropped), or null. */
function canonicalIp(ip: string): string | null {
  const bare = ip.startsWith("[") && ip.endsWith("]") ? ip.slice(1, -1) : ip;
  const v4 = parseIpv4(bare);
  if (v4) return v4.join(".");
  const w = parseIpv6(bare);
  return w ? formatIpv6(w) : null;
}

/**
 * The only UPnP description URLs the engine may fetch: plain `http:`, no credentials, host an IP literal equal to the
 * address the SSDP answer came from, and that address private (see `isPrivateAddress`). Any port and path. Otherwise null.
 */
export function safeDescriptionUrl(location: string, responder: string): URL | null {
  if (typeof location !== "string" || location.length > 2048) return null;
  let url: URL;
  try { url = new URL(location.trim()); } catch { return null; }
  if (url.protocol !== "http:" || url.username || url.password) return null;
  const host = canonicalIp(url.hostname);
  const from = canonicalIp(responder);
  if (!host || !from || host !== from) return null;
  if (!isPrivateAddress(responder)) return null;
  return url;
}

/* ───────────────────────────── SSDP ───────────────────────────── */

export const SSDP_ADDR = "239.255.255.250";
export const SSDP_PORT = 1900;
/** Search targets the engine sends (one M-SEARCH each). */
export const SSDP_TARGETS: readonly string[] = [
  "ssdp:all",
  "upnp:rootdevice",
  "urn:schemas-upnp-org:device:MediaRenderer:1",
  "urn:dial-multiscreen-org:service:dial:1",
  "roku:ecp",
  "urn:samsung.com:device:RemoteControlReceiver:1",
  "urn:schemas-upnp-org:device:MediaServer:1",
];

/** An M-SEARCH request (UDA 1.1 §1.3.2): CRLF line endings and the terminating blank line. MX is clamped to 1…5. */
export function ssdpSearchRequest(st: string, mx = 2): string {
  if (!st || /[\r\n]/.test(st) || st.length > 256) throw new Error("invalid SSDP search target");
  const m = Math.min(5, Math.max(1, Math.floor(Number.isFinite(mx) ? mx : 2)));
  return ["M-SEARCH * HTTP/1.1", `HOST: ${SSDP_ADDR}:${SSDP_PORT}`, 'MAN: "ssdp:discover"', `MX: ${m}`, `ST: ${st}`, "", ""].join("\r\n");
}

export interface SsdpMessage {
  kind: "response" | "notify" | "search" | null;
  status?: number;
  /** Lowercased header names → trimmed values (first occurrence wins). */
  headers: Record<string, string>;
}

const SSDP_MAX = 16 * 1024;

/** Parse one SSDP datagram (search response, NOTIFY or M-SEARCH). Unrecognised start lines give `{ kind: null, headers: {} }`. */
export function parseSsdpMessage(text: string): SsdpMessage {
  if (typeof text !== "string") return { kind: null, headers: {} };
  const lines = text.slice(0, SSDP_MAX).split(/\r?\n/);
  const start = (lines[0] ?? "").trim();
  let kind: SsdpMessage["kind"] = null;
  let status: number | undefined;
  const m = /^HTTP\/1\.[01]\s+(\d{3})(?:\s.*)?$/i.exec(start);
  if (m) { kind = "response"; status = Number(m[1]); }
  else if (/^NOTIFY\s+\*\s+HTTP\/1\.[01]$/i.test(start)) kind = "notify";
  else if (/^M-SEARCH\s+\*\s+HTTP\/1\.[01]$/i.test(start)) kind = "search";
  if (!kind) return { kind: null, headers: {} };
  const seen = new Map<string, string>();
  for (let i = 1; i < lines.length && seen.size < 64; i++) {
    const line = lines[i]!;
    if (line.trim() === "") break; // end of headers
    if (/^[ \t]/.test(line)) continue; // obsolete line folding: ignored rather than glued onto the previous value
    const c = line.indexOf(":");
    if (c <= 0) continue;
    const name = line.slice(0, c).trim().toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,64}$/.test(name)) continue;
    if (!seen.has(name)) seen.set(name, line.slice(c + 1).trim().slice(0, 1024));
  }
  const out: SsdpMessage = { kind, headers: record(seen) };
  if (status !== undefined) out.status = status;
  return out;
}

/* ───────────────────────────── minimal XML (UPnP descriptions) ───────────────────────────── */

interface XNode { name: string; children: XNode[]; text: string }

const XML_MAX_BYTES = 256 * 1024;
const XML_MAX_DEPTH = 48;
const XML_MAX_ELEMENTS = 20000;

/** Decode the five predefined XML entities and numeric character references in one pass (no double decoding). */
export function decodeXmlEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (whole, ent: string) => {
    if (ent[0] === "#") {
      const cp = ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return whole;
      return String.fromCodePoint(cp);
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[ent] ?? whole;
  });
}

/** Tolerant, bounded XML → element tree (local names, attributes ignored, CDATA kept, DOCTYPE skipped and never expanded). */
function parseXmlTree(xml: string): XNode | null {
  const doc: XNode = { name: "#document", children: [], text: "" };
  const stack: XNode[] = [doc];
  let skipDepth = 0; // elements open beyond XML_MAX_DEPTH (not attached)
  let count = 0;
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    const top = stack[stack.length - 1]!;
    if (lt !== i) {
      const end = lt < 0 ? n : lt;
      if (!skipDepth && stack.length > 1) top.text += decodeXmlEntities(xml.slice(i, end));
      i = end;
      continue;
    }
    if (xml.startsWith("<!--", i)) {
      const e = xml.indexOf("-->", i + 4);
      if (e < 0) break;
      i = e + 3;
    } else if (xml.startsWith("<![CDATA[", i)) {
      const e = xml.indexOf("]]>", i + 9);
      const body = xml.slice(i + 9, e < 0 ? n : e);
      if (!skipDepth && stack.length > 1) top.text += body;
      i = e < 0 ? n : e + 3;
    } else if (xml.startsWith("<?", i)) {
      const e = xml.indexOf("?>", i + 2);
      if (e < 0) break;
      i = e + 2;
    } else if (xml.startsWith("<!", i)) {
      // DOCTYPE (with an optional internal subset) or another declaration: skipped; entities it declares are never expanded.
      const gt = xml.indexOf(">", i);
      const br = xml.indexOf("[", i);
      if (br >= 0 && (gt < 0 || br < gt)) {
        const m = /\]\s*>/g;
        m.lastIndex = br;
        const r = m.exec(xml);
        if (!r) break;
        i = r.index + r[0].length;
      } else {
        if (gt < 0) break;
        i = gt + 1;
      }
    } else if (xml[i + 1] === "/") {
      const e = xml.indexOf(">", i);
      if (e < 0) break;
      const name = localName(xml.slice(i + 2, e).trim());
      i = e + 1;
      if (skipDepth) { skipDepth--; continue; }
      // Pop to the matching open element; an end tag with no open match is ignored.
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k]!.name === name) { stack.length = k; break; }
      }
    } else {
      // Start tag: find its end, honouring quoted attribute values.
      let j = i + 1, quote = "";
      for (; j < n; j++) {
        const ch = xml[j]!;
        if (quote) { if (ch === quote) quote = ""; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === ">") break;
      }
      if (j >= n) break;
      const inner = xml.slice(i + 1, j);
      i = j + 1;
      const nm = /^[^\s/>]+/.exec(inner);
      if (!nm) continue;
      const selfClosing = inner.endsWith("/");
      if (skipDepth || stack.length > XML_MAX_DEPTH || count >= XML_MAX_ELEMENTS) {
        if (!selfClosing) skipDepth++;
        continue;
      }
      const el: XNode = { name: localName(nm[0]), children: [], text: "" };
      count++;
      top.children.push(el);
      if (!selfClosing) stack.push(el);
    }
  }
  return doc.children[0] ?? null;
}

const localName = (q: string) => q.slice(q.lastIndexOf(":") + 1);
const kid = (el: XNode | undefined, name: string): XNode | undefined => {
  if (!el) return undefined;
  const lower = name.toLowerCase();
  return el.children.find((c) => c.name === name) ?? el.children.find((c) => c.name.toLowerCase() === lower);
};
const kids = (el: XNode | undefined, name: string): XNode[] => (el ? el.children.filter((c) => c.name.toLowerCase() === name.toLowerCase()) : []);
const textOf = (el: XNode | undefined) => (el ? el.text.trim() : "");

export interface UpnpDeviceInfo {
  deviceType: string;
  friendlyName?: string;
  manufacturer?: string;
  manufacturerURL?: string;
  modelName?: string;
  modelNumber?: string;
  modelDescription?: string;
  serialNumber?: string;
  UDN?: string;
  presentationURL?: string;
  serviceTypes: string[];
}

export interface UpnpDevice extends UpnpDeviceInfo {
  /** Embedded devices (deviceList), flattened depth-first, at most 4 levels and 32 devices. */
  embedded: UpnpDeviceInfo[];
  URLBase?: string;
  /** Vendor-extension leaf elements of the root device (e.g. "X_DLNADOC", "ProductCap"), local name → text. */
  extensions: Record<string, string>;
}

const UPNP_FIELDS = ["friendlyName", "manufacturer", "manufacturerURL", "modelName", "modelNumber", "modelDescription", "serialNumber", "UDN", "presentationURL"] as const;
const STANDARD_DEVICE_CHILDREN = new Set(["devicetype", "upc", "modelurl", "iconlist", "servicelist", "devicelist", ...UPNP_FIELDS.map((f) => f.toLowerCase())]);

function deviceInfo(dev: XNode): UpnpDeviceInfo {
  const info: UpnpDeviceInfo = { deviceType: textOf(kid(dev, "deviceType")), serviceTypes: [] };
  for (const f of UPNP_FIELDS) {
    const v = textOf(kid(dev, f));
    if (v) info[f] = v;
  }
  for (const s of kids(kid(dev, "serviceList"), "service")) {
    const t = textOf(kid(s, "serviceType"));
    if (t && !info.serviceTypes.includes(t) && info.serviceTypes.length < 64) info.serviceTypes.push(t);
  }
  return info;
}

/** Parse a UPnP device description (UDA 1.x/2.0). Null for documents over 256 KB or without a root device. */
export function parseUpnpDescription(xml: string): UpnpDevice | null {
  if (typeof xml !== "string" || xml.length > XML_MAX_BYTES) return null;
  if (xml.length * 3 > XML_MAX_BYTES && new TextEncoder().encode(xml).length > XML_MAX_BYTES) return null;
  const root = parseXmlTree(xml);
  if (!root) return null;
  const dev = root.name.toLowerCase() === "device" ? root : kid(root, "device");
  if (!dev) return null;
  const top = deviceInfo(dev);
  if (!top.deviceType) return null;
  const embedded: UpnpDeviceInfo[] = [];
  const walk = (d: XNode, depth: number) => {
    if (depth > 4) return;
    for (const child of kids(kid(d, "deviceList"), "device")) {
      if (embedded.length >= 32) return;
      embedded.push(deviceInfo(child));
      walk(child, depth + 1);
    }
  };
  walk(dev, 1);
  const ext = new Map<string, string>();
  for (const c of dev.children) {
    if (STANDARD_DEVICE_CHILDREN.has(c.name.toLowerCase()) || c.children.length || ext.has(c.name) || ext.size >= 32) continue;
    const v = c.text.trim();
    if (v) ext.set(c.name, v.slice(0, 512));
  }
  const out: UpnpDevice = { ...top, embedded, extensions: record(ext) };
  const base = textOf(kid(root, "URLBase"));
  if (base) out.URLBase = base;
  return out;
}

/** Classify a parsed UPnP description (plus what the SSDP answer said) into a `SensedDevice`. */
export function upnpToDevice(d: UpnpDevice, from: { address: string; location?: string; st?: string; server?: string }): SensedDevice {
  const all = [d, ...d.embedded];
  const types = all.map((x) => x.deviceType.toLowerCase());
  const services = all.flatMap((x) => x.serviceTypes.map((s) => s.toLowerCase()));
  const st = (from.st ?? "").toLowerCase();
  const brandText = all.flatMap((x) => [x.manufacturer, x.modelName, x.modelDescription, x.friendlyName]).filter(Boolean).join(" | ") + (from.server ? ` | ${from.server}` : "");
  const modelText = [d.modelName, d.modelDescription, d.friendlyName].filter(Boolean).join(" ");
  const hasType = (re: RegExp) => types.some((t) => re.test(t)) || re.test(st);
  const hasService = (re: RegExp) => services.some((s) => re.test(s)) || re.test(st);
  const reasons: string[] = [`UPnP device type ${d.deviceType}${d.embedded.length ? ` (+${d.embedded.length} embedded)` : ""}`];
  const tvBrand = TV_BRAND_RE.exec(brandText.replace(/\broku\b(?! tv)/gi, ""));
  let kind: DeviceKind = "other";

  if (hasType(/:device:printer:/)) {
    kind = "printer"; reasons.push("UPnP Printer device");
  } else if (hasType(/:device:(internetgatewaydevice|wandevice|wanconnectiondevice|wfadevice):/)) {
    kind = "network"; reasons.push("Internet gateway / Wi-Fi Alliance device type (router or access point)");
  } else if (/\broku\b/i.test(d.manufacturer ?? "") || hasType(/^urn:roku-com:device:/) || st === "roku:ecp") {
    const isTv = /\btv\b/i.test(modelText) || !!tvBrand;
    kind = isTv ? "tv" : "media-player";
    reasons.push(isTv ? "Roku ECP device that describes itself as a TV" : "Roku ECP device (streaming player)");
  } else if (hasType(/samsung\.com:device:remotecontrolreceiver/) || hasService(/samsung\.com:service:(multiscreenservice|mainttvagent)/)) {
    kind = "tv"; reasons.push("Samsung RemoteControlReceiver (Samsung TV remote-control endpoint)");
  } else if (hasService(/lge-com:service:webos-second-screen/) || /\bwebos\b/i.test(brandText)) {
    kind = "tv"; reasons.push("LG webOS second-screen service");
  } else if (/\b(sonos|bose|heos|denon|marantz|musiccast|yamaha|bluesound)\b/i.test(brandText) || hasType(/:device:zoneplayer:/)) {
    kind = "speaker"; reasons.push(`Audio brand/device (${/\b(sonos|bose|heos|denon|marantz|musiccast|yamaha|bluesound)\b/i.exec(brandText)?.[1] ?? "ZonePlayer"})`);
  } else if (hasType(/dial-multiscreen-org:device:dial/) || hasService(/dial-multiscreen-org:service:dial/)) {
    if (tvBrand) { kind = "tv"; reasons.push(`DIAL second-screen device from TV maker “${tvBrand[1]}”`); }
    else { kind = "media-player"; reasons.push("DIAL second-screen device without TV signals (e.g. Chromecast, Fire TV stick)"); }
  } else if (hasType(/:device:mediarenderer:/)) {
    if (tvBrand) { kind = "tv"; reasons.push(`Media renderer from TV maker “${tvBrand[1]}”`); }
    else if (/\b(chromecast|fire ?tv|amazon|shield|apple tv)\b/i.test(brandText)) { kind = "media-player"; reasons.push("Media renderer from a streaming-player brand"); }
    else reasons.push("Generic UPnP media renderer (could be a TV, receiver or app)");
  } else if (hasType(/:device:mediaserver:/)) {
    if (/\b(synology|diskstation|qnap|asustor|truenas|freenas|readynas|wd ?my ?cloud|western digital|terramaster|nas)\b/i.test(brandText)) {
      kind = "storage"; reasons.push("Media server on a NAS");
    } else reasons.push("UPnP media server (software or device)");
  }

  const details: Record<string, string> = {};
  setDetail(details, "address", from.address, 64);
  setDetail(details, "manufacturer", d.manufacturer);
  setDetail(details, "model", [d.modelName, d.modelNumber].filter(Boolean).join(" "));
  setDetail(details, "description", d.modelDescription);
  setDetail(details, "deviceType", d.deviceType);
  setDetail(details, "server", from.server);
  setDetail(details, "searchTarget", from.st);
  setDetail(details, "location", from.location, 300);
  setDetail(details, "udn", d.UDN);

  // Sonos friendly names are "<ip> - <model> - RINCON_…"; the room name is what people call the speaker.
  const room = clean(d.extensions.roomName);
  const out: SensedDevice = {
    id: `net:${clean(d.UDN, 160) || clean(from.address, 64)}`,
    name: (room && `${room}${d.modelName ? ` (${clean(d.modelName)})` : ""}`) || clean(d.friendlyName) || clean([d.manufacturer, d.modelName].filter(Boolean).join(" ")) || clean(from.address, 64) || "UPnP device",
    kind,
    transport: "network",
    via: ["ssdp"],
    details,
    reasons,
  };
  const vendor = clean(d.manufacturer, 80);
  if (vendor) out.vendor = vendor;
  const serial = clean(d.serialNumber, 80);
  if (serial) out.serial = serial;
  return out;
}

/* ───────────────────────────── DNS wire format (mDNS) ───────────────────────────── */

export const DNS_TYPE = { A: 1, PTR: 12, TXT: 16, AAAA: 28, SRV: 33, NSEC: 47, ANY: 255 } as const;
export const MDNS_ADDR = "224.0.0.251";
export const MDNS_ADDR6 = "ff02::fb";
export const MDNS_PORT = 5353;

export class DnsDecodeError extends Error {
  readonly offset: number;
  constructor(message: string, offset: number) {
    super(`${message} (at byte ${offset})`);
    this.name = "DnsDecodeError";
    this.offset = offset;
  }
}

export interface DnsQuestion { name: string; type: number; class: number; unicastResponse: boolean }

export type DnsRData =
  | { kind: "A"; address: string }
  | { kind: "AAAA"; address: string }
  | { kind: "PTR"; target: string }
  | { kind: "SRV"; priority: number; weight: number; port: number; target: string }
  | { kind: "TXT"; strings: Uint8Array[]; txt: Record<string, string | true> }
  | { kind: "raw"; bytes: Uint8Array };

export interface DnsRecord {
  name: string;
  type: number;
  /** Class with the mDNS cache-flush bit removed. */
  class: number;
  cacheFlush: boolean;
  ttl: number;
  data: DnsRData;
}

export interface DnsHeader {
  id: number; qr: boolean; opcode: number; aa: boolean; tc: boolean; rd: boolean; ra: boolean; rcode: number;
  qdcount: number; ancount: number; nscount: number; arcount: number;
}

export interface DnsMessage {
  header: DnsHeader;
  questions: DnsQuestion[];
  answers: DnsRecord[];
  authorities: DnsRecord[];
  additionals: DnsRecord[];
}

const MAX_POINTER_JUMPS = 128;
const MAX_NAME_WIRE = 255;
const utf8 = new TextDecoder("utf-8");

/** Presentation form of one label: "." and "\" escaped with a backslash, bytes decoded as UTF-8 (invalid → U+FFFD). */
const labelText = (bytes: Uint8Array) => utf8.decode(bytes).replace(/[\\.]/g, (c) => `\\${c}`);

/** Split a presentation-form name into raw (unescaped) labels. */
export function dnsNameLabels(name: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < name.length; i++) {
    const c = name[i]!;
    if (c === "\\" && i + 1 < name.length) {
      const d = /^[0-9]{3}/.exec(name.slice(i + 1));
      if (d) { cur += String.fromCharCode(Number(d[0]) & 255); i += 3; } else { cur += name[i + 1]; i++; }
    } else if (c === ".") { if (cur) out.push(cur); cur = ""; }
    else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

function encodeName(name: string): number[] {
  const out: number[] = [];
  const enc = new TextEncoder();
  for (const label of dnsNameLabels(name)) {
    const b = enc.encode(label);
    if (b.length > 63) throw new Error(`DNS label longer than 63 bytes: ${label.slice(0, 20)}…`);
    out.push(b.length, ...b);
  }
  out.push(0);
  if (out.length > MAX_NAME_WIRE) throw new Error("DNS name longer than 255 bytes");
  return out;
}

/** A DNS query message (no compression): header with only QDCOUNT set, then each question; `unicastResponse` sets the mDNS QU bit. */
export function encodeDnsQuery(questions: { name: string; type: number; unicastResponse?: boolean }[], id = 0): Uint8Array {
  if (questions.length > 255) throw new Error("too many questions");
  const out: number[] = [(id >> 8) & 255, id & 255, 0, 0, 0, questions.length & 255, 0, 0, 0, 0, 0, 0];
  out[4] = (questions.length >> 8) & 255;
  for (const q of questions) {
    if (!Number.isInteger(q.type) || q.type < 0 || q.type > 0xffff) throw new Error(`invalid DNS type ${q.type}`);
    const cls = (q.unicastResponse ? 0x8000 : 0) | 1;
    out.push(...encodeName(q.name), q.type >> 8, q.type & 255, cls >> 8, cls & 255);
  }
  return new Uint8Array(out);
}

class Reader {
  readonly b: Uint8Array;
  o = 0;
  constructor(b: Uint8Array) { this.b = b; }
  need(n: number, what: string) { if (this.o + n > this.b.length) throw new DnsDecodeError(`truncated ${what}`, this.o); }
  u8(what: string) { this.need(1, what); return this.b[this.o++]!; }
  u16(what: string) { this.need(2, what); const v = (this.b[this.o]! << 8) | this.b[this.o + 1]!; this.o += 2; return v; }
  u32(what: string) { this.need(4, what); const v = ((this.b[this.o]! << 24) >>> 0) + ((this.b[this.o + 1]! << 16) | (this.b[this.o + 2]! << 8) | this.b[this.o + 3]!); this.o += 4; return v; }
  bytes(n: number, what: string) { this.need(n, what); const v = this.b.slice(this.o, this.o + n); this.o += n; return v; }

  /** Name at the cursor, following compression pointers (backwards only, ≤128 jumps, ≤255 bytes in total). */
  name(): string {
    const labels: string[] = [];
    let pos = this.o;
    let jumps = 0;
    let wire = 1; // the terminating zero
    let resume = -1;
    for (;;) {
      if (pos >= this.b.length) throw new DnsDecodeError("name runs past end of message", pos);
      const len = this.b[pos]!;
      if (len === 0) { pos++; break; }
      const tag = len & 0xc0;
      if (tag === 0xc0) {
        if (pos + 1 >= this.b.length) throw new DnsDecodeError("truncated compression pointer", pos);
        const ptr = ((len & 0x3f) << 8) | this.b[pos + 1]!;
        if (ptr >= pos) throw new DnsDecodeError("compression pointer does not point backwards", pos);
        if (++jumps > MAX_POINTER_JUMPS) throw new DnsDecodeError("too many compression pointers", pos);
        if (resume < 0) resume = pos + 2;
        pos = ptr;
        continue;
      }
      if (tag !== 0) throw new DnsDecodeError(`unsupported label type 0x${tag.toString(16)}`, pos);
      if (pos + 1 + len > this.b.length) throw new DnsDecodeError("label runs past end of message", pos);
      wire += len + 1;
      if (wire > MAX_NAME_WIRE) throw new DnsDecodeError("name longer than 255 bytes", pos);
      labels.push(labelText(this.b.subarray(pos + 1, pos + 1 + len)));
      pos += 1 + len;
    }
    this.o = resume >= 0 ? resume : pos;
    return labels.join(".");
  }
}

/** RFC 6763 §6: key=value strings → map (keys lowercased, first occurrence wins, "key" alone → true, values UTF-8 decoded). */
export function txtToMap(strings: readonly Uint8Array[]): Record<string, string | true> {
  const m = new Map<string, string | true>();
  for (const s of strings) {
    if (!s.length) continue;
    const eq = s.indexOf(0x3d);
    const key = utf8.decode(eq < 0 ? s : s.subarray(0, eq)).toLowerCase();
    if (!key || m.has(key)) continue;
    m.set(key, eq < 0 ? true : utf8.decode(s.subarray(eq + 1)));
  }
  return record(m);
}

function readRecord(r: Reader): DnsRecord {
  const name = r.name();
  const type = r.u16("record type");
  const rawClass = r.u16("record class");
  const ttl = r.u32("record TTL");
  const rdlen = r.u16("record length");
  const start = r.o;
  r.need(rdlen, "record data");
  const end = start + rdlen;
  const within = (what: string) => { if (r.o > end) throw new DnsDecodeError(`${what} runs past its record`, start); };
  let data: DnsRData;
  switch (type) {
    case DNS_TYPE.A:
      if (rdlen !== 4) throw new DnsDecodeError(`A record with ${rdlen} bytes`, start);
      data = { kind: "A", address: Array.from(r.bytes(4, "A")).join(".") };
      break;
    case DNS_TYPE.AAAA: {
      if (rdlen !== 16) throw new DnsDecodeError(`AAAA record with ${rdlen} bytes`, start);
      const b = r.bytes(16, "AAAA");
      data = { kind: "AAAA", address: formatIpv6(Array.from({ length: 8 }, (_, i) => (b[2 * i]! << 8) | b[2 * i + 1]!)) };
      break;
    }
    case DNS_TYPE.PTR:
      data = { kind: "PTR", target: r.name() };
      within("PTR target");
      break;
    case DNS_TYPE.SRV: {
      if (rdlen < 7) throw new DnsDecodeError("SRV record too short", start);
      const priority = r.u16("SRV"), weight = r.u16("SRV"), port = r.u16("SRV");
      data = { kind: "SRV", priority, weight, port, target: r.name() };
      within("SRV target");
      break;
    }
    case DNS_TYPE.TXT: {
      const strings: Uint8Array[] = [];
      while (r.o < end) {
        const len = r.u8("TXT");
        if (r.o + len > end) throw new DnsDecodeError("TXT string runs past its record", r.o - 1);
        strings.push(r.bytes(len, "TXT"));
      }
      data = { kind: "TXT", strings, txt: txtToMap(strings) };
      break;
    }
    default:
      data = { kind: "raw", bytes: r.bytes(rdlen, "record data") };
  }
  r.o = end;
  return { name, type, class: rawClass & 0x7fff, cacheFlush: (rawClass & 0x8000) !== 0, ttl, data };
}

/** Decode a DNS/mDNS message. Throws `DnsDecodeError` on any malformed input; never reads out of bounds or loops. */
export function decodeDnsMessage(bytes: Uint8Array): DnsMessage {
  if (!(bytes instanceof Uint8Array)) throw new DnsDecodeError("not a byte array", 0);
  if (bytes.length > 65535) throw new DnsDecodeError("message larger than 65535 bytes", 0);
  const r = new Reader(bytes);
  const id = r.u16("header"), flags = r.u16("header");
  const header: DnsHeader = {
    id, qr: (flags & 0x8000) !== 0, opcode: (flags >> 11) & 15, aa: (flags & 0x400) !== 0, tc: (flags & 0x200) !== 0,
    rd: (flags & 0x100) !== 0, ra: (flags & 0x80) !== 0, rcode: flags & 15,
    qdcount: r.u16("header"), ancount: r.u16("header"), nscount: r.u16("header"), arcount: r.u16("header"),
  };
  const questions: DnsQuestion[] = [];
  for (let i = 0; i < header.qdcount; i++) {
    const name = r.name();
    const type = r.u16("question type");
    const cls = r.u16("question class");
    questions.push({ name, type, class: cls & 0x7fff, unicastResponse: (cls & 0x8000) !== 0 });
  }
  const section = (count: number) => Array.from({ length: count }, () => readRecord(r));
  const answers = section(header.ancount);
  const authorities = section(header.nscount);
  const additionals = section(header.arcount);
  return { header, questions, answers, authorities, additionals };
}

/* ───────────────────────────── DNS-SD services → devices ───────────────────────────── */

export interface MdnsServiceInfo {
  /** Service type without the domain, e.g. "_googlecast._tcp". */
  service: string;
  label: string;
  kind: DeviceKind;
}

/** Service types the engine browses, with what each usually means. */
export const MDNS_SERVICES: readonly MdnsServiceInfo[] = [
  { service: "_googlecast._tcp", label: "Google Cast", kind: "media-player" },
  { service: "_airplay._tcp", label: "AirPlay", kind: "media-player" },
  { service: "_raop._tcp", label: "AirPlay audio (RAOP)", kind: "speaker" },
  { service: "_androidtvremote2._tcp", label: "Android TV Remote", kind: "tv" },
  { service: "_amzn-wplay._tcp", label: "Amazon Fire TV", kind: "media-player" },
  { service: "_spotify-connect._tcp", label: "Spotify Connect", kind: "speaker" },
  { service: "_sonos._tcp", label: "Sonos", kind: "speaker" },
  { service: "_ipp._tcp", label: "IPP printer", kind: "printer" },
  { service: "_ipps._tcp", label: "IPP printer (TLS)", kind: "printer" },
  { service: "_printer._tcp", label: "LPD printer", kind: "printer" },
  { service: "_pdl-datastream._tcp", label: "Raw printing (port 9100)", kind: "printer" },
  { service: "_scanner._tcp", label: "Scanner", kind: "printer" },
  { service: "_uscan._tcp", label: "Scanner (eSCL)", kind: "printer" },
  { service: "_hap._tcp", label: "HomeKit accessory", kind: "other" },
  { service: "_companion-link._tcp", label: "Apple device", kind: "other" },
  { service: "_apple-mobdev2._tcp", label: "iPhone/iPad Wi-Fi sync", kind: "phone" },
  { service: "_adb-tls-connect._tcp", label: "Android wireless debugging", kind: "phone" },
  { service: "_adb-tls-pairing._tcp", label: "Android wireless debugging (pairing)", kind: "phone" },
  { service: "_smb._tcp", label: "SMB file sharing", kind: "storage" },
  { service: "_afpovertcp._tcp", label: "AFP file sharing", kind: "storage" },
  { service: "_http._tcp", label: "Web interface", kind: "other" },
  { service: "_device-info._tcp", label: "Device info", kind: "other" },
];
const SERVICE_BY_TYPE = new Map(MDNS_SERVICES.map((s) => [s.service, s]));

/** The DNS-SD service enumeration name (RFC 6763 §9). */
export const DNSSD_SERVICES_QUERY = "_services._dns-sd._udp.local";

/** One query packet browsing every `MDNS_SERVICES` type (PTR questions), optionally with the QU bit. */
export function mdnsBrowseQuery(unicastResponse = false, services: readonly MdnsServiceInfo[] = MDNS_SERVICES): Uint8Array {
  return encodeDnsQuery(services.map((s) => ({ name: `${s.service}.local`, type: DNS_TYPE.PTR, unicastResponse })));
}

/** Apple hardware identifiers ("AppleTV11,1", "MacBookPro18,3", "iPhone15,2", "J305AP") → kind and a family label. */
function appleModel(model: string): { kind: DeviceKind; family: string } | null {
  if (/^AppleTV/i.test(model)) return { kind: "media-player", family: "Apple TV" };
  if (/^AudioAccessory/i.test(model)) return { kind: "speaker", family: "HomePod" };
  if (/^iPhone/i.test(model)) return { kind: "phone", family: "iPhone" };
  if (/^iPad/i.test(model)) return { kind: "tablet", family: "iPad" };
  if (/^iPod/i.test(model)) return { kind: "media-player", family: "iPod" };
  if (/^Watch/i.test(model)) return { kind: "other", family: "Apple Watch" };
  if (/^(MacBook|iMac|Macmini|MacPro|Mac\d|RackMac|Xserve|PowerMac|PowerBook)/i.test(model)) return { kind: "other", family: "Mac" };
  if (/^AirPort/i.test(model)) return { kind: "network", family: "AirPort base station" };
  if (/^[JKNDXV]\d{2,3}[a-z]?AP$/i.test(model)) return { kind: "other", family: "Apple device (board ID)" };
  return null;
}

/** A model string that looks like a television (brand, or "…TV" that is not an Apple TV / Fire TV / Android TV box). */
const looksLikeTv = (s: string) => TV_BRAND_RE.test(s) || (/\btv\b/i.test(s) && !/apple ?tv|fire ?tv|android ?tv|google ?tv|shield/i.test(s)) || /^(UN|QN|UE|QE|KQ|GQ)\d{2}[A-Z]/.test(s) || /^OLED\d{2}/i.test(s);

interface Verdict { kind: DeviceKind; weight: number; reason: string; name?: string; nameWeight?: number; model?: string; vendor?: string }

const str = (t: Record<string, string | true> | undefined, k: string) => { const v = t?.[k]; return typeof v === "string" ? v : undefined; };

function serviceVerdict(svc: MdnsServiceInfo, label: string, txt: Record<string, string | true> | undefined): Verdict {
  const v: Verdict = { kind: svc.kind, weight: 10, reason: `${svc.label} (${svc.service})` };
  switch (svc.service) {
    case "_googlecast._tcp": {
      const md = str(txt, "md") ?? "";
      v.weight = 90; v.model = md || undefined; v.name = str(txt, "fn"); v.nameWeight = 100; v.vendor = "Google";
      if (md && looksLikeTv(md)) { v.kind = "tv"; v.reason = `Google Cast built into a TV (model “${md}”)`; v.vendor = undefined; }
      else if (/nest (audio|mini)|google home|home (mini|max)|cast group|speaker/i.test(md)) { v.kind = "speaker"; v.reason = `Google Cast speaker (model “${md}”)`; }
      else if (/nest hub/i.test(md)) { v.kind = "other"; v.reason = `Google Cast smart display (model “${md}”)`; }
      else v.reason = `Google Cast streaming device${md ? ` (model “${md}”)` : ""}`;
      break;
    }
    case "_airplay._tcp":
    case "_raop._tcp": {
      const model = str(txt, "model") ?? str(txt, "am") ?? "";
      const apple = model ? appleModel(model) : null;
      const shown = svc.service === "_raop._tcp" ? label.replace(/^[0-9A-Fa-f]{12}@/, "") : label;
      v.model = model || undefined; v.name = shown; v.nameWeight = svc.service === "_airplay._tcp" ? 80 : 70;
      v.weight = svc.service === "_airplay._tcp" ? 80 : 50;
      const maker = str(txt, "manufacturer");
      if (apple) { v.kind = apple.kind; v.vendor = "Apple"; v.reason = `${svc.label} on ${apple.family} (model “${model}”)`; }
      else if (model && looksLikeTv(`${maker ?? ""} ${model}`)) { v.kind = "tv"; v.vendor = maker; v.reason = `${svc.label} receiver built into a TV (model “${model}”)`; }
      else if (svc.service === "_airplay._tcp") { v.kind = "media-player"; v.vendor = maker; v.reason = `${svc.label} receiver${model ? ` (model “${model}”)` : ""}`; }
      else { v.kind = "speaker"; v.vendor = maker; v.reason = `AirPlay audio receiver${model ? ` (model “${model}”)` : ""}`; }
      break;
    }
    case "_androidtvremote2._tcp": v.weight = 70; v.reason = "Android TV Remote service (Android/Google TV)"; v.name = label; v.nameWeight = 60; break;
    case "_amzn-wplay._tcp": v.weight = 70; v.vendor = "Amazon"; v.reason = "Amazon Fire TV (Whisperplay)"; v.name = str(txt, "n") ?? label; v.nameWeight = 60; break;
    case "_sonos._tcp": v.weight = 85; v.vendor = "Sonos"; v.reason = "Sonos speaker"; v.name = label.replace(/^[^@]{1,64}@/, ""); v.nameWeight = 50; break;
    case "_spotify-connect._tcp": v.weight = 40; v.reason = "Spotify Connect receiver"; v.name = label; v.nameWeight = 30; break;
    case "_ipp._tcp": case "_ipps._tcp": case "_printer._tcp": case "_pdl-datastream._tcp": {
      const ty = str(txt, "ty"); const product = str(txt, "product")?.replace(/^\((.*)\)$/, "$1");
      v.weight = 85; v.model = ty ?? product; v.name = label; v.nameWeight = 75; v.vendor = str(txt, "usb_mfg");
      v.reason = `${svc.label}${v.model ? ` (“${v.model}”)` : ""}`;
      break;
    }
    case "_scanner._tcp": case "_uscan._tcp": v.weight = 60; v.model = str(txt, "ty"); v.name = label; v.nameWeight = 65; break;
    case "_hap._tcp": v.weight = 30; v.model = str(txt, "md"); v.name = label; v.nameWeight = 40; v.reason = `HomeKit accessory${v.model ? ` (“${v.model}”)` : ""}`; break;
    case "_companion-link._tcp": v.weight = 20; v.vendor = "Apple"; v.name = label; v.nameWeight = 45; break;
    case "_apple-mobdev2._tcp": v.weight = 75; v.vendor = "Apple"; v.reason = "iPhone/iPad Wi-Fi sync service"; break;
    case "_adb-tls-connect._tcp": case "_adb-tls-pairing._tcp": v.weight = 75; v.reason = `${svc.label} (Android phone or tablet)`; break;
    case "_smb._tcp": case "_afpovertcp._tcp": v.weight = 25; v.name = label; v.nameWeight = 35; break;
    case "_http._tcp": v.weight = 5; v.name = label; v.nameWeight = 10; break;
    case "_device-info._tcp": {
      const model = str(txt, "model") ?? "";
      const apple = model ? appleModel(model) : null;
      v.model = model || undefined; v.name = label; v.nameWeight = 42;
      if (apple) { v.kind = apple.kind; v.weight = 65; v.vendor = "Apple"; v.reason = `Device info: ${apple.family} (model “${model}”)`; }
      else { v.weight = 1; v.reason = `Device info${model ? ` (model “${model}”)` : ""}`; }
      break;
    }
  }
  return v;
}

interface Instance { name: string; service: string; label: string; from?: string }

/** "<label>.<_svc>.<_tcp|_udp>.local" → parts, or null when the name is not a DNS-SD service instance. */
function parseInstanceName(name: string): { service: string; label: string } | null {
  const labels = dnsNameLabels(name);
  if (labels.length !== 4 || labels[3]!.toLowerCase() !== "local") return null;
  const proto = labels[2]!.toLowerCase();
  const svc = labels[1]!.toLowerCase();
  if ((proto !== "_tcp" && proto !== "_udp") || !svc.startsWith("_")) return null;
  return { service: `${svc}.${proto}`, label: labels[0]! };
}

/**
 * Join DNS-SD answers from any number of mDNS responses (PTR → SRV → TXT → A/AAAA) into devices: service instances are
 * grouped by their SRV host (instances without SRV, such as `_device-info`, join the host group whose instance or host
 * label matches), and each group becomes one `SensedDevice`. Records with TTL 0 (goodbyes) remove what they name.
 */
export function mdnsToDevices(messages: { from: string; msg: DnsMessage }[]): SensedDevice[] {
  const instances = new Map<string, Instance>();
  const srv = new Map<string, { target: string; port: number }>();
  const txt = new Map<string, Record<string, string | true>>();
  const addrs = new Map<string, Map<string, "A" | "AAAA">>();
  const gone = new Set<string>();

  const noteInstance = (name: string, from: string, ttl: number) => {
    const key = name.toLowerCase();
    if (ttl === 0) { instances.delete(key); gone.add(key); return; }
    const p = parseInstanceName(name);
    if (!p || !SERVICE_BY_TYPE.has(p.service)) return;
    gone.delete(key);
    if (!instances.has(key)) instances.set(key, { name, ...p, from });
  };

  for (const { from, msg } of messages) {
    if (!msg.header.qr) continue; // queries (and their known answers) describe what others cached, not live devices
    for (const r of [...msg.answers, ...msg.additionals]) {
      const key = r.name.toLowerCase();
      switch (r.data.kind) {
        case "PTR":
          if (parseInstanceName(r.data.target)) noteInstance(r.data.target, from, r.ttl);
          break;
        case "SRV":
          if (r.ttl === 0) srv.delete(key); else srv.set(key, { target: r.data.target, port: r.data.port });
          noteInstance(r.name, from, r.ttl);
          break;
        case "TXT":
          if (r.ttl === 0) txt.delete(key); else txt.set(key, r.data.txt);
          if (r.ttl !== 0 && parseInstanceName(r.name) && !gone.has(key)) noteInstance(r.name, from, r.ttl);
          break;
        case "A": case "AAAA": {
          let m = addrs.get(key);
          if (!m) { m = new Map(); addrs.set(key, m); }
          if (r.ttl === 0) m.delete(r.data.address); else m.set(r.data.address, r.data.kind);
          break;
        }
        default: break;
      }
    }
  }

  // Group instances: by SRV host, else by instance label; then fold label-only groups into a host group with a matching label.
  interface Group { hosts: string[]; members: Instance[] }
  const groups = new Map<string, Group>();
  for (const inst of instances.values()) {
    const host = srv.get(inst.name.toLowerCase())?.target;
    const key = host ? `host:${host.toLowerCase()}` : `inst:${inst.label.toLowerCase()}`;
    const g = groups.get(key) ?? { hosts: host ? [host] : [], members: [] };
    g.members.push(inst);
    groups.set(key, g);
  }
  for (const [key, g] of [...groups]) {
    if (!key.startsWith("inst:")) continue;
    const label = key.slice(5);
    for (const [k2, h] of groups) {
      if (!k2.startsWith("host:")) continue;
      const hostLabel = (dnsNameLabels(h.hosts[0] ?? "")[0] ?? "").toLowerCase();
      if (hostLabel === label || h.members.some((m) => m.label.toLowerCase() === label)) {
        h.members.push(...g.members);
        groups.delete(key);
        break;
      }
    }
  }
  // One device can publish services under several host names (an Android TV's Cast and Remote services do): merge host
  // groups whose host names resolve to a common address.
  const hostAddrs = (g: Group) => g.hosts.flatMap((h) => [...(addrs.get(h.toLowerCase()) ?? new Map<string, "A" | "AAAA">())]);
  const merged: Group[] = [];
  for (const g of groups.values()) {
    const mine = new Set(hostAddrs(g).map(([a]) => a));
    const into = mine.size ? merged.find((m) => hostAddrs(m).some(([a]) => mine.has(a))) : undefined;
    if (into) { into.hosts.push(...g.hosts); into.members.push(...g.members); }
    else merged.push({ hosts: [...g.hosts], members: [...g.members] });
  }

  const devices: SensedDevice[] = [];
  for (const g of merged) {
    g.hosts.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const members = [...g.members].sort((a, b) => a.service.localeCompare(b.service) || a.label.localeCompare(b.label));
    const verdicts = members.map((m) => ({ m, v: serviceVerdict(SERVICE_BY_TYPE.get(m.service)!, m.label, txt.get(m.name.toLowerCase())) }));
    const best = verdicts.reduce((a, b) => (b.v.weight > a.v.weight ? b : a));
    const namer = verdicts.filter((x) => x.v.name).reduce<(typeof verdicts)[number] | undefined>((a, b) => (!a || (b.v.nameWeight ?? 0) > (a.v.nameWeight ?? 0) ? b : a), undefined);
    const seen = new Map(hostAddrs(g));
    const v4 = [...seen].filter(([, k]) => k === "A").map(([a]) => a);
    const v6 = [...seen].filter(([, k]) => k === "AAAA").map(([a]) => a);
    const fallback = members.find((m) => m.from)?.from;
    const address = v4[0] ?? v6.find((a) => !/^fe[89ab]/i.test(a)) ?? v6[0] ?? fallback;
    const model = best.v.model ?? verdicts.map((x) => x.v.model).find(Boolean) ?? "";
    const vendor = best.v.vendor ?? verdicts.map((x) => x.v.vendor).find(Boolean);
    const hostLabel = g.hosts[0] ? dnsNameLabels(g.hosts[0])[0] : undefined;
    const isAdb = members.every((m) => m.service.startsWith("_adb-tls"));
    let name = clean(namer?.v.name) || clean(model) || clean(hostLabel);
    if (isAdb) name = "Android device (wireless debugging)";
    if (!name) name = clean(members[0]!.label) || "Network device";

    const details: Record<string, string> = {};
    setDetail(details, "address", address, 64);
    if (v4.length + v6.length > 1) setDetail(details, "addresses", [...v4, ...v6].join(", "), 400);
    setDetail(details, "host", g.hosts.join(", "), 300);
    setDetail(details, "model", model);
    setDetail(details, "services", members.map((m) => m.service).filter((s, i, a) => a.indexOf(s) === i).join(", "), 400);
    const port = srv.get(best.m.name.toLowerCase())?.port;
    if (port !== undefined) details.port = String(port);
    const cast = members.find((m) => m.service === "_googlecast._tcp");
    if (cast) setDetail(details, "castId", str(txt.get(cast.name.toLowerCase()), "id"), 64);
    const printer = members.find((m) => /^_(ipps?|printer|pdl-datastream)\._tcp$/.test(m.service));
    if (printer) {
      const t = txt.get(printer.name.toLowerCase());
      setDetail(details, "product", str(t, "product"));
      setDetail(details, "uuid", str(t, "uuid"), 64);
    }
    const adb = members.find((m) => m.service.startsWith("_adb-tls"));
    if (adb) setDetail(details, "adbService", adb.label, 120);

    const reasons = [best.v.reason, ...verdicts.filter((x) => x !== best).map((x) => x.v.reason)].filter((r, i, a) => a.indexOf(r) === i);
    const idPart = (g.hosts[0] ?? members[0]!.name).toLowerCase();
    const dev: SensedDevice = {
      id: `net:mdns:${clean(idPart, 200)}`,
      name,
      kind: best.v.kind,
      transport: "network",
      via: ["mdns"],
      modes: members.map((m) => SERVICE_BY_TYPE.get(m.service)!.label).filter((s, i, a) => a.indexOf(s) === i),
      details,
      reasons,
    };
    const vend = clean(vendor, 80);
    if (vend) dev.vendor = vend;
    devices.push(dev);
  }
  return devices.sort((a, b) => a.id.localeCompare(b.id));
}

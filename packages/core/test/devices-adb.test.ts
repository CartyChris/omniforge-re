import { readFileSync } from "node:fs";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  A_AUTH, A_CLSE, A_CNXN, A_OKAY, A_OPEN, A_STLS, A_VERSION, A_WRTE, ADB_AUTH_RSAPUBLICKEY, ADB_AUTH_SIGNATURE,
  ADB_AUTH_TOKEN, ADB_HANDSHAKE_COMMANDS, AdbError, MAX_PAYLOAD, adbChecksum, adbCommandName, adbHeader, adbIdentify,
  adbPacket, adbSignToken, adbToSensed, androidPublicKey, androidPublicKeyBlob, adbBase64Decode, adbBase64Encode,
  bigintFromBase64Url, modPow, parseAdbBanner, parseAdbHeader, rsaKeyFromJwk, type AdbIo, type AdbRsaKey,
} from "../src/hardware/devices/adb";

interface Fixture {
  key: { n: string; e: number; d: string };
  comment: string;
  pubkeyBlobHex: string;
  pubkeyFile: string;
  pubkeyPayload: string;
  signatures: Array<{ token: string; signature: string }>;
  messages: Array<{ label: string; command: string; arg0: number; arg1: number; dataHex: string; headerHex: string; packetHex: string; checksum: number }>;
}
const fx: Fixture = JSON.parse(readFileSync(join(__dirname, "fixtures/devices/adb/expected.json"), "utf8"));
const unhex = (h: string) => new Uint8Array(h.match(/../g)?.map((b) => parseInt(b, 16)) ?? []);
const tohex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const key: AdbRsaKey = { n: BigInt("0x" + fx.key.n), e: fx.key.e, d: BigInt("0x" + fx.key.d) };
const CMD: Record<string, number> = { CNXN: A_CNXN, AUTH: A_AUTH, OKAY: A_OKAY, CLSE: A_CLSE, WRTE: A_WRTE, OPEN: A_OPEN };
const BANNER = fx.messages.find((m) => m.label === "device CNXN")!;
const bannerText = new TextDecoder().decode(unhex(BANNER.dataHex));

describe("ADB packets match adb_shell", () => {
  it("adbPacket / adbHeader / adbChecksum are byte-identical to AdbMessage.pack()", () => {
    for (const m of fx.messages) {
      const data = unhex(m.dataHex);
      const cmd = CMD[m.command]!;
      expect(tohex(adbPacket(cmd, m.arg0, m.arg1, data)), m.label).toBe(m.packetHex);
      expect(tohex(adbHeader(cmd, m.arg0, m.arg1, data)), m.label).toBe(m.headerHex);
      expect(adbChecksum(data)).toBe(m.checksum);
      const h = parseAdbHeader(unhex(m.packetHex));
      expect(h).toMatchObject({ command: cmd, commandName: m.command, arg0: m.arg0, arg1: m.arg1, dataLength: data.length, dataCrc32: m.checksum });
    }
    expect(tohex(adbPacket(A_CNXN, A_VERSION, MAX_PAYLOAD, "host::omniforge\0"))).toBe(fx.messages[0]!.packetHex);
  });
  it("checksum can be left out for version >= 0x01000001 peers", () => {
    const p = adbPacket(A_OKAY, 1, 2, new Uint8Array([1, 2, 3]), { checksum: false });
    expect(parseAdbHeader(p).dataCrc32).toBe(0);
  });
  it("parseAdbHeader validates length and magic", () => {
    expect(() => parseAdbHeader(new Uint8Array(23))).toThrow(AdbError);
    const p = adbHeader(A_CNXN, 0, 0);
    p[20] = p[20]! ^ 1;
    expect(() => parseAdbHeader(p)).toThrow(/magic/);
    expect(adbCommandName(A_STLS)).toBe("STLS");
    expect(adbCommandName(0x12345678)).toBe("0x12345678");
  });
});

describe("ADB keys match adb_shell", () => {
  it("androidPublicKey equals adb_shell's encode_pubkey / write_public_keyfile output + NUL", () => {
    expect(tohex(androidPublicKeyBlob(key.n, key.e))).toBe(fx.pubkeyBlobHex);
    const s = androidPublicKey(key.n, key.e, fx.comment);
    expect(s).toBe(fx.pubkeyPayload);
    expect(s).toBe(fx.pubkeyFile + "\0");
    expect(s.length).toBe(Math.ceil(524 / 3) * 4 + 1 + fx.comment.length + 1);
  });
  it("adbSignToken equals PythonRSASigner.Sign / CryptographySigner.Sign", () => {
    for (const s of fx.signatures) expect(tohex(adbSignToken(unhex(s.token), key))).toBe(s.signature);
  });
  it("signatures verify with WebCrypto as RSASSA-PKCS1-v1_5/SHA-1 over a message whose digest is the token", async () => {
    const subtle = webcrypto.subtle;
    const msg = new TextEncoder().encode("omniforge adb token check");
    const token = new Uint8Array(await subtle.digest("SHA-1", msg));
    const b64u = (n: bigint) => adbBase64Encode(unhex(n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, "0"))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const pub = await subtle.importKey("jwk", { kty: "RSA", n: b64u(key.n), e: b64u(BigInt(key.e)) }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" }, false, ["verify"]);
    expect(await subtle.verify("RSASSA-PKCS1-v1_5", pub, adbSignToken(token, key), msg)).toBe(true);
  });
  it("a WebCrypto-generated key works through rsaKeyFromJwk", async () => {
    const subtle = webcrypto.subtle;
    const pair = await subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" }, true, ["sign", "verify"]);
    const jwk = await subtle.exportKey("jwk", pair.privateKey);
    const k = rsaKeyFromJwk(jwk as { kty: string; n: string; e: string; d: string });
    expect(k.e).toBe(65537);
    expect(k.n >> 2047n).toBe(1n);
    const msg = new Uint8Array([1, 2, 3]);
    const token = new Uint8Array(await subtle.digest("SHA-1", msg));
    const sig = adbSignToken(token, k);
    expect(await subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, sig, msg)).toBe(true);
    // and WebCrypto's own signature over msg is the same bytes (PKCS#1 v1.5 is deterministic)
    expect(tohex(new Uint8Array(await subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, msg)))).toBe(tohex(sig));
    expect(androidPublicKey(k.n, k.e, "x").endsWith(" x\0")).toBe(true);
  });
  it("rejects bad keys and tokens", () => {
    expect(() => rsaKeyFromJwk({ kty: "EC", n: "AQ", e: "AQAB", d: "AQ" })).toThrow(/RSA/);
    expect(() => rsaKeyFromJwk({ kty: "RSA", n: "AQ", e: "AQAB" })).toThrow(/n, e and d/);
    expect(() => androidPublicKeyBlob(key.n >> 8n, 65537)).toThrow(/2048-bit/);
    expect(() => adbSignToken(new Uint8Array(19), key)).toThrow(/20 bytes/);
  });
  it("base64 helpers", () => {
    for (const len of [0, 1, 2, 3, 4, 5, 255]) {
      const b = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff);
      expect(adbBase64Encode(b)).toBe(Buffer.from(b).toString("base64"));
      expect(Array.from(adbBase64Decode(Buffer.from(b).toString("base64url")))).toEqual(Array.from(b));
    }
    expect(bigintFromBase64Url("AQAB")).toBe(65537n);
    expect(() => adbBase64Decode("ab$c")).toThrow(AdbError);
    expect(modPow(4n, 13n, 497n)).toBe(445n);
  });
});

describe("parseAdbBanner", () => {
  it("parses the device CNXN banner", () => {
    const b = parseAdbBanner(bannerText);
    expect(b).toMatchObject({ state: "device", product: "sunfish", model: "Pixel 4a", device: "sunfish" });
    expect(b.serial).toBeUndefined();
    expect(b.features).toContain("shell_v2");
    expect(b.features).toHaveLength(17);
  });
  it("handles other states and odd banners", () => {
    expect(parseAdbBanner("recovery::ro.product.model=SM-G991B;\0")).toMatchObject({ state: "recovery", model: "SM-G991B", features: [] });
    expect(parseAdbBanner("sideload")).toMatchObject({ state: "sideload", features: [], props: {} });
    expect(parseAdbBanner("device:ABC123:ro.product.model=a=b")).toMatchObject({ serial: "ABC123", model: "a=b" });
  });
});

/** A scripted phone: answers each host message, splitting header and payload into separate transfers like adbd. */
function fakePhone(handler: (cmd: number, arg0: number, arg1: number, data: Uint8Array) => Uint8Array[] | undefined) {
  const sent: Array<{ cmd: string; arg0: number; data: Uint8Array }> = [];
  const transfers: Uint8Array[] = [];
  let pendingHeader: ReturnType<typeof parseAdbHeader> | undefined;
  let wake: (() => void) | undefined;
  const io: AdbIo = {
    async send(b) {
      if (!pendingHeader) {
        const h = parseAdbHeader(b);
        expect(b.length).toBe(24); // header goes alone, as adbd's USB function expects
        if (h.dataLength) { pendingHeader = h; return; }
        sent.push({ cmd: h.commandName, arg0: h.arg0, data: new Uint8Array(0) });
        for (const t of handler(h.command, h.arg0, h.arg1, new Uint8Array(0)) ?? []) transfers.push(t);
      } else {
        const h = pendingHeader; pendingHeader = undefined;
        expect(b.length).toBe(h.dataLength);
        expect(adbChecksum(b)).toBe(h.dataCrc32);
        sent.push({ cmd: h.commandName, arg0: h.arg0, data: b });
        for (const t of handler(h.command, h.arg0, h.arg1, b) ?? []) transfers.push(t);
      }
      wake?.();
    },
    async receive(maxLen) {
      while (!transfers.length) await new Promise<void>((r) => { wake = r; });
      const t = transfers[0]!;
      const out = t.slice(0, maxLen);
      if (out.length === t.length) transfers.shift(); else transfers[0] = t.slice(maxLen);
      return out;
    },
  };
  const inject = (ts: Uint8Array[]) => { transfers.push(...ts); wake?.(); };
  return { io, sent, inject };
}
const msg = (cmd: number, a0: number, a1: number, data: Uint8Array | string = new Uint8Array(0)) => {
  const p = adbPacket(cmd, a0, a1, data);
  return p.length > 24 ? [p.slice(0, 24), p.slice(24)] : [p];
};
const TOKEN = unhex(fx.signatures[2]!.token);

describe("adbIdentify", () => {
  it("key already trusted: CNXN → AUTH TOKEN → SIGNATURE → CNXN", async () => {
    const phone = fakePhone((cmd, a0, _a1, data) => {
      if (cmd === A_CNXN) return msg(A_AUTH, ADB_AUTH_TOKEN, 0, TOKEN);
      if (cmd === A_AUTH && a0 === ADB_AUTH_SIGNATURE) {
        expect(tohex(data)).toBe(fx.signatures[2]!.signature);
        return msg(A_CNXN, A_VERSION, MAX_PAYLOAD, bannerText);
      }
      throw new Error("unexpected");
    });
    let prompted = 0;
    const id = await adbIdentify(phone.io, key, { onPrompt: () => prompted++, timeoutMs: 1000 });
    expect(prompted).toBe(0);
    expect(id).toMatchObject({ auth: "signature", protocolVersion: A_VERSION, maxPayload: MAX_PAYLOAD });
    expect(id.banner.model).toBe("Pixel 4a");
    expect(phone.sent.map((s) => s.cmd)).toEqual(["CNXN", "AUTH"]);
    expect(new TextDecoder().decode(phone.sent[0]!.data)).toBe("host::omniforge\0");
    const dev = adbToSensed(id, { vendorId: 0x18d1, productId: 0x4ee7, serial: "0A1B2C3D", manufacturer: "Google" });
    expect(dev).toMatchObject({ id: "adb:18d1:4ee7:0A1B2C3D", name: "Google Pixel 4a", kind: "phone", via: ["adb"], modes: ["ADB"], serial: "0A1B2C3D" });
    expect(dev.details).toMatchObject({ model: "Pixel 4a", product: "sunfish", device: "sunfish", state: "device" });
  });

  it("new key: second TOKEN → RSAPUBLICKEY (exactly adb_shell's payload) → onPrompt → CNXN", async () => {
    let tokens = 0;
    const phone = fakePhone((cmd, a0, _a1, data) => {
      if (cmd === A_CNXN) { tokens++; return msg(A_AUTH, ADB_AUTH_TOKEN, 0, TOKEN); }
      if (cmd === A_AUTH && a0 === ADB_AUTH_SIGNATURE) { tokens++; return msg(A_AUTH, ADB_AUTH_TOKEN, 0, TOKEN); }
      if (cmd === A_AUTH && a0 === ADB_AUTH_RSAPUBLICKEY) {
        expect(new TextDecoder().decode(data)).toBe(fx.pubkeyPayload);
        return undefined; // the user is looking at the prompt; CNXN arrives later
      }
      throw new Error("unexpected");
    });
    let promptedAt = 0;
    const started = Date.now();
    const p = adbIdentify(phone.io, key, { keyComment: fx.comment, timeoutMs: 100, promptTimeoutMs: 2000, onPrompt: () => {
      promptedAt = Date.now();
      // the user taps "Allow" after longer than timeoutMs: proves the prompt timeout applies while waiting
      setTimeout(() => phone.inject(msg(A_CNXN, A_VERSION, MAX_PAYLOAD, bannerText + "\0")), 250);
    } });
    const id = await p;
    expect(promptedAt).toBeGreaterThanOrEqual(started);
    expect(Date.now() - promptedAt).toBeGreaterThanOrEqual(200);
    expect(tokens).toBe(2);
    expect(id.auth).toBe("public-key");
    expect(id.bannerText).toBe(bannerText);
    expect(phone.sent.map((s) => `${s.cmd}:${s.arg0}`)).toEqual([`CNXN:${A_VERSION}`, "AUTH:2", "AUTH:3"]);
  });

  it("no auth (ro.adb.secure=0) and stale stream messages are skipped, never answered", async () => {
    const phone = fakePhone((cmd) => (cmd === A_CNXN ? [...msg(A_WRTE, 3, 1, "leftover"), ...msg(A_CLSE, 3, 1), ...msg(A_CNXN, 0x01000000, 4096, "device::ro.product.model=Fire HD 8 Tablet;features=cmd")] : undefined));
    const id = await adbIdentify(phone.io, key, { timeoutMs: 500 });
    expect(id.auth).toBe("none");
    expect(phone.sent.map((s) => s.cmd)).toEqual(["CNXN"]);
    expect(adbToSensed(id).kind).toBe("tablet");
  });

  it("user denies: a third TOKEN after the public key ends in a denied error", async () => {
    const phone = fakePhone(() => msg(A_AUTH, ADB_AUTH_TOKEN, 0, TOKEN));
    const err = await adbIdentify(phone.io, key, { timeoutMs: 500 }).catch((e) => e);
    expect(err).toBeInstanceOf(AdbError);
    expect(err.kind).toBe("denied");
  });

  it("prompt timeout and silent devices give readable timeouts", async () => {
    const silentAfterKey = fakePhone((cmd, a0) => (cmd === A_CNXN || a0 === ADB_AUTH_SIGNATURE ? msg(A_AUTH, ADB_AUTH_TOKEN, 0, TOKEN) : undefined));
    let prompted = false;
    await expect(adbIdentify(silentAfterKey.io, key, { timeoutMs: 500, promptTimeoutMs: 40, onPrompt: () => { prompted = true; } })).rejects.toThrow(/Allow USB debugging/);
    expect(prompted).toBe(true);
    const silent = fakePhone(() => undefined);
    await expect(adbIdentify(silent.io, key, { timeoutMs: 30 })).rejects.toMatchObject({ kind: "timeout", message: expect.stringMatching(/USB debugging enabled/) });
  });

  it("STLS, bad magic and bad checksums are errors", async () => {
    await expect(adbIdentify(fakePhone(() => msg(A_STLS, 0x01000000, 0)).io, key, { timeoutMs: 300 })).rejects.toMatchObject({ kind: "unsupported" });
    const bad = adbHeader(A_CNXN, 0, 0); bad[20] = 0;
    await expect(adbIdentify(fakePhone(() => [bad]).io, key, { timeoutMs: 300 })).rejects.toThrow(/magic/);
    const p = adbPacket(A_CNXN, A_VERSION, 4096, "device::"); new DataView(p.buffer).setUint32(16, 1, true);
    await expect(adbIdentify(fakePhone(() => [p.slice(0, 24), p.slice(24)]).io, key, { timeoutMs: 300 })).rejects.toThrow(/checksum/);
  });

  it("the handshake can only send CNXN and AUTH", () => {
    expect([...ADB_HANDSHAKE_COMMANDS].sort()).toEqual([A_CNXN, A_AUTH].sort());
    expect(ADB_HANDSHAKE_COMMANDS.has(A_OPEN)).toBe(false);
    expect(ADB_HANDSHAKE_COMMANDS.has(A_WRTE)).toBe(false);
  });
});

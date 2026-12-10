/**
 * Android Debug Bridge (ADB) USB protocol — just enough to learn who a phone is. Pure and isomorphic: the web app
 * gives `adbIdentify` a WebUSB-backed `send`/`receive` pair for the ADB interface (class 0xff, subclass 0x42,
 * protocol 0x01) of the device the user picked.
 *
 * Read-only by construction: the handshake only ever sends CNXN and AUTH messages and returns the banner the device
 * puts in its CNXN reply (product, model, device, features). It never sends OPEN, so no service — shell, sync,
 * install, reboot — can be reached through it.
 *
 * Wire format (system/core/adb/protocol.txt): a 24-byte little-endian header
 *   command, arg0, arg1, data_length, data_crc32, magic (= command ^ 0xffffffff)
 * followed by data_length payload bytes, sent as a separate USB transfer. "data_crc32" is in fact the byte sum of the
 * payload; devices at protocol version >= 0x01000001 accept 0 there.
 */
import type { SensedDevice } from "./types";

export type AdbErrorKind = "malformed" | "timeout" | "protocol" | "denied" | "unsupported" | "key";

export class AdbError extends Error {
  readonly kind: AdbErrorKind;
  constructor(kind: AdbErrorKind, message: string) {
    super(message);
    this.name = "AdbError";
    this.kind = kind;
  }
}

// ---- constants ------------------------------------------------------------------------------------------------------

export const A_SYNC = 0x434e5953;
export const A_CNXN = 0x4e584e43;
export const A_AUTH = 0x48545541;
export const A_OPEN = 0x4e45504f;
export const A_OKAY = 0x59414b4f;
export const A_CLSE = 0x45534c43;
export const A_WRTE = 0x45545257;
export const A_STLS = 0x534c5453;

export const A_VERSION_MIN = 0x01000000;
/** Version that lets either side skip the payload checksum. */
export const A_VERSION_SKIP_CHECKSUM = 0x01000001;
export const A_VERSION = 0x01000001;
export const MAX_PAYLOAD_V1 = 4 * 1024;
export const MAX_PAYLOAD = 256 * 1024;
export const ADB_HEADER_LEN = 24;

export const ADB_AUTH_TOKEN = 1;
export const ADB_AUTH_SIGNATURE = 2;
export const ADB_AUTH_RSAPUBLICKEY = 3;

const COMMAND_NAMES: Record<number, string> = {
  [A_SYNC]: "SYNC", [A_CNXN]: "CNXN", [A_AUTH]: "AUTH", [A_OPEN]: "OPEN", [A_OKAY]: "OKAY", [A_CLSE]: "CLSE",
  [A_WRTE]: "WRTE", [A_STLS]: "STLS",
};
export function adbCommandName(cmd: number): string {
  return COMMAND_NAMES[cmd] ?? `0x${(cmd >>> 0).toString(16).padStart(8, "0")}`;
}

// ---- packets --------------------------------------------------------------------------------------------------------

/** The "CRC" ADB actually uses: the unsigned byte sum of the payload, modulo 2^32. */
export function adbChecksum(data: Uint8Array): number {
  let s = 0;
  for (const b of data) s = (s + b) >>> 0;
  return s;
}

const toBytes = (p?: Uint8Array | string) => (p === undefined ? new Uint8Array(0) : typeof p === "string" ? new TextEncoder().encode(p) : p);

/** The 24-byte header alone (USB sends it and the payload as two transfers). */
export function adbHeader(cmd: number, arg0: number, arg1: number, payload?: Uint8Array | string, opts: { checksum?: boolean } = {}): Uint8Array {
  const data = toBytes(payload);
  const h = new Uint8Array(ADB_HEADER_LEN);
  const dv = new DataView(h.buffer);
  dv.setUint32(0, cmd >>> 0, true);
  dv.setUint32(4, arg0 >>> 0, true);
  dv.setUint32(8, arg1 >>> 0, true);
  dv.setUint32(12, data.length, true);
  dv.setUint32(16, opts.checksum === false ? 0 : adbChecksum(data), true);
  dv.setUint32(20, (cmd ^ 0xffffffff) >>> 0, true);
  return h;
}

/** Header followed by payload, in one buffer. `checksum` defaults to true (old devices verify it; new ones ignore it). */
export function adbPacket(cmd: number, arg0: number, arg1: number, payload?: Uint8Array | string, opts: { checksum?: boolean } = {}): Uint8Array {
  const data = toBytes(payload);
  const out = new Uint8Array(ADB_HEADER_LEN + data.length);
  out.set(adbHeader(cmd, arg0, arg1, data, opts));
  out.set(data, ADB_HEADER_LEN);
  return out;
}

export interface AdbHeader {
  command: number;
  commandName: string;
  arg0: number;
  arg1: number;
  dataLength: number;
  dataCrc32: number;
  magic: number;
}

export function parseAdbHeader(bytes: Uint8Array): AdbHeader {
  if (bytes.length < ADB_HEADER_LEN) throw new AdbError("malformed", `an ADB header is ${ADB_HEADER_LEN} bytes, got ${bytes.length}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, ADB_HEADER_LEN);
  const command = dv.getUint32(0, true);
  const magic = dv.getUint32(20, true);
  if (((command ^ 0xffffffff) >>> 0) !== magic)
    throw new AdbError("malformed", `ADB header magic 0x${magic.toString(16)} does not match command 0x${command.toString(16)} — this is not an ADB message`);
  return {
    command, commandName: adbCommandName(command), arg0: dv.getUint32(4, true), arg1: dv.getUint32(8, true),
    dataLength: dv.getUint32(12, true), dataCrc32: dv.getUint32(16, true), magic,
  };
}

// ---- banner ---------------------------------------------------------------------------------------------------------

export interface AdbBanner {
  /** "device", "recovery", "bootloader", "sideload", "rescue", "host" … */
  state: string;
  /** Second field of the banner; usually empty from a device. */
  serial?: string;
  product?: string;
  model?: string;
  device?: string;
  features: string[];
  props: Record<string, string>;
}

/** Parse a CNXN banner such as "device::ro.product.name=sunfish;ro.product.model=Pixel 4a;ro.product.device=sunfish;features=shell_v2,cmd". */
export function parseAdbBanner(s: string): AdbBanner {
  const text = s.replace(/\0+$/, "");
  const first = text.indexOf(":");
  const second = first < 0 ? -1 : text.indexOf(":", first + 1);
  const state = first < 0 ? text : text.slice(0, first);
  const serial = first < 0 ? "" : second < 0 ? text.slice(first + 1) : text.slice(first + 1, second);
  const rest = second < 0 ? "" : text.slice(second + 1);
  const props: Record<string, string> = {};
  for (const part of rest.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) props[part.slice(0, eq)] = part.slice(eq + 1);
  }
  const b: AdbBanner = { state, features: props.features ? props.features.split(",").filter(Boolean) : [], props };
  if (serial) b.serial = serial;
  if (props["ro.product.name"]) b.product = props["ro.product.name"];
  if (props["ro.product.model"]) b.model = props["ro.product.model"];
  if (props["ro.product.device"]) b.device = props["ro.product.device"];
  return b;
}

// ---- RSA keys -------------------------------------------------------------------------------------------------------

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function adbBase64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (b === undefined ? "=" : B64[(n >> 6) & 63]!) + (c === undefined ? "=" : B64[n & 63]!);
  }
  return out;
}

/** Decode base64 or base64url (padding optional). */
export function adbBase64Decode(s: string): Uint8Array {
  const clean = s.replace(/[\s=]+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (/[^A-Za-z0-9+/]/.test(clean) || clean.length % 4 === 1) throw new AdbError("key", "not valid base64");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0, acc = 0, j = 0;
  for (const ch of clean) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[j++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, j);
}

export function bigintFromBytesBE(b: Uint8Array): bigint {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return n;
}
export function bigintToBytesBE(n: bigint, len: number): Uint8Array {
  if (n < 0n || n >> BigInt(len * 8) !== 0n) throw new AdbError("key", `integer does not fit in ${len} bytes`);
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
  return out;
}
export function bigintFromBase64Url(s: string): bigint {
  return bigintFromBytesBE(adbBase64Decode(s));
}

export interface AdbRsaKey { n: bigint; e: number; d: bigint }

/** A JWK as exported by WebCrypto (`generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, … }, true, …)`). */
export function rsaKeyFromJwk(jwk: { kty?: string; n?: string; e?: string; d?: string }): AdbRsaKey {
  if (jwk.kty !== undefined && jwk.kty !== "RSA") throw new AdbError("key", `expected an RSA JWK, got kty=${jwk.kty}`);
  if (!jwk.n || !jwk.e || !jwk.d) throw new AdbError("key", "the JWK needs n, e and d (export the private key)");
  const e = bigintFromBase64Url(jwk.e);
  if (e > 0xffffffffn) throw new AdbError("key", "public exponent does not fit in 32 bits");
  return { n: bigintFromBase64Url(jwk.n), e: Number(e), d: bigintFromBase64Url(jwk.d) };
}

export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod === 1n) return 0n;
  let r = 1n, b = base % mod, e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return r;
}

function modInverse(a: bigint, m: bigint): bigint {
  let [r0, r1] = [((a % m) + m) % m, m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new AdbError("key", "value is not invertible");
  return ((s0 % m) + m) % m;
}

export const ANDROID_PUBKEY_MODULUS_SIZE = 256;

/**
 * The 524-byte mincrypt RSAPublicKey struct Android's adbd stores in /data/misc/adb/adb_keys:
 * u32 modulus_size_words (64), u32 n0inv (-1/n[0] mod 2^32), n as 256 LE bytes, rr = 2^4096 mod n as 256 LE bytes,
 * u32 exponent.
 */
export function androidPublicKeyBlob(n: bigint, e: number): Uint8Array {
  if (n >> 2047n !== 1n) throw new AdbError("key", "ADB keys must be 2048-bit RSA");
  const out = new Uint8Array(8 + 2 * ANDROID_PUBKEY_MODULUS_SIZE + 4);
  const dv = new DataView(out.buffer);
  const r32 = 1n << 32n;
  const n0inv = r32 - modInverse(n % r32, r32);
  dv.setUint32(0, ANDROID_PUBKEY_MODULUS_SIZE / 4, true);
  dv.setUint32(4, Number(n0inv % r32), true);
  out.set(bigintToBytesBE(n, ANDROID_PUBKEY_MODULUS_SIZE).reverse(), 8);
  const rr = (1n << BigInt(ANDROID_PUBKEY_MODULUS_SIZE * 8 * 2)) % n;
  out.set(bigintToBytesBE(rr, ANDROID_PUBKEY_MODULUS_SIZE).reverse(), 8 + ANDROID_PUBKEY_MODULUS_SIZE);
  dv.setUint32(8 + 2 * ANDROID_PUBKEY_MODULUS_SIZE, e >>> 0, true);
  return out;
}

/** The AUTH RSAPUBLICKEY payload: base64(blob) + " " + comment + NUL (the comment shows in the phone's prompt). */
export function androidPublicKey(n: bigint, e: number, comment: string): string {
  return `${adbBase64Encode(androidPublicKeyBlob(n, e))} ${comment}\0`;
}

/** DER DigestInfo prefix for SHA-1 (RFC 8017 §9.2 note 1). */
const SHA1_DIGEST_INFO = [0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14];
export const ADB_TOKEN_SIZE = 20;

/**
 * Sign an AUTH token the way adb does: RSASSA-PKCS1-v1_5 where the 20-byte token stands in for a SHA-1 digest
 * (EMSA-PKCS1-v1_5 with the SHA-1 DigestInfo, no hashing of our own), s = m^d mod n.
 *
 * Plain BigInt square-and-multiply: NOT constant-time. That is acceptable here — the key is a per-browser ADB
 * identity key, used a handful of times against a device on the user's own USB port — but do not reuse this for
 * anything where timing side channels matter.
 */
export function adbSignToken(token: Uint8Array, key: { n: bigint; d: bigint }): Uint8Array {
  if (token.length !== ADB_TOKEN_SIZE) throw new AdbError("protocol", `ADB auth tokens are ${ADB_TOKEN_SIZE} bytes, got ${token.length}`);
  const k = Math.ceil(key.n.toString(16).length / 2);
  const tLen = SHA1_DIGEST_INFO.length + token.length;
  if (k < tLen + 11) throw new AdbError("key", "RSA modulus too short");
  const em = new Uint8Array(k);
  em[1] = 0x01;
  em.fill(0xff, 2, k - tLen - 1);
  em[k - tLen - 1] = 0x00;
  em.set(SHA1_DIGEST_INFO, k - tLen);
  em.set(token, k - token.length);
  return bigintToBytesBE(modPow(bigintFromBytesBE(em), key.d, key.n), k);
}

// ---- handshake ------------------------------------------------------------------------------------------------------

/** Bulk endpoints of the ADB interface: `send` = one bulk OUT transfer, `receive` = one bulk IN transfer of up to maxLen. */
export interface AdbIo {
  send(bytes: Uint8Array): Promise<void>;
  receive(maxLen: number): Promise<Uint8Array>;
}

export interface AdbIdentifyOptions {
  /** Called once when the phone shows "Allow USB debugging?" for our key. */
  onPrompt?: () => void;
  /** Per transfer before the prompt (default 5000 ms). */
  timeoutMs?: number;
  /** How long to wait for the user to answer the prompt (default 60000 ms). */
  promptTimeoutMs?: number;
  /** Shown in the phone's prompt and in its list of authorised computers. */
  keyComment?: string;
  /** The host banner in our CNXN (default "host::omniforge\0"). */
  hostBanner?: string;
}

export interface AdbIdentity {
  banner: AdbBanner;
  /** The raw banner text the device sent. */
  bannerText: string;
  protocolVersion: number;
  maxPayload: number;
  /** none = no auth asked (ro.adb.secure=0); signature = our key was already trusted; public-key = the user just allowed it. */
  auth: "none" | "signature" | "public-key";
}

/** The only commands the handshake may send. */
export const ADB_HANDSHAKE_COMMANDS: ReadonlySet<number> = new Set([A_CNXN, A_AUTH]);

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new AdbError("timeout", message)), ms); });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

interface AdbMessage { header: AdbHeader; data: Uint8Array }

/**
 * Connect as an ADB host and return the device's banner. Sends CNXN; answers AUTH TOKEN with a signature from `key`;
 * if the device does not know the key, offers the public key once (the phone asks the user) and waits for CNXN.
 * Opens no stream.
 */
export async function adbIdentify(io: AdbIo, key: AdbRsaKey, opts: AdbIdentifyOptions = {}): Promise<AdbIdentity> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const promptTimeoutMs = opts.promptTimeoutMs ?? 60000;
  let waitMs = timeoutMs;
  let waitingForUser = false;
  let buf = new Uint8Array(0);

  const send = async (cmd: number, arg0: number, arg1: number, payload: Uint8Array | string) => {
    if (!ADB_HANDSHAKE_COMMANDS.has(cmd)) throw new AdbError("protocol", `refusing to send ${adbCommandName(cmd)}: only the CNXN/AUTH handshake is allowed`);
    const data = toBytes(payload);
    await withTimeout(io.send(adbHeader(cmd, arg0, arg1, data)), timeoutMs, `the device did not accept our ${adbCommandName(cmd)} message within ${timeoutMs} ms`);
    if (data.length) await withTimeout(io.send(data), timeoutMs, `the device did not accept our ${adbCommandName(cmd)} payload within ${timeoutMs} ms`);
  };
  const readExact = async (n: number, what: string): Promise<Uint8Array> => {
    let empty = 0;
    while (buf.length < n) {
      const msg = waitingForUser
        ? `nobody answered the “Allow USB debugging?” prompt on the phone within ${Math.round(waitMs / 1000)} s`
        : `the device did not send ${what} within ${waitMs} ms — is USB debugging enabled, and is no other adb server using the phone?`;
      const got = await withTimeout(io.receive(n - buf.length), waitMs, msg);
      if (!got.length) { if (++empty > 4) throw new AdbError("protocol", `the device kept sending empty transfers while we waited for ${what}`); continue; }
      empty = 0;
      const next = new Uint8Array(buf.length + got.length);
      next.set(buf); next.set(got, buf.length);
      buf = next;
    }
    const out = buf.slice(0, n);
    buf = buf.slice(n);
    return out;
  };
  const readMessage = async (): Promise<AdbMessage> => {
    const header = parseAdbHeader(await readExact(ADB_HEADER_LEN, "a message header"));
    if (header.dataLength > 1024 * 1024) throw new AdbError("malformed", `the device announced a ${header.dataLength}-byte payload`);
    const data = header.dataLength ? await readExact(header.dataLength, `the ${header.commandName} payload`) : new Uint8Array(0);
    if (header.dataCrc32 !== 0 && header.dataCrc32 !== adbChecksum(data))
      throw new AdbError("malformed", `${header.commandName} payload checksum mismatch`);
    return { header, data };
  };

  await send(A_CNXN, A_VERSION, MAX_PAYLOAD, opts.hostBanner ?? "host::omniforge\0");
  let auth: AdbIdentity["auth"] = "none";
  let signed = false;
  let offeredKey = false;
  for (let ignored = 0; ; ) {
    const { header, data } = await readMessage();
    if (header.command === A_CNXN) {
      const bannerText = new TextDecoder().decode(data).replace(/\0+$/, "");
      return { banner: parseAdbBanner(bannerText), bannerText, protocolVersion: header.arg0, maxPayload: header.arg1, auth };
    }
    if (header.command === A_AUTH) {
      if (header.arg0 !== ADB_AUTH_TOKEN) throw new AdbError("protocol", `unexpected AUTH type ${header.arg0} from the device`);
      if (!signed) {
        signed = true;
        auth = "signature";
        await send(A_AUTH, ADB_AUTH_SIGNATURE, 0, adbSignToken(data, key));
      } else if (!offeredKey) {
        offeredKey = true;
        auth = "public-key";
        await send(A_AUTH, ADB_AUTH_RSAPUBLICKEY, 0, androidPublicKey(key.n, key.e, opts.keyComment ?? "omniforge@browser"));
        waitingForUser = true;
        waitMs = promptTimeoutMs;
        opts.onPrompt?.();
      } else {
        throw new AdbError("denied", "the phone did not accept this computer's key — tap “Allow” on the “Allow USB debugging?” prompt, or revoke USB debugging authorisations and try again");
      }
      continue;
    }
    if (header.command === A_STLS) throw new AdbError("unsupported", "the device asked for a TLS (wireless debugging) connection, which this USB reader does not speak");
    // Leftovers from an earlier connection (OKAY/WRTE/CLSE for old streams): skip a few, never answer them.
    if (++ignored > 16) throw new AdbError("protocol", `the device keeps sending ${header.commandName} instead of finishing the handshake`);
  }
}

/** Turn a CNXN banner into a SensedDevice. */
export function adbToSensed(id: AdbIdentity, usb: { vendorId?: number; productId?: number; serial?: string; manufacturer?: string } = {}): SensedDevice {
  const b = id.banner;
  const serial = usb.serial || b.serial || undefined;
  const hex = (n?: number) => (n === undefined ? "????" : n.toString(16).padStart(4, "0"));
  const modes = ["ADB"];
  if (b.state && b.state !== "device") modes.push(b.state);
  const details: Record<string, string> = {};
  if (b.model) details.model = b.model;
  if (b.product) details.product = b.product;
  if (b.device) details.device = b.device;
  if (b.state) details.state = b.state;
  details["adb protocol"] = `0x${id.protocolVersion.toString(16).padStart(8, "0")}`;
  if (b.features.length) details.features = b.features.join(", ");
  const dev: SensedDevice = {
    id: `adb:${hex(usb.vendorId)}:${hex(usb.productId)}:${serial ?? b.device ?? "noserial"}`,
    name: [usb.manufacturer, b.model].filter(Boolean).join(" ") || b.model || b.product || "Android device",
    kind: /tablet|\btab\b/i.test(`${b.model ?? ""} ${b.props["ro.build.characteristics"] ?? ""}`) ? "tablet" : "phone",
    transport: "usb", via: ["adb"], modes, details,
    reasons: [`answered the ADB handshake (${id.auth === "none" ? "no authentication" : id.auth === "signature" ? "key already trusted" : "key allowed on the phone"})`],
  };
  if (usb.manufacturer) dev.vendor = usb.manufacturer;
  if (usb.vendorId !== undefined) dev.vendorId = usb.vendorId;
  if (usb.productId !== undefined) dev.productId = usb.productId;
  if (serial) dev.serial = serial;
  return dev;
}

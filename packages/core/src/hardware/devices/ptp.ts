/**
 * PTP (PIMA 15740 / ISO 15740 "Picture Transfer Protocol") over the USB Still Image Capture Device bulk transport,
 * which MTP (Media Transfer Protocol, PTP vendor extension 6) reuses. Pure and isomorphic: the web app hands
 * `readPtpIdentity` a WebUSB-backed `send`/`receive` pair for the camera or phone the user picked.
 *
 * Read-only by construction: the session runner can only issue GetDeviceInfo, OpenSession, CloseSession,
 * GetStorageIDs and GetStorageInfo (see `PTP_READ_ONLY_OPS`); it never touches objects, properties or storage.
 *
 * Code values cross-checked against libgphoto2's camlibs/ptp2/ptp.h (PTP_OC_*, PTP_RC_*, PTP_EC_*, PTP_DPC_*,
 * PTP_VENDOR_*, PTP_ST_*, PTP_FST_*, PTP_AC_*).
 */
import type { SensedDevice } from "./types";

// ---- errors ---------------------------------------------------------------------------------------------------------

export type PtpErrorKind = "truncated" | "malformed" | "too-large" | "timeout" | "response" | "protocol" | "not-allowed";

export class PtpError extends Error {
  readonly kind: PtpErrorKind;
  /** PTP response code when `kind === "response"`. */
  readonly responseCode?: number;
  constructor(kind: PtpErrorKind, message: string, responseCode?: number) {
    super(message);
    this.name = "PtpError";
    this.kind = kind;
    if (responseCode !== undefined) this.responseCode = responseCode;
  }
}

// ---- codes ----------------------------------------------------------------------------------------------------------

export const PTP_CONTAINER = { Command: 1, Data: 2, Response: 3, Event: 4 } as const;
export const PTP_HEADER_LEN = 12;

/** Standard PTP 1.0/1.1 operation codes plus the MTP ones (the MTP set is for naming only). */
export const PTP_OP = {
  Undefined: 0x1000, GetDeviceInfo: 0x1001, OpenSession: 0x1002, CloseSession: 0x1003, GetStorageIDs: 0x1004,
  GetStorageInfo: 0x1005, GetNumObjects: 0x1006, GetObjectHandles: 0x1007, GetObjectInfo: 0x1008, GetObject: 0x1009,
  GetThumb: 0x100a, DeleteObject: 0x100b, SendObjectInfo: 0x100c, SendObject: 0x100d, InitiateCapture: 0x100e,
  FormatStore: 0x100f, ResetDevice: 0x1010, SelfTest: 0x1011, SetObjectProtection: 0x1012, PowerDown: 0x1013,
  GetDevicePropDesc: 0x1014, GetDevicePropValue: 0x1015, SetDevicePropValue: 0x1016, ResetDevicePropValue: 0x1017,
  TerminateOpenCapture: 0x1018, MoveObject: 0x1019, CopyObject: 0x101a, GetPartialObject: 0x101b,
  InitiateOpenCapture: 0x101c, StartEnumHandles: 0x101d, EnumHandles: 0x101e, StopEnumHandles: 0x101f,
  GetVendorExtensionMaps: 0x1020, GetVendorDeviceInfo: 0x1021, GetResizedImageObject: 0x1022,
  GetFilesystemManifest: 0x1023, GetStreamInfo: 0x1024, GetStream: 0x1025,
  // MTP extensions (vendor extension 6)
  GetObjectPropsSupported: 0x9801, GetObjectPropDesc: 0x9802, GetObjectPropValue: 0x9803, SetObjectPropValue: 0x9804,
  GetObjectPropList: 0x9805, SetObjectPropList: 0x9806, GetInterdependentPropDesc: 0x9807, SendObjectPropList: 0x9808,
  GetObjectReferences: 0x9810, SetObjectReferences: 0x9811, UpdateDeviceFirmware: 0x9812, Skip: 0x9820,
} as const;

export const PTP_RESPONSE = {
  Undefined: 0x2000, OK: 0x2001, GeneralError: 0x2002, SessionNotOpen: 0x2003, InvalidTransactionID: 0x2004,
  OperationNotSupported: 0x2005, ParameterNotSupported: 0x2006, IncompleteTransfer: 0x2007, InvalidStorageID: 0x2008,
  InvalidObjectHandle: 0x2009, DevicePropNotSupported: 0x200a, InvalidObjectFormatCode: 0x200b, StoreFull: 0x200c,
  ObjectWriteProtected: 0x200d, StoreReadOnly: 0x200e, AccessDenied: 0x200f, NoThumbnailPresent: 0x2010,
  SelfTestFailed: 0x2011, PartialDeletion: 0x2012, StoreNotAvailable: 0x2013, SpecificationByFormatUnsupported: 0x2014,
  NoValidObjectInfo: 0x2015, InvalidCodeFormat: 0x2016, UnknownVendorCode: 0x2017, CaptureAlreadyTerminated: 0x2018,
  DeviceBusy: 0x2019, InvalidParentObject: 0x201a, InvalidDevicePropFormat: 0x201b, InvalidDevicePropValue: 0x201c,
  InvalidParameter: 0x201d, SessionAlreadyOpen: 0x201e, TransactionCancelled: 0x201f,
  SpecificationOfDestinationUnsupported: 0x2020, InvalidEnumHandle: 0x2021, NoStreamEnabled: 0x2022,
  InvalidDataSet: 0x2023,
  // MTP
  MTP_Undefined: 0xa800, MTP_InvalidObjectPropCode: 0xa801, MTP_InvalidObjectPropFormat: 0xa802,
  MTP_InvalidObjectPropValue: 0xa803, MTP_InvalidObjectReference: 0xa804, MTP_InvalidDataset: 0xa806,
  MTP_SpecificationByGroupUnsupported: 0xa807, MTP_SpecificationByDepthUnsupported: 0xa808,
  MTP_ObjectTooLarge: 0xa809, MTP_ObjectPropNotSupported: 0xa80a,
} as const;

export const PTP_EVENT = {
  Undefined: 0x4000, CancelTransaction: 0x4001, ObjectAdded: 0x4002, ObjectRemoved: 0x4003, StoreAdded: 0x4004,
  StoreRemoved: 0x4005, DevicePropChanged: 0x4006, ObjectInfoChanged: 0x4007, DeviceInfoChanged: 0x4008,
  RequestObjectTransfer: 0x4009, StoreFull: 0x400a, DeviceReset: 0x400b, StorageInfoChanged: 0x400c,
  CaptureComplete: 0x400d, UnreportedStatus: 0x400e,
  MTP_ObjectPropChanged: 0xc801, MTP_ObjectPropDescChanged: 0xc802, MTP_ObjectReferencesChanged: 0xc803,
} as const;

export const PTP_DEVICE_PROP = {
  Undefined: 0x5000, BatteryLevel: 0x5001, FunctionalMode: 0x5002, ImageSize: 0x5003, CompressionSetting: 0x5004,
  WhiteBalance: 0x5005, RGBGain: 0x5006, FNumber: 0x5007, FocalLength: 0x5008, FocusDistance: 0x5009,
  FocusMode: 0x500a, ExposureMeteringMode: 0x500b, FlashMode: 0x500c, ExposureTime: 0x500d,
  ExposureProgramMode: 0x500e, ExposureIndex: 0x500f, ExposureBiasCompensation: 0x5010, DateTime: 0x5011,
  CaptureDelay: 0x5012, StillCaptureMode: 0x5013, Contrast: 0x5014, Sharpness: 0x5015, DigitalZoom: 0x5016,
  EffectMode: 0x5017, BurstNumber: 0x5018, BurstInterval: 0x5019, TimelapseNumber: 0x501a,
  TimelapseInterval: 0x501b, FocusMeteringMode: 0x501c, UploadURL: 0x501d, Artist: 0x501e, CopyrightInfo: 0x501f,
  SupportedStreams: 0x5020, EnabledStreams: 0x5021, VideoFormat: 0x5022, VideoResolution: 0x5023,
  VideoQuality: 0x5024, VideoFrameRate: 0x5025, VideoContrast: 0x5026, VideoBrightness: 0x5027,
  // MTP device properties
  MTP_SynchronizationPartner: 0xd401, MTP_DeviceFriendlyName: 0xd402, MTP_VolumeLevel: 0xd403,
  MTP_DeviceIcon: 0xd405, MTP_PlaybackRate: 0xd410, MTP_PlaybackObject: 0xd411, MTP_PlaybackContainerIndex: 0xd412,
  MTP_SessionInitiatorInfo: 0xd406, MTP_PerceivedDeviceType: 0xd407,
} as const;

/**
 * Vendor extension IDs (the PTP/I3A registry; libgphoto2 ptp.h PTP_VENDOR_*). Sony 0x11 is "from traces" there
 * (observed on the A900), not from a standards paper. Olympus, Leica and Sigma have no registered ID; libgphoto2 uses
 * private pseudo IDs 0xfffe/0xfffd/0xfffc/0xfffb for them internally, which real devices never send.
 */
export const PTP_VENDOR_EXTENSION: Record<number, string> = {
  0x1: "Eastman Kodak", 0x2: "Seiko Epson", 0x3: "Agilent", 0x4: "Polaroid", 0x5: "Agfa-Gevaert",
  0x6: "Microsoft (MTP)", 0x7: "Equinox", 0x8: "Viewquest", 0x9: "STMicroelectronics", 0xa: "Nikon", 0xb: "Canon",
  0xc: "FotoNation", 0xd: "Pentax", 0xe: "Fujifilm", 0x11: "Sony", 0x12: "NDD Medical Technologies",
  0x1a: "Samsung", 0x1b: "Parrot", 0x1c: "Panasonic", 0xffffffff: "MTP (non-standard ID)",
};

export const PTP_STORAGE_TYPE: Record<number, string> = { 0: "Undefined", 1: "Fixed ROM", 2: "Removable ROM", 3: "Fixed RAM", 4: "Removable RAM" };
export const PTP_FILESYSTEM_TYPE: Record<number, string> = { 0: "Undefined", 1: "Generic flat", 2: "Generic hierarchical", 3: "DCF" };
export const PTP_ACCESS_CAPABILITY: Record<number, string> = { 0: "Read-write", 1: "Read-only", 2: "Read-only with object deletion" };

function invert(o: Record<string, number>): Map<number, string> {
  const m = new Map<number, string>();
  for (const [k, v] of Object.entries(o)) if (!m.has(v)) m.set(v, k);
  return m;
}
const OP_NAMES = invert(PTP_OP);
const RC_NAMES = invert(PTP_RESPONSE);
const EVENT_NAMES = invert(PTP_EVENT);
const PROP_NAMES = invert(PTP_DEVICE_PROP);
const hex4 = (n: number) => "0x" + n.toString(16).toUpperCase().padStart(4, "0");

function vendorRange(code: number): string | undefined {
  return (code & 0xf000) === 0x9000 || (code & 0xf000) === 0xa000 || (code & 0xf000) === 0xc000 || (code & 0xf000) === 0xd000
    ? "vendor" : undefined;
}
export function ptpOpName(code: number): string {
  return OP_NAMES.get(code) ?? `${vendorRange(code) ? "Vendor operation" : "Operation"} ${hex4(code)}`;
}
export function ptpResponseName(code: number): string {
  return RC_NAMES.get(code) ?? `${vendorRange(code) ? "Vendor response" : "Response"} ${hex4(code)}`;
}
export function ptpEventName(code: number): string {
  return EVENT_NAMES.get(code) ?? `${vendorRange(code) ? "Vendor event" : "Event"} ${hex4(code)}`;
}
export function ptpDevicePropName(code: number): string {
  return PROP_NAMES.get(code) ?? `${vendorRange(code) ? "Vendor property" : "Property"} ${hex4(code)}`;
}
export function ptpVendorExtensionName(id: number): string | undefined {
  return PTP_VENDOR_EXTENSION[id];
}

// ---- containers -----------------------------------------------------------------------------------------------------

const MAX_U32 = 0xffffffff;
function checkU32(v: number, what: string): void {
  if (!Number.isInteger(v) || v < 0 || v > MAX_U32) throw new PtpError("malformed", `${what} ${v} is not a u32`);
}
function checkU16(v: number, what: string): void {
  if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new PtpError("malformed", `${what} ${v} is not a u16`);
}

/** Encode any container (header + payload). */
export function encodePtpContainer(type: number, code: number, transactionId: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  checkU16(type, "container type"); checkU16(code, "code"); checkU32(transactionId, "transaction ID");
  const out = new Uint8Array(PTP_HEADER_LEN + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, true);
  dv.setUint16(4, type, true);
  dv.setUint16(6, code, true);
  dv.setUint32(8, transactionId, true);
  out.set(payload, PTP_HEADER_LEN);
  return out;
}

function paramsPayload(params: number[]): Uint8Array {
  if (params.length > 5) throw new PtpError("malformed", `a PTP container carries at most 5 parameters, got ${params.length}`);
  const p = new Uint8Array(params.length * 4);
  const dv = new DataView(p.buffer);
  params.forEach((v, i) => { checkU32(v, `parameter ${i + 1}`); dv.setUint32(i * 4, v, true); });
  return p;
}

/** A command container (type 1) with 0..5 u32 parameters. */
export function ptpCommand(code: number, transactionId: number, params: number[] = []): Uint8Array {
  return encodePtpContainer(PTP_CONTAINER.Command, code, transactionId, paramsPayload(params));
}
/** A response container (type 3) — what a device sends; used by tests and fakes. */
export function ptpResponse(code: number, transactionId: number, params: number[] = []): Uint8Array {
  return encodePtpContainer(PTP_CONTAINER.Response, code, transactionId, paramsPayload(params));
}

export interface PtpContainer {
  length: number;
  type: number;
  code: number;
  transactionId: number;
  /** u32 parameters for command/response/event containers; empty for data containers. */
  params: number[];
  payload: Uint8Array;
}

/** Parse one container. `bytes` may hold trailing bytes beyond the declared length (they are ignored). */
export function parsePtpContainer(bytes: Uint8Array): PtpContainer {
  if (bytes.length < PTP_HEADER_LEN) throw new PtpError("truncated", `PTP container needs ${PTP_HEADER_LEN} header bytes, got ${bytes.length}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = dv.getUint32(0, true);
  const type = dv.getUint16(4, true);
  const code = dv.getUint16(6, true);
  const transactionId = dv.getUint32(8, true);
  if (length < PTP_HEADER_LEN) throw new PtpError("malformed", `PTP container length ${length} is shorter than its header`);
  if (length > bytes.length) throw new PtpError("truncated", `PTP container declares ${length} bytes but only ${bytes.length} arrived`);
  if (type < 1 || type > 4) throw new PtpError("malformed", `unknown PTP container type ${type}`);
  const payload = bytes.subarray(PTP_HEADER_LEN, length);
  const params: number[] = [];
  if (type !== PTP_CONTAINER.Data) {
    if (payload.length % 4 !== 0 || payload.length > 20)
      throw new PtpError("malformed", `${type === PTP_CONTAINER.Event ? "event" : type === PTP_CONTAINER.Command ? "command" : "response"} container has ${payload.length} parameter bytes (expected 0..5 u32)`);
    const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    for (let i = 0; i < payload.length; i += 4) params.push(pv.getUint32(i, true));
  }
  return { length, type, code, transactionId, params, payload };
}

// ---- datasets -------------------------------------------------------------------------------------------------------

/** Bounds-checked little-endian reader for PTP datasets. */
export class PtpReader {
  private readonly dv: DataView;
  offset = 0;
  constructor(private readonly bytes: Uint8Array, private readonly what = "dataset") {
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  get remaining(): number { return this.bytes.length - this.offset; }
  private need(n: number, field: string): void {
    if (n > this.remaining) throw new PtpError("truncated", `${this.what}: ${field} needs ${n} bytes at offset ${this.offset}, only ${this.remaining} left`);
  }
  u8(field = "u8"): number { this.need(1, field); return this.dv.getUint8(this.offset++); }
  u16(field = "u16"): number { this.need(2, field); const v = this.dv.getUint16(this.offset, true); this.offset += 2; return v; }
  u32(field = "u32"): number { this.need(4, field); const v = this.dv.getUint32(this.offset, true); this.offset += 4; return v; }
  u64(field = "u64"): bigint { this.need(8, field); const v = this.dv.getBigUint64(this.offset, true); this.offset += 8; return v; }
  /** PTP string: u8 count of UCS-2 code units including the terminating NUL (0 = empty), then the code units. */
  string(field = "string"): string {
    const n = this.u8(`${field} length`);
    if (n === 0) return "";
    this.need(n * 2, field);
    let s = "";
    for (let i = 0; i < n; i++) {
      const c = this.dv.getUint16(this.offset + i * 2, true);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    this.offset += n * 2;
    return s;
  }
  private array<T>(size: number, read: () => T, field: string): T[] {
    const n = this.u32(`${field} count`);
    if (n * size > this.remaining) throw new PtpError("truncated", `${this.what}: ${field} claims ${n} elements (${n * size} bytes) but only ${this.remaining} bytes are left`);
    const out: T[] = new Array(n);
    for (let i = 0; i < n; i++) out[i] = read();
    return out;
  }
  arrayU16(field = "array"): number[] { return this.array(2, () => this.u16(field), field); }
  arrayU32(field = "array"): number[] { return this.array(4, () => this.u32(field), field); }
}

/** u64 → number when exactly representable; null otherwise (e.g. the all-ones "unknown" sentinel some devices send). */
export function u64ToNumber(v: bigint): number | null {
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : null;
}

export interface PtpDeviceInfo {
  standardVersion: number;
  vendorExtensionId: number;
  vendorExtensionVersion: number;
  vendorExtensionDesc: string;
  functionalMode: number;
  operationsSupported: number[];
  eventsSupported: number[];
  devicePropertiesSupported: number[];
  captureFormats: number[];
  imageFormats: number[];
  manufacturer: string;
  model: string;
  deviceVersion: string;
  serialNumber: string;
  /** Vendor extension 6 (or the 0xFFFFFFFF variant), or a description naming microsoft.com / MTP. */
  isMtp: boolean;
  vendorExtensionName?: string;
}

export function parseDeviceInfo(payload: Uint8Array): PtpDeviceInfo {
  const r = new PtpReader(payload, "DeviceInfo");
  const standardVersion = r.u16("StandardVersion");
  const vendorExtensionId = r.u32("VendorExtensionID");
  const vendorExtensionVersion = r.u16("VendorExtensionVersion");
  const vendorExtensionDesc = r.string("VendorExtensionDesc");
  const functionalMode = r.u16("FunctionalMode");
  const operationsSupported = r.arrayU16("OperationsSupported");
  const eventsSupported = r.arrayU16("EventsSupported");
  const devicePropertiesSupported = r.arrayU16("DevicePropertiesSupported");
  const captureFormats = r.arrayU16("CaptureFormats");
  const imageFormats = r.arrayU16("ImageFormats");
  const manufacturer = r.string("Manufacturer");
  const model = r.string("Model");
  const deviceVersion = r.string("DeviceVersion");
  const serialNumber = r.string("SerialNumber");
  const isMtp = vendorExtensionId === 6 || vendorExtensionId === 0xffffffff || /microsoft\.com|\bmtp\b/i.test(vendorExtensionDesc);
  const info: PtpDeviceInfo = {
    standardVersion, vendorExtensionId, vendorExtensionVersion, vendorExtensionDesc, functionalMode,
    operationsSupported, eventsSupported, devicePropertiesSupported, captureFormats, imageFormats,
    manufacturer, model, deviceVersion, serialNumber, isMtp,
  };
  const name = ptpVendorExtensionName(vendorExtensionId) ?? (isMtp ? "Microsoft (MTP)" : undefined);
  if (name && vendorExtensionId !== 0) info.vendorExtensionName = name;
  return info;
}

export function parseStorageIds(payload: Uint8Array): number[] {
  return new PtpReader(payload, "StorageIDs").arrayU32("StorageIDs");
}

/** Per the spec a StorageID whose low 16 bits are 0 names a logical store that is not present (e.g. an empty card slot). */
export const ptpStorageAvailable = (id: number) => (id & 0xffff) !== 0;

export interface PtpStorageInfo {
  storageType: number;
  filesystemType: number;
  accessCapability: number;
  /** Bytes; null when the u64 is above 2^53 (e.g. the all-ones "unknown" value). */
  maxCapacity: number | null;
  freeSpaceInBytes: number | null;
  /** 0xFFFFFFFF means "not used" (typical for MTP). */
  freeSpaceInImages: number;
  storageDescription: string;
  volumeLabel: string;
}

export function parseStorageInfo(payload: Uint8Array): PtpStorageInfo {
  const r = new PtpReader(payload, "StorageInfo");
  return {
    storageType: r.u16("StorageType"),
    filesystemType: r.u16("FilesystemType"),
    accessCapability: r.u16("AccessCapability"),
    maxCapacity: u64ToNumber(r.u64("MaxCapacity")),
    freeSpaceInBytes: u64ToNumber(r.u64("FreeSpaceInBytes")),
    freeSpaceInImages: r.u32("FreeSpaceInImages"),
    storageDescription: r.string("StorageDescription"),
    volumeLabel: r.string("VolumeLabel"),
  };
}

// ---- SensedDevice ---------------------------------------------------------------------------------------------------

export interface PtpStorage {
  id: number;
  available: boolean;
  info?: PtpStorageInfo;
  /** Why info is missing (unavailable store, operation not supported, error response). */
  note?: string;
}

const CAMERA_MAKERS = /\b(canon|nikon|fuji(film)?|panasonic|olympus|om digital|pentax|ricoh|leica|kodak|gopro|sigma|hasselblad|insta360|dji|casio|minolta|konica|phase one|blackmagic)\b/i;
const SONY_CAMERA_MODEL = /^(ILCE|ILME|ILCA|DSC|DSLR|SLT|NEX|ZV|FDR|HDR|PXW|ILX)-?/i;
const PHONE_MAKERS = /\b(apple|samsung|google|xiaomi|redmi|oneplus|huawei|honor|oppo|vivo|realme|motorola|lenovo|nokia|hmd|lg|htc|zte|nothing|fairphone|asus|sony|tcl|alcatel|meizu|blackberry|essential)\b/i;
const TABLET_MODEL = /\b(ipad|tablet|tab\b|galaxy tab|nexus (7|9|10)|pixel (c|tablet)|kindle|fire hd|mediapad|matepad)/i;
const MEDIA_PLAYER_MAKERS = /\b(sandisk|creative|iriver|cowon|archos|fiio)\b/i;

function hex4id(n?: number): string { return n === undefined ? "????" : n.toString(16).padStart(4, "0"); }

function formatBytes(n: number | null): string {
  if (n === null) return "unknown";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = n, i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

/** One line per storage, e.g. "Internal shared storage: 71.5 GB free of 118 GB (Fixed RAM, read-write)". */
export function describePtpStorage(s: PtpStorage): string {
  const label = s.info ? (s.info.storageDescription || s.info.volumeLabel || `Storage 0x${s.id.toString(16).padStart(8, "0")}`) : `Storage 0x${s.id.toString(16).padStart(8, "0")}`;
  if (!s.info) return `${label}: ${s.note ?? "no information"}`;
  const i = s.info;
  return `${label}: ${formatBytes(i.freeSpaceInBytes)} free of ${formatBytes(i.maxCapacity)} (${PTP_STORAGE_TYPE[i.storageType] ?? `type ${i.storageType}`}, ${(PTP_ACCESS_CAPABILITY[i.accessCapability] ?? `access ${i.accessCapability}`).toLowerCase()})`;
}

/** Decide camera / phone / tablet / media player for what a PTP/MTP DeviceInfo says, with the reasoning. */
export function classifyPtpDevice(info: PtpDeviceInfo): { kind: SensedDevice["kind"]; reasons: string[] } {
  const maker = info.manufacturer;
  const reasons: string[] = [];
  if (TABLET_MODEL.test(info.model)) { reasons.push(`model “${info.model}” names a tablet`); return { kind: "tablet", reasons }; }
  if (/\bsony\b/i.test(maker)) {
    if (SONY_CAMERA_MODEL.test(info.model) || !info.isMtp) { reasons.push(`Sony ${info.isMtp ? "camera model" : "PTP device"} “${info.model}”`); return { kind: "camera", reasons }; }
    reasons.push(`Sony device in MTP mode with a non-camera model “${info.model}”`); return { kind: "phone", reasons };
  }
  if (CAMERA_MAKERS.test(maker)) { reasons.push(`manufacturer “${maker}” makes cameras`); return { kind: "camera", reasons }; }
  if (MEDIA_PLAYER_MAKERS.test(maker)) { reasons.push(`manufacturer “${maker}” makes media players`); return { kind: "media-player", reasons }; }
  if (PHONE_MAKERS.test(maker)) { reasons.push(`manufacturer “${maker}” makes phones`); return { kind: "phone", reasons }; }
  if (info.isMtp) { reasons.push("MTP device from an unrecognised maker (most MTP devices are phones)"); return { kind: "phone", reasons }; }
  reasons.push("PTP still-image device"); return { kind: "camera", reasons };
}

export function ptpDeviceToSensed(info: PtpDeviceInfo, usb: { vendorId?: number; productId?: number }, storages: PtpStorage[] = []): SensedDevice {
  const { kind, reasons } = classifyPtpDevice(info);
  const mode = info.isMtp ? "MTP" : "PTP";
  reasons.unshift(`answered PTP GetDeviceInfo${info.isMtp ? " as an MTP device" : ""}`);
  const model = info.model.trim();
  const maker = info.manufacturer.trim();
  const brand = (maker.split(/\s+/)[0] ?? "").replace(/[.,]+$/, "");
  const name = !brand ? model || "PTP device" : model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`.trim();
  const details: Record<string, string> = {};
  if (model) details.model = model;
  if (info.deviceVersion) details.firmware = info.deviceVersion;
  const extName = info.vendorExtensionName ?? (info.vendorExtensionId ? `0x${info.vendorExtensionId.toString(16)}` : undefined);
  if (extName) details["vendor extension"] = `${extName}${info.vendorExtensionDesc ? ` — ${info.vendorExtensionDesc}` : ""}`;
  details["PTP version"] = (info.standardVersion / 100).toFixed(2);
  details["operations supported"] = String(info.operationsSupported.length);
  if (storages.length) details.storages = storages.map(describePtpStorage).join("; ");
  const dev: SensedDevice = {
    id: `ptp:${hex4id(usb.vendorId)}:${hex4id(usb.productId)}:${info.serialNumber || "noserial"}`,
    name, kind, transport: "usb", via: ["ptp"], modes: [mode], details, reasons,
  };
  if (maker) dev.vendor = maker;
  if (usb.vendorId !== undefined) dev.vendorId = usb.vendorId;
  if (usb.productId !== undefined) dev.productId = usb.productId;
  if (info.serialNumber) dev.serial = info.serialNumber;
  return dev;
}

// ---- session runner -------------------------------------------------------------------------------------------------

/** Bulk endpoints of the Still Image interface: `send` = bulk OUT transfer, `receive` = one bulk IN transfer of up to maxLen bytes. */
export interface PtpIo {
  send(bytes: Uint8Array): Promise<void>;
  receive(maxLen: number): Promise<Uint8Array>;
}

export interface PtpIdentityOptions {
  /** Per USB transfer (default 5000 ms). After a timeout the transfer may still be pending: close the device. */
  timeoutMs?: number;
  /** Bytes requested per bulk IN transfer (default 65536; keep it a multiple of the endpoint's packet size). */
  chunkSize?: number;
  /** Largest data phase accepted (default 1 MiB — identity datasets are a few KB). */
  maxDataBytes?: number;
  /** At most this many storages are queried (default 8). */
  maxStorages?: number;
  sessionId?: number;
  /** How often OpenSession is retried after DeviceBusy (default 2) and how long to wait in between (default 250 ms). */
  busyRetries?: number;
  busyDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PtpTranscriptEntry { op: string; params: number[]; response: string; dataBytes: number }

export interface PtpIdentity {
  deviceInfo: PtpDeviceInfo;
  storages: PtpStorage[];
  session: "opened" | "already-open" | "not-opened";
  warnings: string[];
  transcript: PtpTranscriptEntry[];
}

/** The only operations the runner will ever send. */
export const PTP_READ_ONLY_OPS: ReadonlySet<number> = new Set([
  PTP_OP.GetDeviceInfo, PTP_OP.OpenSession, PTP_OP.CloseSession, PTP_OP.GetStorageIDs, PTP_OP.GetStorageInfo,
]);

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PtpError("timeout", `the device did not answer ${what} within ${ms} ms — unplug and reconnect it, and make sure no other app (Photos, Image Capture, a file manager) has it open`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a); out.set(b, a.length);
  return out;
}

class PtpLink {
  private buf: Uint8Array = new Uint8Array(0);
  constructor(private io: PtpIo, private o: Required<Pick<PtpIdentityOptions, "timeoutMs" | "chunkSize" | "maxDataBytes">>) {}

  async send(b: Uint8Array, what: string): Promise<void> {
    await withTimeout(this.io.send(b), this.o.timeoutMs, `${what} (sending the command)`);
  }

  private async fill(n: number, what: string): Promise<void> {
    let empty = 0;
    while (this.buf.length < n) {
      const got = await withTimeout(this.io.receive(this.o.chunkSize), this.o.timeoutMs, what);
      if (!got.length) {
        // zero-length packets terminate transfers whose length is a multiple of the packet size; tolerate a few
        if (++empty > 4) throw new PtpError("protocol", `${what}: the device kept sending empty transfers`);
        continue;
      }
      empty = 0;
      this.buf = concat(this.buf, got);
    }
  }

  /** Read one whole container, across as many bulk IN transfers as it takes. */
  async readContainer(what: string): Promise<PtpContainer> {
    await this.fill(PTP_HEADER_LEN, what);
    const len = new DataView(this.buf.buffer, this.buf.byteOffset, 4).getUint32(0, true);
    if (len < PTP_HEADER_LEN) throw new PtpError("malformed", `${what}: container length ${len} is shorter than its header`);
    if (len > this.o.maxDataBytes + PTP_HEADER_LEN) throw new PtpError("too-large", `${what}: the device announced ${len} bytes, more than the ${this.o.maxDataBytes}-byte limit for identity data`);
    await this.fill(len, what);
    const c = parsePtpContainer(this.buf.subarray(0, len));
    const copy = { ...c, payload: c.payload.slice() };
    this.buf = this.buf.slice(len);
    return copy;
  }
}

interface TxResult { code: number; params: number[]; data?: Uint8Array }

/**
 * Talk to a PTP/MTP device and return its identity: GetDeviceInfo (allowed outside a session), then
 * OpenSession → GetStorageIDs → GetStorageInfo for each present store (at most `maxStorages`) → CloseSession.
 */
export async function readPtpIdentity(io: PtpIo, opts: PtpIdentityOptions = {}): Promise<PtpIdentity> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const link = new PtpLink(io, { timeoutMs, chunkSize: opts.chunkSize ?? 65536, maxDataBytes: opts.maxDataBytes ?? 1 << 20 });
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sessionId = opts.sessionId ?? 1;
  const warnings: string[] = [];
  const transcript: PtpTranscriptEntry[] = [];
  let tid = 0;

  async function transaction(op: number, params: number[] = []): Promise<TxResult> {
    if (!PTP_READ_ONLY_OPS.has(op)) throw new PtpError("not-allowed", `${ptpOpName(op)} is not one of the read-only identity operations`);
    const name = ptpOpName(op);
    const myTid = tid;
    await link.send(ptpCommand(op, myTid, params), name);
    let data: Uint8Array | undefined;
    for (let events = 0; ; ) {
      const c = await link.readContainer(name);
      if (c.type === PTP_CONTAINER.Event) {
        if (++events > 8) throw new PtpError("protocol", `${name}: too many event containers on the bulk pipe`);
        continue;
      }
      if (c.type === PTP_CONTAINER.Data) {
        if (data) throw new PtpError("protocol", `${name}: the device sent two data phases`);
        if (c.code !== op) warnings.push(`${name}: data container carries code ${hex4(c.code)}`);
        if (c.transactionId !== myTid) warnings.push(`${name}: data container has transaction ID ${c.transactionId}, expected ${myTid}`);
        data = c.payload;
        continue;
      }
      if (c.type !== PTP_CONTAINER.Response) throw new PtpError("protocol", `${name}: expected a response, got container type ${c.type}`);
      if (c.transactionId !== myTid) warnings.push(`${name}: response has transaction ID ${c.transactionId}, expected ${myTid}`);
      transcript.push({ op: name, params, response: ptpResponseName(c.code), dataBytes: data?.length ?? 0 });
      const r: TxResult = { code: c.code, params: c.params };
      if (data) r.data = data;
      return r;
    }
  }
  const fail = (op: number, code: number) => new PtpError("response", `${ptpOpName(op)} failed: the device answered ${ptpResponseName(code)} (${hex4(code)})`, code);

  let session: PtpIdentity["session"] = "not-opened";
  async function openSession(): Promise<boolean> {
    tid = 0; // OpenSession always uses transaction ID 0
    for (let attempt = 0; ; attempt++) {
      const r = await transaction(PTP_OP.OpenSession, [sessionId]);
      if (r.code === PTP_RESPONSE.DeviceBusy && attempt < (opts.busyRetries ?? 2)) { await sleep(opts.busyDelayMs ?? 250); continue; }
      tid = 1; // the first operation inside a session has transaction ID 1
      if (r.code === PTP_RESPONSE.OK) { session = "opened"; return true; }
      if (r.code === PTP_RESPONSE.SessionAlreadyOpen) { session = "already-open"; warnings.push("a session was already open (left over from an earlier connection); reusing it"); return true; }
      warnings.push(`OpenSession answered ${ptpResponseName(r.code)} — storage details skipped`);
      return false;
    }
  }

  // 1. GetDeviceInfo — session-less (session and transaction ID 0); some devices insist on a session first.
  let r = await transaction(PTP_OP.GetDeviceInfo);
  if (r.code === PTP_RESPONSE.SessionNotOpen) {
    if (!(await openSession())) throw fail(PTP_OP.GetDeviceInfo, r.code);
    r = await transaction(PTP_OP.GetDeviceInfo);
    tid++;
  }
  if (r.code !== PTP_RESPONSE.OK) throw fail(PTP_OP.GetDeviceInfo, r.code);
  if (!r.data) throw new PtpError("protocol", "GetDeviceInfo succeeded without a data phase");
  const deviceInfo = parseDeviceInfo(r.data);

  // 2. Storages, inside a session.
  const storages: PtpStorage[] = [];
  const supports = (op: number) => deviceInfo.operationsSupported.length === 0 || deviceInfo.operationsSupported.includes(op);
  let fatal: unknown;
  if (session !== "not-opened" || (await openSession())) {
    try {
      if (!supports(PTP_OP.GetStorageIDs)) warnings.push("the device does not list GetStorageIDs");
      else {
        const ids = await transaction(PTP_OP.GetStorageIDs);
        tid++;
        if (ids.code !== PTP_RESPONSE.OK || !ids.data) warnings.push(`GetStorageIDs answered ${ptpResponseName(ids.code)}`);
        else {
          const all = parseStorageIds(ids.data);
          if (all.filter(ptpStorageAvailable).length > (opts.maxStorages ?? 8)) warnings.push(`only the first ${opts.maxStorages ?? 8} storages were queried`);
          let asked = 0;
          for (const id of all) {
            if (!ptpStorageAvailable(id)) { storages.push({ id, available: false, note: "not present (empty slot)" }); continue; }
            if (asked >= (opts.maxStorages ?? 8)) break;
            asked++;
            if (!supports(PTP_OP.GetStorageInfo)) { storages.push({ id, available: true, note: "GetStorageInfo not supported" }); continue; }
            const si = await transaction(PTP_OP.GetStorageInfo, [id]);
            tid++;
            if (si.code === PTP_RESPONSE.OK && si.data) storages.push({ id, available: true, info: parseStorageInfo(si.data) });
            else storages.push({ id, available: true, note: si.code === PTP_RESPONSE.OperationNotSupported ? "GetStorageInfo not supported" : `GetStorageInfo answered ${ptpResponseName(si.code)}` });
          }
        }
      }
    } catch (e) {
      fatal = e;
    }
    // 3. CloseSession — skipped after a timeout (the pipe state is unknown and another wait would only add delay).
    if (!(fatal instanceof PtpError && fatal.kind === "timeout")) {
      try {
        const c = await transaction(PTP_OP.CloseSession);
        if (c.code !== PTP_RESPONSE.OK) warnings.push(`CloseSession answered ${ptpResponseName(c.code)}`);
      } catch (e) {
        if (!fatal) warnings.push(`CloseSession failed: ${(e as Error).message}`);
      }
    }
    if (fatal) throw fatal;
  }
  return { deviceInfo, storages, session, warnings, transcript };
}

/**
 * What an Apple app says about itself: an IPA (Payload/X.app) or a zipped .app for macOS. Reads the property lists, the code signature
 * and entitlements, the provisioning profile, privacy manifests and the bundled frameworks; runs nothing and verifies no signature.
 */
import type { ArchiveEntry } from "../archive.js";
import type { PlistValue } from "../../hardware/devices/plist.js";
import { isDict, readPlist, type PlistDict } from "./bplist.js";
import { readCms, readMachO, type CodeSignature, type MachOSlice } from "./codesign.js";
import { addressesIn, hermesVersion, keyShaped, redactList } from "./dex.js";
import { clip } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackageFinding, type PackageOptions, type PackagePermission, type PackageSdk } from "./types.js";

const MAX_NESTED_BYTES = 60_000_000;
const MAX_URLS = 1_000;
/** String constants read over all executables of the app. */
const MAX_STRING_BYTES = 64_000_000;

/* ---------------- tables ---------------- */

/** Info.plist keys under which an app states why it wants something: iOS and macOS ask the user before each of these. */
const USAGE: Record<string, string> = {
  NSCameraUsageDescription: "Take photos and record video", NSMicrophoneUsageDescription: "Record sound with the microphone", NSPhotoLibraryUsageDescription: "Read and change the photo library", NSPhotoLibraryAddUsageDescription: "Add photos to the library",
  NSLocationWhenInUseUsageDescription: "Know the location while the app is open", NSLocationAlwaysAndWhenInUseUsageDescription: "Know the location even when the app is not open", NSLocationAlwaysUsageDescription: "Know the location even when the app is not open (old iOS versions)", NSLocationUsageDescription: "Know the location",
  NSContactsUsageDescription: "Read the contacts", NSCalendarsUsageDescription: "Read and change calendars", NSCalendarsFullAccessUsageDescription: "Read and change calendars", NSCalendarsWriteOnlyAccessUsageDescription: "Add calendar events", NSRemindersUsageDescription: "Read and change reminders", NSRemindersFullAccessUsageDescription: "Read and change reminders",
  NSMotionUsageDescription: "Read movement and steps", NSHealthShareUsageDescription: "Read health data", NSHealthUpdateUsageDescription: "Add health data", NSHealthClinicalHealthRecordsShareUsageDescription: "Read medical records", NSSensorKitUsageDescription: "Read detailed sensor data", NSFallDetectionUsageDescription: "Learn about falls",
  NSBluetoothAlwaysUsageDescription: "Use Bluetooth", NSBluetoothPeripheralUsageDescription: "Use Bluetooth (old iOS versions)", NSLocalNetworkUsageDescription: "Find devices on the local network", NSNearbyInteractionUsageDescription: "Measure the distance to nearby devices", NFCReaderUsageDescription: "Read NFC tags",
  NSUserTrackingUsageDescription: "Track the person across other companies' apps and websites", NSFaceIDUsageDescription: "Use Face ID", NSSpeechRecognitionUsageDescription: "Turn speech into text", NSSiriUsageDescription: "Work with Siri", NSAppleMusicUsageDescription: "Read the music library and what is played", NSHomeKitUsageDescription: "Control devices at home", NSVideoSubscriberAccountUsageDescription: "Know the TV provider account", NSFocusStatusUsageDescription: "See whether a Focus is on", NSIdentityUsageDescription: "Ask for identity details from Wallet", NSWorldSensingUsageDescription: "Sense the surroundings", NSHandsTrackingUsageDescription: "Follow the hands",
  NSAppleEventsUsageDescription: "Control other apps", NSSystemAdministrationUsageDescription: "Change system settings as an administrator", NSDesktopFolderUsageDescription: "Read files on the desktop", NSDocumentsFolderUsageDescription: "Read files in Documents", NSDownloadsFolderUsageDescription: "Read files in Downloads", NSRemovableVolumesUsageDescription: "Read files on external drives", NSNetworkVolumesUsageDescription: "Read files on network drives", NSFileProviderDomainUsageDescription: "Read files that a cloud service manages", NSScreenCaptureUsageDescription: "Record the screen", NSAudioCaptureUsageDescription: "Record sound that other apps play",
};
/** Entitlements: "!" marks one that reaches private data or weakens protection. */
const ENTITLEMENTS: Record<string, string> = {
  "aps-environment": "Receive push notifications", "com.apple.developer.associated-domains": "Open links to its own websites", "com.apple.security.application-groups": "Share data with the same maker's other apps", "keychain-access-groups": "Share stored passwords with the same maker's other apps", "application-identifier": "", "com.apple.application-identifier": "", "com.apple.developer.team-identifier": "",
  "com.apple.developer.icloud-services": "Store data in iCloud", "com.apple.developer.icloud-container-identifiers": "Store data in iCloud", "com.apple.developer.ubiquity-kvstore-identifier": "Keep settings in iCloud", "com.apple.developer.healthkit": "!Use health data", "com.apple.developer.homekit": "!Control devices at home", "com.apple.developer.nfc.readersession.formats": "Read NFC tags", "com.apple.developer.in-app-payments": "Take payments with Apple Pay", "com.apple.developer.applesignin": "Offer Sign in with Apple", "com.apple.developer.siri": "Work with Siri", "com.apple.developer.carplay-audio": "Work in CarPlay",
  "com.apple.developer.networking.networkextension": "!Filter or route network traffic", "com.apple.developer.networking.vpn.api": "!Set up a VPN", "com.apple.developer.networking.wifi-info": "See the Wi-Fi network's name", "com.apple.developer.networking.multicast": "Find devices on the local network", "com.apple.developer.networking.HotspotConfiguration": "Join Wi-Fi networks", "com.apple.developer.family-controls": "!See and limit what apps and sites a family member uses", "com.apple.developer.usernotifications.critical-alerts": "Sound alerts even in silent mode", "com.apple.developer.usernotifications.time-sensitive": "Send notifications that get past a Focus", "com.apple.developer.location.push": "!Know the location when a push message arrives", "com.apple.developer.authentication-services.autofill-credential-provider": "!Fill in passwords in other apps", "com.apple.developer.kernel.increased-memory-limit": "Use more memory", "com.apple.developer.endpoint-security.client": "!Watch what every program on the Mac does", "com.apple.developer.system-extension.install": "!Install system extensions",
  "com.apple.security.app-sandbox": "Runs in the macOS sandbox", "com.apple.security.network.client": "Use the internet", "com.apple.security.network.server": "Accept network connections", "com.apple.security.files.user-selected.read-only": "Read files the user picks", "com.apple.security.files.user-selected.read-write": "Read and change files the user picks", "com.apple.security.files.downloads.read-write": "Read and change files in Downloads", "com.apple.security.files.all": "!Read and change all files", "com.apple.security.device.camera": "!Use the camera", "com.apple.security.device.audio-input": "!Use the microphone", "com.apple.security.device.microphone": "!Use the microphone", "com.apple.security.device.usb": "Use USB devices", "com.apple.security.device.bluetooth": "Use Bluetooth", "com.apple.security.personal-information.location": "!Know the location", "com.apple.security.personal-information.addressbook": "!Read the contacts", "com.apple.security.personal-information.calendars": "!Read and change calendars", "com.apple.security.personal-information.photos-library": "!Read the photo library", "com.apple.security.automation.apple-events": "!Control other apps", "com.apple.security.print": "Print",
  "com.apple.security.cs.allow-jit": "Make code while it runs (JIT)", "com.apple.security.cs.allow-unsigned-executable-memory": "!Run code that nobody signed, from memory", "com.apple.security.cs.disable-library-validation": "!Load libraries signed by others", "com.apple.security.cs.allow-dyld-environment-variables": "!Let environment variables add libraries at start", "com.apple.security.cs.disable-executable-page-protection": "!Change its own code while it runs", "com.apple.security.cs.debugger": "!Attach to other programs as a debugger", "get-task-allow": "!Let a debugger attach", "com.apple.security.get-task-allow": "!Let a debugger attach",
};
const BACKGROUND: Record<string, string> = { audio: "play or record sound", location: "follow the location", voip: "take internet calls", fetch: "fetch content", "remote-notification": "wake up for push messages", processing: "do long work", "bluetooth-central": "talk to Bluetooth devices", "bluetooth-peripheral": "act as a Bluetooth device", "external-accessory": "talk to accessories", "nearby-interaction": "measure distances to devices", "push-to-talk": "push to talk", "newsstand-content": "download magazines" };
const EXTENSIONS: Record<string, string> = { "com.apple.share-services": "Share sheet", "com.apple.ui-services": "Action in the share sheet", "com.apple.widgetkit-extension": "Widgets", "com.apple.widget-extension": "Widget (old style)", "com.apple.usernotifications.service": "Changes push notifications before they show", "com.apple.usernotifications.content-extension": "Draws notifications", "com.apple.keyboard-service": "Keyboard", "com.apple.intents-service": "Siri and Shortcuts", "com.apple.intents-ui-service": "Siri and Shortcuts (screens)", "com.apple.appintents-extension": "Shortcuts actions", "com.apple.photo-editing": "Photo editing", "com.apple.Safari.web-extension": "Safari extension", "com.apple.Safari.extension": "Safari extension", "com.apple.Safari.content-blocker": "Safari content blocker", "com.apple.networkextension.packet-tunnel": "VPN", "com.apple.networkextension.filter-data": "Network filter", "com.apple.networkextension.app-proxy": "Network proxy", "com.apple.networkextension.dns-proxy": "DNS proxy", "com.apple.callkit.call-directory": "Caller ID and call blocking", "com.apple.identitylookup.message-filter": "Filters text messages", "com.apple.fileprovider-nonui": "Files from a cloud service", "com.apple.authentication-services-credential-provider-ui": "Password filling", "com.apple.broadcast-services-upload": "Screen broadcast", "com.apple.message-payload-provider": "iMessage app", "com.apple.quicklook.preview": "File previews", "com.apple.quicklook.thumbnail": "File thumbnails", "com.apple.FinderSync": "Finder", "com.apple.spotlight.import": "Spotlight search" };

interface Sdk { name: string; category: PackageSdk["category"]; /** Framework, library, resource-bundle or Swift module names. */ names: string[]; /** Objective-C class names in the main program. */ classes: string[]; /** Files in the app. */ files?: RegExp; /** Info.plist keys. */ keys?: string[]; /** URL schemes the SDK has the app register. */ scheme?: RegExp; /** Linked system library. */ links?: RegExp }
const sdk = (name: string, category: Sdk["category"], names = "", classes = "", more: Pick<Sdk, "files" | "keys" | "scheme" | "links"> = {}): Sdk => ({ name, category, names: names ? names.split("|") : [], classes: classes ? classes.split(" ") : [], ...more });
export const APPLE_SDKS: Sdk[] = [
  // how the app is built
  sdk("Swift", "language", "libswiftCore", "", { links: /\/libswiftCore\.dylib$/ }), sdk("SwiftUI", "ui", "", "", { links: /\/SwiftUI\.framework\// }), sdk("Flutter", "framework", "Flutter|FlutterMacOS", "FlutterViewController", { files: /flutter_assets\// }), sdk("React Native", "framework", "React|ReactCommon|React-Core|ReactNative", "RCTBridge RCTRootView", { files: /^main\.jsbundle$/ }), sdk("Hermes", "language", "hermes|hermesvm"), sdk("Expo", "framework", "ExpoModulesCore|Expo", "EXAppDelegateWrapper", { files: /^(?:EXConstants\.bundle|Expo\.plist)/ }),
  sdk("Apache Cordova", "framework", "Cordova", "CDVViewController", { files: /^(?:Resources\/)?www\/cordova\.js$/ }), sdk("Capacitor", "framework", "Capacitor|CapacitorCordova", "CAPBridgeViewController", { files: /^capacitor\.config\.json$/ }), sdk("Xamarin / .NET for Apple platforms", "framework", "Mono|libmonosgen-2.0|libcoreclr", "", { files: /(?:^|\/)(?:Xamarin\.iOS|Microsoft\.iOS|Microsoft\.MacCatalyst|Microsoft\.macOS)\.dll$/ }), sdk(".NET MAUI", "framework", "", "", { files: /(?:^|\/)Microsoft\.Maui(?:\.Controls)?\.dll$/ }), sdk("NativeScript", "framework", "NativeScript|TNSWidgets"), sdk("Kotlin Multiplatform", "framework", "ComposeApp|KotlinRuntime", "KotlinBase"),
  sdk("Electron", "framework", "Electron Framework"), sdk("Chromium Embedded Framework", "framework", "Chromium Embedded Framework"), sdk("Qt", "framework", "QtCore"), sdk("Sparkle updater", "other", "Sparkle", "", { keys: ["SUFeedURL"] }), sdk("Squirrel updater", "other", "Squirrel"),
  sdk("Unity", "game-engine", "UnityFramework", "UnityAppController", { files: /^(?:Contents\/Resources\/)?Data\/(?:globalgamemanagers|data\.unity3d)$/ }), sdk("Unreal Engine", "game-engine", "", "", { files: /(?:^|\/)(?:cookeddata\/|uecommandline\.txt$|ue4commandline\.txt$)/ }), sdk("Godot", "game-engine", "", "GodotViewController", { files: /^[^/]+\.pck$/ }), sdk("Cocos2d-x", "game-engine", "cocos2d", "CCDirector CCDirectorCaller"),
  // networking and data
  sdk("Alamofire", "networking", "Alamofire"), sdk("AFNetworking", "networking", "AFNetworking", "AFHTTPSessionManager AFURLSessionManager"), sdk("Moya", "networking", "Moya"), sdk("Apollo GraphQL", "networking", "Apollo|ApolloAPI"), sdk("Starscream", "networking", "Starscream"), sdk("Socket.IO", "networking", "SocketIO"), sdk("gRPC", "networking", "grpc|gRPC-Core|GRPC", "GRPCCall"), sdk("Protocol Buffers", "other", "SwiftProtobuf|Protobuf", "GPBMessage"),
  sdk("Realm", "database", "Realm|RealmSwift", "RLMRealm"), sdk("GRDB", "database", "GRDB"), sdk("FMDB", "database", "FMDB", "FMDatabase"), sdk("SQLCipher", "database", "SQLCipher"), sdk("MMKV", "database", "MMKV", "MMKV"), sdk("Supabase", "database", "Supabase"),
  sdk("RxSwift", "framework", "RxSwift"), sdk("Composable Architecture", "framework", "ComposableArchitecture"),
  // screens and media
  sdk("SnapKit", "ui", "SnapKit"), sdk("Lottie", "ui", "Lottie", "LOTAnimationView"), sdk("SDWebImage", "media", "SDWebImage", "SDWebImageManager"), sdk("Kingfisher", "media", "Kingfisher"), sdk("Nuke", "media", "Nuke"), sdk("WebRTC", "media", "WebRTC|LiveKitWebRTC", "RTCPeerConnection"), sdk("Agora", "media", "AgoraRtcKit|AgoraRtcEngineKit", "AgoraRtcEngineKit"), sdk("Twilio", "media", "TwilioVideo|TwilioVoice"), sdk("LiveKit", "media", "LiveKit|LiveKitClient"), sdk("FFmpeg", "media", "libavcodec|ffmpegkit|Libavcodec", "FFmpegKit"), sdk("OpenCV", "media", "opencv2"), sdk("VLC", "media", "MobileVLCKit|VLCKit", "VLCMediaPlayer"),
  // Google and Firebase
  sdk("Firebase", "other", "FirebaseCore|FirebaseCoreInternal", "FIRApp", { files: /^(?:Contents\/Resources\/)?GoogleService-Info\.plist$/ }), sdk("Google Analytics for Firebase", "analytics", "FirebaseAnalytics|GoogleAppMeasurement", "FIRAnalytics APMMeasurement"), sdk("Firebase Crashlytics", "crash-reporting", "FirebaseCrashlytics", "FIRCrashlytics"), sdk("Firebase Cloud Messaging", "push", "FirebaseMessaging", "FIRMessaging"), sdk("Firebase Authentication", "auth", "FirebaseAuth", "FIRAuth"), sdk("Cloud Firestore", "database", "FirebaseFirestore|FirebaseFirestoreInternal", "FIRFirestore"), sdk("Firebase Realtime Database", "database", "FirebaseDatabase", "FIRDatabase"), sdk("Firebase Remote Config", "other", "FirebaseRemoteConfig", "FIRRemoteConfig"), sdk("Firebase Performance", "analytics", "FirebasePerformance", "FIRPerformance"),
  sdk("Google Mobile Ads (AdMob)", "ads", "GoogleMobileAds", "GADMobileAds", { keys: ["GADApplicationIdentifier"] }), sdk("Google consent form (UMP)", "ads", "UserMessagingPlatform", "UMPConsentInformation"), sdk("Google Maps", "maps", "GoogleMaps|GoogleMapsBase", "GMSServices"), sdk("Google Sign-In", "auth", "GoogleSignIn", "GIDSignIn", { scheme: /^com\.googleusercontent\.apps\./ }), sdk("ML Kit", "ai", "MLKitCommon|MLKitVision", "MLKModelManager"),
  // crash reports and analytics
  sdk("Sentry", "crash-reporting", "Sentry|SentrySwiftUI", "SentryClient SentryHub"), sdk("Bugsnag", "crash-reporting", "Bugsnag", "BugsnagClient"), sdk("Instabug", "crash-reporting", "Instabug|InstabugSDK", "Instabug"), sdk("Datadog", "crash-reporting", "DatadogCore|Datadog"), sdk("New Relic", "crash-reporting", "NewRelic", "NewRelicAgent NewRelic"), sdk("Visual Studio App Center", "crash-reporting", "AppCenter|AppCenterCrashes", "MSACAppCenter MSAppCenter"), sdk("Embrace", "crash-reporting", "Embrace|EmbraceIO"),
  sdk("Adjust", "analytics", "Adjust|AdjustSdk|AdjustSigSdk", "ADJConfig"), sdk("AppsFlyer", "analytics", "AppsFlyerLib", "AppsFlyerLib"), sdk("Branch", "analytics", "BranchSDK|Branch", "BranchUniversalObject"), sdk("Kochava", "analytics", "KochavaTracker|KochavaCore", "KVATracker"), sdk("Singular", "analytics", "Singular", "SingularConfig"), sdk("Amplitude", "analytics", "Amplitude|AmplitudeSwift|AmplitudeCore", "AMPIdentify"), sdk("Mixpanel", "analytics", "Mixpanel", "MixpanelPeople"), sdk("Segment", "analytics", "Segment", "SEGAnalytics"), sdk("PostHog", "analytics", "PostHog", "PostHogSDK PHGPostHog"), sdk("Flurry", "analytics", "Flurry_iOS_SDK|FlurryAnalytics", "Flurry"), sdk("Microsoft Clarity (session replay)", "analytics", "Clarity"), sdk("FullStory (session replay)", "analytics", "FullStory", "FSReplay"), sdk("UXCam (session replay)", "analytics", "UXCam", "UXCam"), sdk("Facebook SDK", "analytics", "FBSDKCoreKit|FacebookCore|FBSDKLoginKit|FacebookLogin", "FBSDKApplicationDelegate", { keys: ["FacebookAppID"], scheme: /^fb\d{5,}/ }),
  sdk("Braze", "push", "BrazeKit|Appboy_iOS_SDK", "Appboy"), sdk("CleverTap", "push", "CleverTapSDK", "CleverTap"), sdk("MoEngage", "push", "MoEngageSDK|MoEngageCore", "MoEngage"), sdk("OneSignal", "push", "OneSignalFramework|OneSignal|OneSignalCore", "OneSignal"), sdk("Airship", "push", "AirshipKit|AirshipCore", "UAirship"),
  // ads
  sdk("Meta Audience Network", "ads", "FBAudienceNetwork", "FBAdView FBInterstitialAd"), sdk("AppLovin", "ads", "AppLovinSDK", "ALSdk", { keys: ["AppLovinSdkKey"] }), sdk("Unity Ads", "ads", "UnityAds", "UnityAds"), sdk("ironSource", "ads", "IronSource", "IronSource"), sdk("Vungle (Liftoff)", "ads", "VungleAdsSDK|VungleSDK", "VungleSDK"), sdk("Chartboost", "ads", "ChartboostSDK", "CHBInterstitial"), sdk("InMobi", "ads", "InMobiSDK", "IMSdk"), sdk("Pangle (TikTok)", "ads", "PAGAdSDK|BUAdSDK", "PAGSdk BUAdSDKManager"),
  // payments, sign-in, support
  sdk("Apple in-app purchases (StoreKit)", "payments", "", "", { links: /\/StoreKit\.framework\// }), sdk("Stripe", "payments", "Stripe|StripeCore|StripePaymentSheet|StripePayments", "STPAPIClient"), sdk("RevenueCat", "payments", "RevenueCat|Purchases", "RCPurchases"), sdk("Braintree", "payments", "Braintree|BraintreeCore", "BTAPIClient"), sdk("PayPal", "payments", "PayPalCheckout|PayPalNativePayments", "PayPalMobile"), sdk("Adyen", "payments", "Adyen|AdyenCore"), sdk("Klarna", "payments", "KlarnaMobileSDK"), sdk("Adapty", "payments", "Adapty"), sdk("Qonversion", "payments", "Qonversion"), sdk("Superwall", "payments", "SuperwallKit"),
  sdk("Auth0", "auth", "Auth0"), sdk("Microsoft sign-in (MSAL)", "auth", "MSAL", "MSALPublicClientApplication", { scheme: /^msauth\./ }), sdk("AppAuth", "auth", "AppAuth|AppAuthCore", "OIDAuthState"), sdk("Zendesk", "other", "ZendeskCoreSDK|ZendeskSDK|SupportSDK"), sdk("Intercom", "other", "Intercom", "Intercom", { keys: ["IntercomAppId"] }),
  // maps, AI, security
  sdk("Mapbox", "maps", "MapboxMaps|Mapbox|MapboxCommon", "MGLMapView", { keys: ["MBXAccessToken", "MGLMapboxAccessToken"] }), sdk("MapLibre", "maps", "MapLibre", "MLNMapView"), sdk("TensorFlow Lite / LiteRT", "ai", "TensorFlowLite|TensorFlowLiteC", "TFLInterpreter"), sdk("Core ML", "ai", "", "", { links: /\/CoreML\.framework\//, files: /\.mlmodelc\// }), sdk("ONNX Runtime", "ai", "onnxruntime", "ORTSession"), sdk("MediaPipe", "ai", "MediaPipeTasksCommon|MediaPipeTasksVision"), sdk("llama.cpp", "ai", "llama|ggml|libllama"), sdk("WhisperKit", "ai", "WhisperKit"),
  sdk("CryptoSwift", "security", "CryptoSwift"), sdk("OpenSSL", "security", "OpenSSL|openssl|libcrypto|libssl"), sdk("TrustKit (certificate pinning)", "security", "TrustKit", "TSKPinningValidator"),
  sdk("Flipper (debugging tool)", "other", "FlipperKit|Flipper", "FlipperClient"), sdk("Reveal (debugging tool)", "other", "RevealServer", "IBARevealServer"), sdk("FLEX (debugging tool)", "other", "FLEX", "FLEXManager"),
];

/* ---------------- helpers ---------------- */

const str = (v: PlistValue | undefined): string | undefined => (typeof v === "string" ? clip(v, 2000) || undefined : typeof v === "number" || typeof v === "bigint" ? String(v) : undefined);
const list = (v: PlistValue | undefined, max = 200): PlistValue[] => (Array.isArray(v) ? v.slice(0, max) : []);
const texts = (v: PlistValue | undefined, max = 200): string[] => list(v, max).map(str).filter((s): s is string => !!s);
const dict = (v: PlistValue | undefined): PlistDict => (isDict(v) ? v : {});
const some = (l: string[], n = 10) => `${l.slice(0, n).join(", ")}${l.length > n ? ` and ${l.length - n} more` : ""}`;

/** A property list as JSON text, up to `limit` characters. Written piece by piece: shared values can make the whole far larger than the file. */
export function plistToJson(v: PlistValue, limit = 1_000_000): string {
  const out: string[] = []; let size = 0; const add = (s: string) => { size += s.length; out.push(s); };
  const walk = (x: PlistValue, pad: string) => {
    if (x instanceof Uint8Array) add(`"<${x.length} bytes of data>"`);
    else if (typeof x === "bigint") add(`"${x}"`);
    else if (Array.isArray(x)) { add("["); for (let i = 0; i < x.length && size <= limit; i++) { add(`${i ? "," : ""}\n${pad}  `); walk(x[i]!, `${pad}  `); } add(x.length ? `\n${pad}]` : "]"); }
    else if (isDict(x)) { add("{"); let i = 0; for (const [k, y] of Object.entries(x)) { if (size > limit) break; add(`${i++ ? "," : ""}\n${pad}  ${JSON.stringify(clip(k, 10_000))}: `); walk(y, `${pad}  `); } add(i ? `\n${pad}}` : "}"); }
    else add(JSON.stringify(typeof x === "string" ? clip(x, 100_000) : x));
  };
  walk(v, ""); if (size > limit) add("\n… the rest was left out: too long"); return `${out.join("")}\n`;
}

/** Swift module of a mangled class name: "_TtC7MyShop4Cart" → "MyShop". */
function swiftModule(name: string): string | undefined { const m = /^_Tt[A-Z]+(\d{1,3})/.exec(name); if (!m) return undefined; const n = Number(m[1]), s = name.slice(m[0].length, m[0].length + n); return s.length === n && /^\w+$/.test(s) ? s : undefined; }

/** Where the app is inside the archive: the outermost .app folder, or the root when a zipped .app lost its folder name. */
function findApp(entries: ArchiveEntry[]): { root: string; mac: boolean; name: string; others: number } | null {
  const found = new Map<string, { root: string; mac: boolean; name: string }>();
  for (const { path } of entries) {
    if (path.startsWith("__MACOSX/")) continue;
    const m = /^((?:[^/]+\/)*?([^/]+)\.app\/)(Contents\/)?Info\.plist$/.exec(path); if (m && !/\.(?:app|framework|bundle|appex)\/./.test(m[1]!)) found.set(m[1]!, { root: m[1]!, mac: !!m[3], name: m[2]! });
  }
  const has = (p: string) => entries.some((e) => e.path === p || p.endsWith("/") && e.path.startsWith(p));
  if (!found.size && has("Contents/Info.plist") && has("Contents/MacOS/")) found.set("", { root: "", mac: true, name: "" });
  if (!found.size && has("Info.plist") && (has("_CodeSignature/") || has("embedded.mobileprovision"))) found.set("", { root: "", mac: false, name: "" });
  const all = [...found.values()].sort((a, b) => Number(b.root.startsWith("Payload/")) - Number(a.root.startsWith("Payload/")) || a.root.split("/").length - b.root.split("/").length);
  return all[0] ? { ...all[0], others: all.length - 1 } : null;
}

const enc = new TextEncoder();

/**
 * Analyse an IPA or a zipped .app from its unpacked files. Returns null when there is no app in them. Damage is reported in
 * `limitations`; it never throws. Device ids from a provisioning profile are counted, never returned.
 *
 * `nestedFiles` holds property lists as JSON, readable JavaScript and key-shaped strings from the code. They are raw, like any file of
 * the package: the caller scans them for secrets and redacts them before storing.
 */
export function analyzeApple(entries: ArchiveEntry[], o: PackageOptions = {}): PackageAnalysis | null {
  const at = findApp(entries); if (!at) return null;
  const { root, mac } = at, base = mac ? `${root}Contents/` : root, out = emptyPackage(mac ? "macos" : "ios", mac ? "macOS app" : root.startsWith("Payload/") ? "iOS app (IPA)" : "iOS app");
  /** Files of the app, by their path inside it. */
  const files = new Map<string, ArchiveEntry>(); for (const e of entries) if (e.path.startsWith(root)) files.set(e.path.slice(root.length), e);
  const inner = mac ? "Contents/" : "", resources = mac ? "Contents/Resources/" : "";
  if (at.others) out.limitations.push(`The archive holds ${at.others + 1} apps; only ${root} was read.`);
  const fact = (key: string, label: string, value: string | undefined, source: string) => { if (value) out.facts.push({ key, label, value: clip(value, 500), source }); };
  const finding = (severity: PackageFinding["severity"], title: string, detail: string, source: string) => { if (!out.findings.some((f) => f.title === title && f.source === source)) out.findings.push({ area: "security", severity, title, detail, source }); };
  let nested = 0;
  const keep = (path: string, data: Uint8Array) => { if (nested + data.length > (o.maxNestedBytes ?? MAX_NESTED_BYTES)) { if (!out.limitations.includes("Some files were not read further: too large together.")) out.limitations.push("Some files were not read further: too large together."); return; } nested += data.length; out.nestedFiles.push({ path, bytes: data.length, data }); };
  const plist = (e: ArchiveEntry | undefined): PlistDict | undefined => { if (!e) return undefined; try { return dict(readPlist(e.data)); } catch { return undefined; } };
  const url = (u: string, source: string) => { if (out.urls.length < MAX_URLS) out.urls.push({ url: u, source }); };

  /* ---- Info.plist ---- */
  const infoEntry = files.get(`${inner}Info.plist`)!, source = infoEntry.path; let info: PlistDict = {};
  try { info = dict(readPlist(infoEntry.data)); keep(`decoded/${source}.json`, enc.encode(plistToJson(info))); } catch (e) { out.limitations.push(`Info.plist could not be read: ${(e as Error).message}.`); }
  out.name = str(info.CFBundleDisplayName) ?? str(info.CFBundleName) ?? (at.name || undefined);
  const platform = str(info.DTPlatformName); if (!mac && platform === "appletvos") out.label = "tvOS app"; else if (!mac && platform === "xros") out.label = "visionOS app"; else if (!mac && platform === "watchos") out.label = "watchOS app"; else if (!mac && platform === "iphonesimulator") out.label = "iOS app for the simulator";
  fact("bundleId", "Bundle ID", str(info.CFBundleIdentifier), source); fact("version", "Version", str(info.CFBundleShortVersionString), source); fact("build", "Build", str(info.CFBundleVersion), source);
  fact("minOs", mac ? "Oldest macOS version" : "Oldest iOS version", str(info.MinimumOSVersion) ?? str(info.LSMinimumSystemVersion), source); fact("sdk", "Built with", str(info.DTSDKName), source); fact("category", "Category", str(info.LSApplicationCategoryType)?.replace("public.app-category.", ""), source);
  fact("devices", "Made for", list(info.UIDeviceFamily).map((d) => ({ 1: "iPhone", 2: "iPad", 3: "Apple TV", 4: "Apple Watch", 7: "Apple Vision" })[Number(d)]).filter(Boolean).join(", "), source);

  const permissions: PackagePermission[] = [];
  for (const [key, meaning] of Object.entries(USAGE)) {
    if (!(key in info)) continue; const reason = str(info[key])?.trim();
    permissions.push({ name: key, meaning, risk: "sensitive", ...(reason ? { reason: clip(reason, 500) } : {}), source });
    finding(key === "NSUserTrackingUsageDescription" ? "low" : "info", `Asks for: ${meaning.charAt(0).toLowerCase()}${meaning.slice(1)}`, `${reason ? `The app's reason: “${clip(reason, 300)}”.` : "The app gives no reason."} ${mac ? "macOS" : "The system"} asks the user first. That shows the app can ask for it, not that it uses it.`, source);
  }

  const schemes = list(info.CFBundleURLTypes).flatMap((t) => texts(dict(t).CFBundleURLSchemes));
  for (const s of [...new Set(schemes)].slice(0, 100)) out.entryPoints.push({ kind: "url-scheme", name: `${s}://`, exposed: true, detail: "other apps and web pages can open the app with it", source });
  fact("queriedApps", "Looks whether these apps are installed", some(texts(info.LSApplicationQueriesSchemes), 40), source);
  fact("background", "Works in the background to", texts(info.UIBackgroundModes).map((m) => BACKGROUND[m] ?? m).join(", "), source);
  fact("documentTypes", "Opens files of type", some([...new Set(list(info.CFBundleDocumentTypes).flatMap((t) => { const d = dict(t); return [str(d.CFBundleTypeName) ?? texts(d.LSItemContentTypes, 5).join(", ")]; }).filter(Boolean))], 20), source);
  const adNetworks = list(info.SKAdNetworkItems, 5000).length; if (adNetworks) fact("adNetworks", "Ad networks that may count installs", String(adNetworks), source);
  if (info.UIFileSharingEnabled === true) finding("info", "The app's documents are open to the user and to a connected computer", "UIFileSharingEnabled is on: what the app keeps in its Documents folder can be copied out.", source);
  const privileged = Object.keys(dict(info.SMPrivilegedExecutables)); if (privileged.length) finding("low", "Installs a helper with administrator rights", `${some(privileged)}: it keeps running with full rights over the Mac.`, source);
  const feed = str(info.SUFeedURL); if (feed) { url(feed, `${source} (SUFeedURL)`); if (/^http:/i.test(feed)) finding("medium", "Looks for updates over unencrypted HTTP", "The Sparkle update feed (SUFeedURL) uses http://. Whoever is on the same network can change what it says.", source); }

  const ats = dict(info.NSAppTransportSecurity);
  if (ats.NSAllowsArbitraryLoads === true) finding("medium", "Unencrypted HTTP is allowed to every host", "NSAllowsArbitraryLoads switches Apple's App Transport Security off. Whoever is on the same network can read and change such traffic.", source);
  if (ats.NSAllowsArbitraryLoadsInWebContent === true) finding("low", "Web pages inside the app may use unencrypted HTTP", "NSAllowsArbitraryLoadsInWebContent is on.", source);
  if (ats.NSAllowsArbitraryLoadsForMedia === true || ats.NSAllowsArbitraryLoadsInMedia === true) finding("info", "Media may load over unencrypted HTTP", "The exception for media is on.", source);
  const exceptions = Object.entries(dict(ats.NSExceptionDomains)).slice(0, 500), on = (d: PlistDict, k: string) => d[`NSException${k}`] === true || d[`NSThirdPartyException${k}`] === true;
  const plainHttp = exceptions.filter(([, v]) => on(dict(v), "AllowsInsecureHTTPLoads")).map(([h, v]) => h + (dict(v).NSIncludesSubdomains === true ? " (and subdomains)" : "")), oldTls = exceptions.filter(([, v]) => /^TLSv1\.[01]$/.test(str(dict(v).NSExceptionMinimumTLSVersion) ?? "")).map(([h]) => h);
  if (plainHttp.length) finding("low", `Unencrypted HTTP is allowed to ${plainHttp.length === 1 ? "1 host" : `${plainHttp.length} hosts`}`, `${some(plainHttp)}.`, source);
  if (oldTls.length) finding("low", `Outdated encryption is accepted for ${oldTls.length === 1 ? "1 host" : `${oldTls.length} hosts`}`, `${some(oldTls)}: TLS 1.0 or 1.1.`, source);

  /* ---- the program, its signature and its strings ---- */
  const exeName = str(info.CFBundleExecutable), exe = (exeName && files.get(mac ? `Contents/MacOS/${exeName}` : exeName)) || (mac ? [...files.values()].find((e) => e.path.startsWith(`${base}MacOS/`)) : undefined);
  const slices: MachOSlice[] = exe ? readMachO(exe.data) : [];
  const objc = new Set<string>(), modules = new Map<string, number>(), linked = new Set(slices.flatMap((s) => s.libraries)), keys: string[] = [], encrypted = slices.length > 0 && slices.every((s) => s.encrypted); let budget = MAX_STRING_BYTES, keySize = 0;
  /** Walk the NUL-terminated strings of a section. */
  const each = (b: Uint8Array | undefined, visit: (b: Uint8Array, from: number, to: number) => void) => { if (!b) return; const end = Math.min(b.length, budget); budget -= end; for (let p = 0; p < end; ) { let e = b.indexOf(0, p); if (e < 0 || e > end) e = end; if (e > p) visit(b, p, e); p = e + 1; } };
  const readStrings = (s: MachOSlice, where: string) => {
    each(s.section("__TEXT,__cstring"), (b, from, to) => {
      const n = to - from; let address = false; for (let i = from; i < to - 2; i++) if (b[i] === 0x3a && b[i + 1] === 0x2f && b[i + 2] === 0x2f) { address = true; break; }
      if (address) for (const u of addressesIn(new TextDecoder().decode(b.subarray(from, from + Math.min(n, 20_000)))).urls) url(u, where);
      if (keySize < 1_000_000 && keyShaped(b, from, to)) { keySize += n + 1; keys.push(new TextDecoder().decode(b.subarray(from, to))); }
    });
  };
  if (!exe) out.limitations.push("The app's program file was not found in the archive."); else if (!slices.length) out.limitations.push(`${exe.path} is not a Mach-O program, or is damaged.`);
  if (slices.length) {
    fact("architectures", "Processor types", slices.map((s) => s.arch).join(", "), exe!.path);
    if (encrypted) out.limitations.push("The program is encrypted (FairPlay, as in apps from the App Store). Its code and strings cannot be read, so addresses and libraries built into it are missing here.");
    const s = slices.find((x) => !x.encrypted);
    if (s) {
      each(s.section("__TEXT,__objc_classname"), (b, from, to) => { if (to - from < 200 && objc.size < 200_000) objc.add(new TextDecoder("latin1").decode(b.subarray(from, to))); });
      for (const c of objc) { const m = swiftModule(c); if (m && (modules.has(m) || modules.size < 5000)) modules.set(m, (modules.get(m) ?? 0) + 1); }
      out.codeTree = [...modules].map(([name, classes]) => ({ name, classes })).sort((a, b) => b.classes - a.classes || a.name.localeCompare(b.name)).slice(0, 200);
      readStrings(s, exe!.path);
    }
  }
  const sign: CodeSignature | undefined = slices.find((s) => s.signature?.entitlements)?.signature ?? slices.find((s) => s.signature)?.signature;
  if (sign) {
    const c = sign.certificate; out.signing.push({ scheme: sign.adHoc ? "Apple code signature (ad hoc: names no signer)" : "Apple code signature", ...(c ? { subject: c.subject, issuer: c.issuer, validFrom: c.validFrom, validTo: c.validTo } : {}), ...(sign.teamId ? { teamId: sign.teamId } : {}), verified: false, source: exe!.path });
    fact("signedAs", "Signed as", sign.identifier, exe!.path); fact("team", "Team ID", sign.teamId, exe!.path); if (mac) fact("hardenedRuntime", "Hardened runtime", sign.hardenedRuntime ? "on" : "off", exe!.path);
    if (mac && !sign.hardenedRuntime) finding("low", "The hardened runtime is off", "macOS then lets other programs of the same user add code to the app more easily, and Apple does not notarise it.", exe!.path);
    out.limitations.push(...sign.notes); if (sign.derOnly) out.limitations.push("The app's entitlements are only there in DER form, which is not decoded here."); else if (!sign.entitlements && !sign.adHoc) out.limitations.push("The signature carries no readable entitlements.");
  } else if (slices.length) out.limitations.push("The program carries no code signature that could be read.");
  if (sign?.entitlements) readEntitlements(sign.entitlements, exe!.path);

  function readEntitlements(e: PlistDict, where: string) {
    const from = `${where} (entitlements)`, debug = e["get-task-allow"] === true || e["com.apple.security.get-task-allow"] === true, lib = e["com.apple.security.cs.disable-library-validation"] === true;
    keep(`decoded/${where}.entitlements.json`, enc.encode(plistToJson(e)));
    for (const [k, v] of Object.entries(e).slice(0, 500)) {
      if (v === false || Array.isArray(v) && !v.length) continue; const known = ENTITLEMENTS[k]; if (known === "") continue; // plain identifiers
      const what = Array.isArray(v) ? texts(v) : typeof v === "string" ? [v] : [], text = known?.replace(/^!/, "") ?? "An entitlement without a description here";
      permissions.push({ name: clip(k, 300), meaning: what.length && known ? `${text} (${clip(some(what, 5), 300)})` : text, risk: known?.startsWith("!") ? "sensitive" : "normal", source: from });
    }
    if (debug) finding("medium", "The app can be debugged", "The get-task-allow entitlement is on: a debugger may attach and read the app's memory. Development builds have it; released ones should not.", from);
    if (lib && e["com.apple.security.cs.allow-dyld-environment-variables"] === true) finding("medium", "Other code can be loaded into the app", "It accepts libraries signed by anyone and lets environment variables add them at start, so another program can run code with this app's permissions.", from);
    else if (lib) finding("low", "Libraries signed by others are accepted", "The disable-library-validation entitlement is on. Apps with plug-ins need it; it also makes it easier to add code to the app.", from);
    if (e["com.apple.security.cs.allow-unsigned-executable-memory"] === true) finding("low", "Unsigned code may run from memory", "The allow-unsigned-executable-memory entitlement is on, which takes away a protection against attacks on memory errors.", from);
    if (mac && e["com.apple.security.app-sandbox"] !== true) finding("info", "Not in the macOS sandbox", "The app can use every file and device that the user can, after macOS has asked for the protected ones.", from);
    for (const d of texts(e["com.apple.developer.associated-domains"])) {
      const m = /^(applinks|webcredentials|activitycontinuation|appclips):([^?/]{1,253})(\?mode=\w+)?/.exec(d); if (!m || m[1] !== "applinks") continue; const link = `https://${m[2]}/`;
      out.entryPoints.push({ kind: "deep-link", name: link, exposed: true, detail: `links to this site open the app${m[3] ? "; in developer mode, for tests" : ""}`, source: from }); if (!m[2]!.includes("*")) out.endpoints.push({ url: link, kind: "unknown", foundIn: from, source: from });
    }
  }

  /* ---- provisioning profile ---- */
  const profile = files.get(mac ? "Contents/embedded.provisionprofile" : "embedded.mobileprovision");
  if (profile) try {
    const { content } = readCms(profile.data), p = dict(readPlist(content ?? new Uint8Array(0))), devices = Array.isArray(p.ProvisionedDevices) ? p.ProvisionedDevices.length : 0, all = p.ProvisionsAllDevices === true, dev = dict(p.Entitlements)["get-task-allow"] === true || dict(p.Entitlements)["com.apple.security.get-task-allow"] === true, team = texts(p.TeamIdentifier, 1)[0];
    fact("profile", "Provisioning profile", str(p.Name), profile.path); fact("profileTeam", "Team", str(p.TeamName) && `${str(p.TeamName)}${team ? ` (${team})` : ""}`, profile.path); fact("profileExpires", "Profile valid until", str(p.ExpirationDate), profile.path); if (devices) fact("profileDevices", "Devices it may run on", `${devices} (their ids are left out)`, profile.path);
    fact("distribution", "Kind of release (inferred from the profile)", all ? (mac ? "outside the Mac App Store" : "in-house (enterprise), any device") : dev ? "development" : devices ? "ad hoc, for listed devices" : "App Store or TestFlight", profile.path);
    out.signing.push({ scheme: "Provisioning profile", subject: str(p.TeamName), validFrom: str(p.CreationDate), validTo: str(p.ExpirationDate), ...(team ? { teamId: team } : {}), verified: false, source: profile.path });
    if (all && !mac) finding("medium", "Signed for in-house use", "The profile lets the app run on any device without Apple's review. Such builds are meant for a company's own staff.", profile.path);
  } catch { out.limitations.push("The provisioning profile could not be read."); }
  if (files.has(`${resources}Assets.car`)) fact("assetCatalog", "Compiled images and colours", "Assets.car is there; it was not opened", `${root}${resources}Assets.car`);
  const purchase = entries.find((e) => e.path === "iTunesMetadata.plist"); if (purchase) finding("info", "The package names who downloaded it", "iTunesMetadata.plist, which the App Store adds to a purchase, can hold the buyer's Apple account. It was not read. Remove it before you pass the file on.", purchase.path);

  /* ---- frameworks, extensions, privacy manifests ---- */
  const bundled = new Map<string, string>(), note = (name: string, where: string) => { if (!bundled.has(name) && bundled.size < 5000) bundled.set(name, where); }, versions = new Map<string, string>(), binaries: ArchiveEntry[] = [];
  for (const [path, e] of files) {
    let m: RegExpExecArray | null;
    if ((m = /(?:^|\/)([^/]+)\.framework\/(?:Versions\/[^/]+\/)?(.+)$/.exec(path)) && path.indexOf(".framework/") === path.lastIndexOf(".framework/")) {
      note(m[1]!, `${e.path.slice(0, e.path.length - path.length)}${path.slice(0, path.indexOf(`${m[1]}.framework`) + m[1]!.length + 10)}`);
      if (m[2] === m[1]) binaries.push(e);
      if (/^(?:Resources\/)?Info\.plist$/.test(m[2]!)) { const i = plist(e), v = str(i?.CFBundleShortVersionString) ?? str(i?.CFBundleVersion); if (v && /^\d[\w.+-]{0,40}$/.test(v)) versions.set(m[1]!, v); }
    }
    else if ((m = /(?:^|\/)([^/]+)\.dylib$/.exec(path))) { note(m[1]!, e.path); binaries.push(e); }
    else if ((m = /(?:^|\/)([^/]+)\.bundle\//.exec(path))) for (const part of m[1]!.split("_")) note(part, e.path.slice(0, e.path.indexOf(`${m[1]}.bundle`) + m[1]!.length + 7)); // Swift packages name theirs Package_Target
  }
  for (const e of binaries.slice(0, 500)) { if (budget <= 0) { out.limitations.push("The app holds more text than is read at once; addresses in some of its libraries are missing here."); break; } const s = readMachO(e.data).find((x) => !x.encrypted); if (s) readStrings(s, e.path); }
  for (const s of APPLE_SDKS) {
    const name = s.names.find((n) => bundled.has(n)), hit = (src: string | undefined, confidence: PackageSdk["confidence"]) => src ? { src, confidence } : undefined;
    const module = s.names.find((n) => modules.has(n)), cls = s.classes.find((c) => objc.has(c)), file = s.files && [...files].find(([p]) => s.files!.test(p)), key = s.keys?.find((k) => k in info), scheme = s.scheme && schemes.find((x) => s.scheme!.test(x)), link = s.links && [...linked].find((l) => s.links!.test(l));
    const found = hit(name && bundled.get(name), "high") ?? hit(module && `${exe?.path} (Swift module ${module})`, "high") ?? hit(cls && `${exe?.path} (class ${cls})`, "high") ?? hit(link && `${exe?.path} (links ${link})`, "high") ?? hit(file?.[1].path, "high") ?? hit(key && `${source} (${key})`, "medium") ?? hit(scheme && `${source} (URL scheme)`, "medium");
    if (!found) continue; const version = s.names.map((n) => versions.get(n)).find((v) => v && !/^1(?:\.0)*$/.test(v)); // Xcode writes 1.0 when nobody set a version
    out.sdks.push({ name: s.name, category: s.category, ...(version ? { version } : {}), confidence: found.confidence, source: found.src });
  }
  for (const [name, version] of [...versions].slice(0, 500)) if (!/^1(?:\.0)*$/.test(version)) out.dependencies.push({ name, version, ecosystem: "other", source: bundled.get(name) ?? root });
  const known = new Set(APPLE_SDKS.flatMap((s) => s.names)), unknown = [...bundled].filter(([n, w]) => /\.framework$/.test(w) && !known.has(n)).map(([n]) => n); fact("otherFrameworks", "Other frameworks in the app", some(unknown, 40), `${base}Frameworks/`);
  if (objc.size && !modules.size) out.sdks.push({ name: "Objective-C", category: "language", confidence: "medium", source: `${exe!.path} (class names, none from Swift)` });

  for (const [path, e] of files) {
    const m = /(?:^|\/)([^/]+)\.(appex|systemextension)\/(?:Contents\/)?Info\.plist$/.exec(path); if (!m || out.entryPoints.length > 2000) continue;
    const i = plist(e); if (!i) { out.limitations.push(`The extension ${m[1]} could not be read.`); continue; }
    const ext = dict(i.NSExtension), point = str(ext.NSExtensionPointIdentifier) ?? str(dict(i.EXAppExtensionAttributes).EXExtensionPointIdentifier), id = str(i.CFBundleIdentifier) ?? m[1]!;
    out.entryPoints.push({ kind: "extension", name: id, exposed: true, detail: m[2] === "systemextension" ? "System extension" : (point && EXTENSIONS[point]) ?? point ?? "Extension", source: e.path });
    if (m[2] === "systemextension") finding("low", "Installs a system extension", `${id} runs outside the app and can watch or filter the network, files or devices, once the user allows it.`, e.path);
    if (dict(ext.NSExtensionAttributes).RequestsOpenAccess === true) finding("medium", "Its keyboard asks for full access", "With full access, what is typed on the keyboard can leave the device.", e.path);
  }
  const watch = [...files.keys()].find((p) => /^(?:Watch|WatchKit)\/[^/]+\.app\//.test(p)); if (watch) fact("watchApp", "Apple Watch app", watch.split("/")[1]!, `${root}${watch.split("/").slice(0, 2).join("/")}`);

  const word = (s: string, prefix: string) => s.replace(prefix, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase(), tracking: string[] = [], collected = new Map<string, Set<string>>(); let own = false;
  for (const [path, e] of files) {
    if (!path.endsWith("PrivacyInfo.xcprivacy")) continue; const p = plist(e); if (!p) { out.limitations.push(`${e.path} could not be read.`); continue; }
    const mine = path === `${resources}PrivacyInfo.xcprivacy`; own ||= mine; const who = mine ? "app" : "libraries";
    for (const t of list(p.NSPrivacyCollectedDataTypes)) { const d = dict(t), type = str(d.NSPrivacyCollectedDataType); if (type) (collected.get(who) ?? collected.set(who, new Set()).get(who)!).add(`${word(type, "NSPrivacyCollectedDataType")}${d.NSPrivacyCollectedDataTypeTracking === true ? " (for tracking)" : ""}`); }
    for (const h of texts(p.NSPrivacyTrackingDomains)) if (!tracking.includes(h) && tracking.length < 500) { tracking.push(h); url(h, `${e.path} (tracking domain)`); }
    if (p.NSPrivacyTracking === true) finding("low", mine ? "The app says it tracks people" : "A library in the app says it tracks people", "Its privacy manifest has NSPrivacyTracking on: data is linked with data from other companies' apps or websites.", e.path);
  }
  for (const [who, l] of collected) fact(who === "app" ? "collectedData" : "librariesCollect", who === "app" ? "Says it collects" : "Its libraries say they collect", some([...l].sort(), 30), "PrivacyInfo.xcprivacy"); fact("trackingDomains", "Says it tracks through", some(tracking, 30), "PrivacyInfo.xcprivacy");
  if (!own && !mac) out.limitations.push("The app has no privacy manifest of its own, so it does not say what data it collects.");

  /* ---- files of the frameworks and settings ---- */
  const google = files.get(`${resources}GoogleService-Info.plist`), g = plist(google); if (g) { fact("firebaseProject", "Firebase project", str(g.PROJECT_ID), google!.path); const db = str(g.DATABASE_URL); if (db) url(db, `${google!.path} (DATABASE_URL)`); }
  let settings = 0;
  for (const [path, e] of files) { // settings the app ships next to its code; those of frameworks and compiled screens say nothing about it
    if (settings >= 50 || e.bytes > 2_000_000 || !path.startsWith(resources) || !/^[^/]+\.plist$/.test(path.slice(resources.length)) || e === infoEntry) continue; const p = plist(e); if (!p) continue; settings++;
    const text = plistToJson(p); keep(`decoded/${e.path}.json`, enc.encode(text)); if (e !== google) for (const u of addressesIn(text).urls) url(u, e.path);
  }
  const js = files.get(`${resources}main.jsbundle`), hermes = js && hermesVersion(js.data);
  if (js && hermes) { const h = out.sdks.find((s) => s.name === "Hermes"); if (h) h.version = hermes; else out.sdks.push({ name: "Hermes", category: "language", version: hermes, confidence: "high", source: js.path }); out.limitations.push("The app's JavaScript is compiled to Hermes bytecode, which is not decoded here: only its presence is known."); }
  else if (js) keep(`${js.path}.js`, js.data);
  const unity = [...files].find(([p]) => /(?:^|\/)Data\/(?:globalgamemanagers|data\.unity3d)$/.test(p))?.[1], engine = unity && /\b\d{1,4}\.\d+\.\d+[abfpx]\d+\b/.exec(new TextDecoder("latin1").decode(unity.data.subarray(0, 200)))?.[0], u = out.sdks.find((s) => s.name === "Unity"); if (u && engine) { u.version = engine; u.source = unity!.path; }
  if (keys.length) keep("decoded/strings-in-code.txt", enc.encode(keys.join("\n") + "\n"));
  const tools = out.sdks.filter((s) => s.name.endsWith("(debugging tool)")); if (tools.length) finding("low", "Debugging tools are in the app", `${tools.map((t) => t.name.replace(" (debugging tool)", "")).join(", ")}: meant for test builds; they can expose data on the device.`, tools[0]!.source);
  if (out.signing.length) out.limitations.push("Certificates were read, not verified: the signature itself was not checked.");

  /* sensitive ones first, one address once, and no secrets in what is shown */
  out.permissions = permissions.sort((a, b) => Number(b.risk === "sensitive") - Number(a.risk === "sensitive"));
  if (out.urls.length >= MAX_URLS) out.limitations.push(`Only the first ${MAX_URLS} addresses were kept.`);
  const seen = new Set<string>(); out.urls = out.urls.filter((x) => !seen.has(x.url) && seen.add(x.url));
  const safe = redactList(out.urls.map((x) => x.url)); out.urls = out.urls.map((x, i) => ({ ...x, url: safe[i]! }));
  return out;
}

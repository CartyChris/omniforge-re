/**
 * What an Android package says about itself: APK, app bundle (AAB), library (AAR), and the containers that carry split APKs (APKS, XAPK, APKM).
 * Reads the manifest, resource table, dex files, native library names and signatures; runs nothing and verifies no signature.
 */
import { readZip, type ArchiveEntry } from "../archive.js";
import { androidAttr, childrenOf, isAxml, parseAxml, parseProtoXml, parseTextXml, plainAttr, xmlToText, type XmlDocument, type XmlElement } from "./axml.js";
import { parseArsc, type ResourceTable } from "./arsc.js";
import { readApkSigning } from "./codesign.js";
import { addressesIn, hermesVersion, keyShaped, parseDex, redactList, summariseDex, type DexSummary } from "./dex.js";
import { analyzeJvm } from "./jvm.js";
import { clip } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackageEntryPoint, type PackageFinding, type PackageOptions, type PackagePermission, type PackageSdk } from "./types.js";

const MAX_NESTED_BYTES = 60_000_000;
/** Everything unpacked from APKs inside a container, together. */
const MAX_UNPACKED_BYTES = 200_000_000;
const MAX_COMPONENTS = 3_000;
const MAX_LINKS = 300;
const MAX_URLS = 1_000;

/* ---------------- permissions ---------------- */

/** Plain-words meaning; "!" marks a sensitive one (Android asks the user, or it reaches private data), "!!" one that gives unusual power. */
const PERMISSIONS: Record<string, string> = {
  "android.permission.CAMERA": "!Take photos and record video", "android.permission.RECORD_AUDIO": "!Record sound with the microphone",
  "android.permission.ACCESS_FINE_LOCATION": "!Know the exact location", "android.permission.ACCESS_COARSE_LOCATION": "!Know the approximate location", "android.permission.ACCESS_BACKGROUND_LOCATION": "!!Know the location even when the app is not open", "android.permission.ACCESS_MEDIA_LOCATION": "!Read where photos were taken",
  "android.permission.READ_CONTACTS": "!Read the contacts", "android.permission.WRITE_CONTACTS": "!Change the contacts", "android.permission.GET_ACCOUNTS": "!See the accounts on the device",
  "android.permission.READ_CALENDAR": "!Read calendar events", "android.permission.WRITE_CALENDAR": "!Add and change calendar events",
  "android.permission.READ_CALL_LOG": "!!Read the call history", "android.permission.WRITE_CALL_LOG": "!!Change the call history", "android.permission.PROCESS_OUTGOING_CALLS": "!!See and redirect outgoing calls", "android.permission.CALL_PHONE": "!Start phone calls without asking", "android.permission.ANSWER_PHONE_CALLS": "!Answer phone calls", "android.permission.READ_PHONE_STATE": "!Read the phone's state and identity", "android.permission.READ_PHONE_NUMBERS": "!Read the phone number", "android.permission.READ_PRECISE_PHONE_STATE": "!Read detailed call state", "android.permission.USE_SIP": "!Make internet calls", "android.permission.ACCEPT_HANDOVER": "!Continue a call from another app",
  "android.permission.READ_SMS": "!!Read text messages, including sign-in codes", "android.permission.RECEIVE_SMS": "!!See incoming text messages, including sign-in codes", "android.permission.SEND_SMS": "!!Send text messages, which can cost money", "android.permission.RECEIVE_MMS": "!!See incoming picture messages", "android.permission.RECEIVE_WAP_PUSH": "!!See incoming WAP messages",
  "android.permission.BODY_SENSORS": "!Read body sensors such as heart rate", "android.permission.BODY_SENSORS_BACKGROUND": "!!Read body sensors while the app is not open", "android.permission.ACTIVITY_RECOGNITION": "!Recognise walking, cycling and other movement",
  "android.permission.READ_EXTERNAL_STORAGE": "!Read files and media in shared storage", "android.permission.WRITE_EXTERNAL_STORAGE": "!Change files in shared storage", "android.permission.MANAGE_EXTERNAL_STORAGE": "!!Read and change every file in shared storage", "android.permission.READ_MEDIA_IMAGES": "!Read all photos", "android.permission.READ_MEDIA_VIDEO": "!Read all videos", "android.permission.READ_MEDIA_AUDIO": "!Read all music and audio files", "android.permission.READ_MEDIA_VISUAL_USER_SELECTED": "Read the photos and videos the user picked",
  "android.permission.BLUETOOTH_CONNECT": "!Connect to paired Bluetooth devices", "android.permission.BLUETOOTH_SCAN": "!Look for Bluetooth devices nearby", "android.permission.BLUETOOTH_ADVERTISE": "!Be visible to Bluetooth devices nearby", "android.permission.NEARBY_WIFI_DEVICES": "!Find devices over Wi-Fi", "android.permission.UWB_RANGING": "!Measure the distance to nearby devices",
  "android.permission.POST_NOTIFICATIONS": "Show notifications (asks the user first)",
  "android.permission.SYSTEM_ALERT_WINDOW": "!!Draw over other apps", "android.permission.REQUEST_INSTALL_PACKAGES": "!!Ask to install other apps", "android.permission.QUERY_ALL_PACKAGES": "!See every app installed on the device", "android.permission.PACKAGE_USAGE_STATS": "!!See which apps are used and when", "android.permission.WRITE_SETTINGS": "!!Change system settings", "android.permission.SCHEDULE_EXACT_ALARM": "Set alarms for an exact time", "android.permission.USE_EXACT_ALARM": "Set alarms for an exact time", "android.permission.USE_FULL_SCREEN_INTENT": "Show full-screen notifications, such as an incoming call",
  "android.permission.REQUEST_DELETE_PACKAGES": "Ask to remove other apps", "android.permission.BIND_ACCESSIBILITY_SERVICE": "!!Act as an accessibility service: read the screen and press buttons", "android.permission.BIND_DEVICE_ADMIN": "!!Act as a device administrator", "android.permission.BIND_VPN_SERVICE": "!!Route the device's network traffic", "android.permission.BIND_NOTIFICATION_LISTENER_SERVICE": "!!Read notifications of all apps",
  "android.permission.INTERNET": "Use the internet", "android.permission.ACCESS_NETWORK_STATE": "See whether the device is online", "android.permission.ACCESS_WIFI_STATE": "See Wi-Fi details", "android.permission.CHANGE_WIFI_STATE": "Switch Wi-Fi on and off", "android.permission.CHANGE_NETWORK_STATE": "Change network connections", "android.permission.CHANGE_WIFI_MULTICAST_STATE": "Find devices on the local network",
  "android.permission.BLUETOOTH": "Use Bluetooth (old Android versions)", "android.permission.BLUETOOTH_ADMIN": "Manage Bluetooth (old Android versions)", "android.permission.NFC": "Use NFC", "android.permission.VIBRATE": "Vibrate", "android.permission.WAKE_LOCK": "Keep the device awake", "android.permission.RECEIVE_BOOT_COMPLETED": "Start when the device starts", "android.permission.FOREGROUND_SERVICE": "Keep running with a visible notification", "android.permission.USE_BIOMETRIC": "Use the fingerprint or face unlock", "android.permission.USE_FINGERPRINT": "Use the fingerprint sensor", "android.permission.MODIFY_AUDIO_SETTINGS": "Change sound settings", "android.permission.FLASHLIGHT": "Use the flashlight", "android.permission.SET_WALLPAPER": "Change the wallpaper", "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS": "Ask to run without battery limits", "android.permission.DOWNLOAD_WITHOUT_NOTIFICATION": "Download files without showing it", "android.permission.EXPAND_STATUS_BAR": "Open and close the status bar", "android.permission.GET_TASKS": "See running apps (old Android versions)", "android.permission.READ_SYNC_SETTINGS": "Read sync settings", "android.permission.WRITE_SYNC_SETTINGS": "Change sync settings", "android.permission.AUTHENTICATE_ACCOUNTS": "Manage accounts of its own type", "android.permission.MANAGE_ACCOUNTS": "Manage accounts (old Android versions)", "android.permission.USE_CREDENTIALS": "Use account credentials (old Android versions)", "android.permission.REORDER_TASKS": "Bring apps to the front", "android.permission.HIDE_OVERLAY_WINDOWS": "Keep other apps from drawing over it",
  "android.permission.READ_LOGS": "!!Read the system log", "android.permission.INSTALL_PACKAGES": "!!Install apps without asking (system apps only)", "android.permission.DELETE_PACKAGES": "!!Remove apps without asking (system apps only)", "android.permission.WRITE_SECURE_SETTINGS": "!!Change protected system settings (system apps only)", "android.permission.CAPTURE_AUDIO_OUTPUT": "!!Record what other apps play (system apps only)",
  "com.google.android.gms.permission.AD_ID": "Read the advertising ID, which tracks a person across apps", "com.google.android.c2dm.permission.RECEIVE": "Receive push messages", "com.android.vending.BILLING": "Sell in-app purchases through Google Play", "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE": "Learn which ad or link led to the install", "com.android.vending.CHECK_LICENSE": "Check the Google Play licence", "com.android.alarm.permission.SET_ALARM": "Set an alarm in the clock app", "com.android.launcher.permission.INSTALL_SHORTCUT": "Add shortcuts to the home screen", "com.google.android.providers.gsf.permission.READ_GSERVICES": "Read Google services settings",
  "android.permission.health.READ_HEART_RATE": "!Read heart rate from Health Connect", "android.permission.health.READ_STEPS": "!Read step counts from Health Connect", "android.permission.health.READ_SLEEP": "!Read sleep data from Health Connect",
};
const SPECIAL_SERVICES: Record<string, [title: string, detail: string]> = {
  "android.permission.BIND_ACCESSIBILITY_SERVICE": ["Contains an accessibility service", "Once the user switches it on, it can read what is on the screen in every app and press buttons for them."],
  "android.permission.BIND_DEVICE_ADMIN": ["Can become a device administrator", "Once the user agrees, it can lock or wipe the device and is harder to remove."],
  "android.permission.BIND_NOTIFICATION_LISTENER_SERVICE": ["Can read notifications of all apps", "Once the user switches it on, it sees every notification, including messages and sign-in codes."],
  "android.permission.BIND_VPN_SERVICE": ["Contains a VPN service", "Once the user agrees, all network traffic of the device can pass through it."],
  "android.permission.BIND_INPUT_METHOD": ["Contains a keyboard", "Once the user selects it, it sees everything typed with it."],
};

/** Meaning and weight of an Android permission. */
export function describeAndroidPermission(name: string): { meaning: string; risk: PackagePermission["risk"]; powerful: boolean } {
  const known = PERMISSIONS[name];
  if (known) { const marks = /^!*/.exec(known)![0].length; return { meaning: known.slice(marks), risk: marks ? "sensitive" : "normal", powerful: marks > 1 }; }
  if (name.startsWith("android.permission.health.")) return { meaning: `${name.includes(".WRITE_") ? "Add" : "Read"} health data in Health Connect`, risk: "sensitive", powerful: false };
  if (name.startsWith("android.permission.FOREGROUND_SERVICE_")) return { meaning: `Keep running with a visible notification for: ${name.slice(38).toLowerCase().replace(/_/g, " ")}`, risk: "normal", powerful: false };
  return { meaning: name.startsWith("android.permission.") ? "An Android permission without a description here" : "Defined by an app or a device maker, not by Android", risk: "normal", powerful: false };
}

/* ---------------- SDKs and frameworks ---------------- */

interface Sdk { name: string; category: PackageSdk["category"]; /** Java packages the app itself contains. */ classes?: string[]; /** Native library file names. */ libs?: RegExp; /** Other files in the package. */ files?: RegExp; /** Maven artifact whose version file gives the version. */ maven?: string }
const sdk = (name: string, category: Sdk["category"], classes: string, more: Omit<Sdk, "name" | "category" | "classes"> = {}): Sdk => ({ name, category, classes: classes ? classes.split(" ") : undefined, ...more });
export const ANDROID_SDKS: Sdk[] = [
  // how the app is built
  sdk("Flutter", "framework", "io.flutter.embedding io.flutter.app", { libs: /^libflutter\.so$/, files: /^assets\/flutter_assets\// }), sdk("React Native", "framework", "com.facebook.react", { libs: /^libreactnative(?:jni)?\.so$/, files: /^assets\/index\.android\.bundle$/ }), sdk("Hermes", "language", "com.facebook.hermes", { libs: /^libhermes(?:vm)?\.so$/ }), sdk("Expo", "framework", "expo.modules host.exp.exponent"),
  sdk("Apache Cordova", "framework", "org.apache.cordova", { files: /^assets\/www\/cordova\.js$/ }), sdk("Capacitor", "framework", "com.getcapacitor", { files: /^assets\/capacitor\.config\.json$/ }), sdk("Xamarin / .NET for Android", "framework", "mono.android", { libs: /^lib(?:monodroid|monosgen-2\.0|xamarin-app|assemblies\..*\.blob)\.so$/, files: /^assemblies\// }), sdk(".NET MAUI", "framework", "", { files: /(?:^|\/)(?:lib_)?Microsoft\.Maui(?:\.Controls)?\.dll(?:\.so)?$/ }), sdk("NativeScript", "framework", "com.tns", { libs: /^libNativeScript\.so$/ }), sdk("Titanium", "framework", "org.appcelerator.titanium"), sdk("Kivy", "framework", "org.kivy"), sdk("Qt", "framework", "org.qtproject.qt org.qtproject.qt5", { libs: /^libQt[56]Core/ }),
  sdk("Unity", "game-engine", "com.unity3d.player", { libs: /^lib(?:unity|il2cpp)\.so$/, files: /^assets\/bin\/Data\// }), sdk("Unreal Engine", "game-engine", "com.epicgames.ue4 com.epicgames.unreal", { libs: /^lib(?:UE4|Unreal)\.so$/ }), sdk("Godot", "game-engine", "org.godotengine", { libs: /^libgodot_android\.so$/ }), sdk("Cocos2d-x", "game-engine", "org.cocos2dx com.cocos", { libs: /^libcocos/ }), sdk("libGDX", "game-engine", "com.badlogic.gdx", { libs: /^libgdx\.so$/ }), sdk("GameMaker", "game-engine", "com.yoyogames.runner", { libs: /^libyoyo\.so$/ }), sdk("Solar2D (Corona)", "game-engine", "com.ansca.corona", { libs: /^libcorona\.so$/ }),
  sdk("Kotlin", "language", "kotlin.jvm kotlin", { files: /^kotlin\/kotlin\.kotlin_builtins$/, maven: "org.jetbrains.kotlin:kotlin-stdlib" }), sdk("Kotlin coroutines", "language", "kotlinx.coroutines", { files: /^META-INF\/kotlinx_coroutines_core\.version$/, maven: "org.jetbrains.kotlinx:kotlinx-coroutines-core" }), sdk("Kotlin serialization", "language", "kotlinx.serialization"),
  sdk("Jetpack Compose", "ui", "androidx.compose.runtime", { files: /^META-INF\/androidx\.compose\.runtime_runtime\.version$/, maven: "androidx.compose.runtime:runtime" }), sdk("Material Components", "ui", "com.google.android.material", { files: /^META-INF\/com\.google\.android\.material_material\.version$/, maven: "com.google.android.material:material" }), sdk("Lottie", "ui", "com.airbnb.lottie"), sdk("Epoxy", "ui", "com.airbnb.epoxy"),
  sdk("Dagger / Hilt", "framework", "dagger"), sdk("Koin", "framework", "org.koin"), sdk("RxJava", "framework", "io.reactivex rx.internal"), sdk("Android Navigation", "framework", "androidx.navigation", { maven: "androidx.navigation:navigation-runtime" }), sdk("WorkManager", "framework", "androidx.work", { maven: "androidx.work:work-runtime" }),
  // data and network
  sdk("OkHttp", "networking", "okhttp3 com.squareup.okhttp", { files: /^okhttp3\/internal\/publicsuffix\// }), sdk("Retrofit", "networking", "retrofit2 retrofit"), sdk("Ktor", "networking", "io.ktor"), sdk("Volley", "networking", "com.android.volley"), sdk("Apollo GraphQL", "networking", "com.apollographql.apollo com.apollographql.apollo3"), sdk("gRPC", "networking", "io.grpc"), sdk("Cronet", "networking", "org.chromium.net", { libs: /^libcronet/ }), sdk("Socket.IO", "networking", "io.socket"), sdk("MQTT (Eclipse Paho)", "networking", "org.eclipse.paho"),
  sdk("Gson", "other", "com.google.gson"), sdk("Moshi", "other", "com.squareup.moshi"), sdk("Jackson", "other", "com.fasterxml.jackson"), sdk("Protocol Buffers", "other", "com.google.protobuf"),
  sdk("Room", "database", "androidx.room", { maven: "androidx.room:room-runtime" }), sdk("Realm", "database", "io.realm", { libs: /^librealm-jni\.so$/ }), sdk("SQLCipher", "database", "net.sqlcipher net.zetetic.database", { libs: /^libsqlcipher\.so$/ }), sdk("SQLDelight", "database", "app.cash.sqldelight com.squareup.sqldelight"), sdk("ObjectBox", "database", "io.objectbox", { libs: /^libobjectbox/ }), sdk("greenDAO", "database", "org.greenrobot.greendao"), sdk("MMKV", "database", "com.tencent.mmkv", { libs: /^libmmkv\.so$/ }), sdk("Supabase", "database", "io.github.jan.supabase"),
  // Google and Firebase
  sdk("Firebase", "other", "com.google.firebase", { files: /^firebase-common\.properties$/, maven: "com.google.firebase:firebase-common" }), sdk("Google Analytics for Firebase", "analytics", "com.google.firebase.analytics com.google.android.gms.measurement", { files: /^firebase-analytics\.properties$/, maven: "com.google.firebase:firebase-analytics" }), sdk("Firebase Crashlytics", "crash-reporting", "com.google.firebase.crashlytics", { files: /^firebase-crashlytics\.properties$/, maven: "com.google.firebase:firebase-crashlytics" }), sdk("Firebase Cloud Messaging", "push", "com.google.firebase.messaging", { files: /^firebase-messaging\.properties$/, maven: "com.google.firebase:firebase-messaging" }), sdk("Firebase Authentication", "auth", "com.google.firebase.auth", { maven: "com.google.firebase:firebase-auth" }), sdk("Cloud Firestore", "database", "com.google.firebase.firestore", { maven: "com.google.firebase:firebase-firestore" }), sdk("Firebase Realtime Database", "database", "com.google.firebase.database", { maven: "com.google.firebase:firebase-database" }), sdk("Firebase Remote Config", "other", "com.google.firebase.remoteconfig", { maven: "com.google.firebase:firebase-config" }), sdk("Firebase Performance", "analytics", "com.google.firebase.perf", { maven: "com.google.firebase:firebase-perf" }),
  sdk("Google Mobile Ads (AdMob)", "ads", "com.google.android.gms.ads", { files: /^play-services-ads\.properties$/, maven: "com.google.android.gms:play-services-ads" }), sdk("Google Play services", "other", "com.google.android.gms.common", { maven: "com.google.android.gms:play-services-basement" }), sdk("Google Maps", "maps", "com.google.android.gms.maps", { maven: "com.google.android.gms:play-services-maps" }), sdk("Google Sign-In", "auth", "com.google.android.gms.auth.api com.google.android.libraries.identity.googleid", { maven: "com.google.android.gms:play-services-auth" }), sdk("Google Play Billing", "payments", "com.android.billingclient", { files: /^billing\.properties$/, maven: "com.android.billingclient:billing" }), sdk("Google Play Integrity", "security", "com.google.android.play.core.integrity"), sdk("Google consent form (UMP)", "ads", "com.google.android.ump"), sdk("ML Kit", "ai", "com.google.mlkit"), sdk("Huawei Mobile Services", "other", "com.huawei.hms"),
  // crash reports and monitoring
  sdk("Sentry", "crash-reporting", "io.sentry", { libs: /^libsentry(?:-android)?\.so$/ }), sdk("Bugsnag", "crash-reporting", "com.bugsnag.android", { libs: /^libbugsnag/ }), sdk("Instabug", "crash-reporting", "com.instabug.library"), sdk("Datadog", "crash-reporting", "com.datadog.android"), sdk("New Relic", "crash-reporting", "com.newrelic.agent.android"), sdk("Visual Studio App Center", "crash-reporting", "com.microsoft.appcenter"), sdk("Embrace", "crash-reporting", "io.embrace.android"), sdk("ACRA", "crash-reporting", "org.acra"), sdk("Dynatrace", "crash-reporting", "com.dynatrace.android"),
  // analytics and attribution
  sdk("Adjust", "analytics", "com.adjust.sdk"), sdk("AppsFlyer", "analytics", "com.appsflyer"), sdk("Branch", "analytics", "io.branch.referral"), sdk("Kochava", "analytics", "com.kochava"), sdk("Singular", "analytics", "com.singular.sdk"), sdk("Tenjin", "analytics", "com.tenjin"), sdk("Amplitude", "analytics", "com.amplitude"), sdk("Mixpanel", "analytics", "com.mixpanel.android"), sdk("Segment", "analytics", "com.segment.analytics"), sdk("PostHog", "analytics", "com.posthog"), sdk("Flurry", "analytics", "com.flurry"), sdk("Heap", "analytics", "com.heapanalytics"), sdk("Comscore", "analytics", "com.comscore"), sdk("AppMetrica", "analytics", "com.yandex.metrica io.appmetrica"), sdk("Adobe Experience Platform", "analytics", "com.adobe.marketing.mobile"), sdk("Umeng", "analytics", "com.umeng"), sdk("Matomo", "analytics", "org.matomo"), sdk("Snowplow", "analytics", "com.snowplowanalytics"), sdk("FullStory (session replay)", "analytics", "com.fullstory"), sdk("Microsoft Clarity (session replay)", "analytics", "com.microsoft.clarity"), sdk("Smartlook (session replay)", "analytics", "com.smartlook"), sdk("UXCam (session replay)", "analytics", "com.uxcam"), sdk("Contentsquare", "analytics", "com.contentsquare"), sdk("Facebook SDK", "analytics", "com.facebook.appevents com.facebook.internal com.facebook.login"),
  sdk("Braze", "push", "com.braze com.appboy"), sdk("CleverTap", "push", "com.clevertap.android"), sdk("MoEngage", "push", "com.moengage"), sdk("OneSignal", "push", "com.onesignal"), sdk("Airship", "push", "com.urbanairship"), sdk("Pushwoosh", "push", "com.pushwoosh"),
  // ads
  sdk("Meta Audience Network", "ads", "com.facebook.ads"), sdk("AppLovin", "ads", "com.applovin", { libs: /^libapplovin/ }), sdk("Unity Ads", "ads", "com.unity3d.ads com.unity3d.services"), sdk("ironSource", "ads", "com.ironsource"), sdk("Vungle (Liftoff)", "ads", "com.vungle"), sdk("Chartboost", "ads", "com.chartboost"), sdk("InMobi", "ads", "com.inmobi"), sdk("MoPub", "ads", "com.mopub"), sdk("Pangle (TikTok)", "ads", "com.bytedance.sdk.openadsdk"), sdk("Mintegral", "ads", "com.mbridge.msdk"), sdk("Digital Turbine (Fyber)", "ads", "com.fyber"), sdk("Start.io", "ads", "com.startapp.sdk"), sdk("Tapjoy", "ads", "com.tapjoy"), sdk("Criteo", "ads", "com.criteo"),
  // payments, sign-in, support
  sdk("Stripe", "payments", "com.stripe.android"), sdk("RevenueCat", "payments", "com.revenuecat.purchases"), sdk("Braintree", "payments", "com.braintreepayments"), sdk("PayPal", "payments", "com.paypal"), sdk("Adyen", "payments", "com.adyen.checkout"), sdk("Razorpay", "payments", "com.razorpay"), sdk("Square", "payments", "com.squareup.sdk"), sdk("Klarna", "payments", "com.klarna"), sdk("Adapty", "payments", "com.adapty"), sdk("Qonversion", "payments", "com.qonversion"),
  sdk("Auth0", "auth", "com.auth0.android"), sdk("Microsoft sign-in (MSAL)", "auth", "com.microsoft.identity"), sdk("AppAuth", "auth", "net.openid.appauth"), sdk("Okta", "auth", "com.okta"), sdk("Biometric sign-in", "auth", "androidx.biometric", { maven: "androidx.biometric:biometric" }),
  sdk("Zendesk", "other", "zendesk com.zendesk"), sdk("Intercom", "other", "io.intercom.android"), sdk("Freshchat", "other", "com.freshchat"),
  // maps, media, AI
  sdk("Mapbox", "maps", "com.mapbox", { libs: /^libmapbox/ }), sdk("HERE", "maps", "com.here.sdk"), sdk("osmdroid (OpenStreetMap)", "maps", "org.osmdroid"), sdk("MapLibre", "maps", "org.maplibre"),
  sdk("Glide", "media", "com.bumptech.glide"), sdk("Coil", "media", "coil coil3"), sdk("Picasso", "media", "com.squareup.picasso"), sdk("Fresco", "media", "com.facebook.fresco com.facebook.imagepipeline"), sdk("ExoPlayer / Media3", "media", "androidx.media3 com.google.android.exoplayer2", { maven: "androidx.media3:media3-exoplayer" }), sdk("CameraX", "media", "androidx.camera", { maven: "androidx.camera:camera-core" }), sdk("ZXing barcodes", "media", "com.google.zxing"), sdk("FFmpeg", "media", "com.arthenica", { libs: /^lib(?:avcodec|ffmpegkit)/ }), sdk("WebRTC", "media", "org.webrtc", { libs: /^lib(?:jingle_peerconnection_so|webrtc)/ }), sdk("Agora", "media", "io.agora", { libs: /^libagora/ }), sdk("Twilio", "media", "com.twilio"), sdk("LiveKit", "media", "io.livekit"), sdk("OpenCV", "media", "org.opencv", { libs: /^libopencv_/ }), sdk("libVLC", "media", "org.videolan", { libs: /^libvlc/ }),
  sdk("TensorFlow Lite / LiteRT", "ai", "org.tensorflow.lite com.google.ai.edge.litert", { libs: /^lib(?:tensorflowlite|LiteRt)/ }), sdk("ONNX Runtime", "ai", "ai.onnxruntime", { libs: /^libonnxruntime/ }), sdk("PyTorch", "ai", "org.pytorch", { libs: /^libpytorch/ }), sdk("MediaPipe", "ai", "com.google.mediapipe", { libs: /^libmediapipe/ }), sdk("llama.cpp", "ai", "", { libs: /^lib(?:llama|ggml)/ }),
  // protection, and tools that belong in test builds
  sdk("Conscrypt", "security", "org.conscrypt", { libs: /^libconscrypt/ }), sdk("Bouncy Castle", "security", "org.bouncycastle"), sdk("Google Tink", "security", "com.google.crypto.tink"), sdk("RootBeer (root detection)", "security", "com.scottyab.rootbeer", { libs: /^libtoolChecker\.so$/ }), sdk("360 Jiagu (packer)", "security", "com.stub.StubApp com.qihoo.util", { libs: /^libjiagu/, files: /^assets\/libjiagu/ }), sdk("Tencent Legu (packer)", "security", "com.tencent.StubShell", { libs: /^libshell(?:x|a)?-/ }), sdk("Bangcle / SecNeo (packer)", "security", "com.secneo com.bangcle", { libs: /^lib(?:DexHelper|secexe|secmain)/ }), sdk("DexProtector (packer)", "security", "", { libs: /^libdexprotector/, files: /^assets\/(?:dp\.(?:arm|x86)|classes\.dex\.dat)/ }),
  sdk("Flipper (debugging tool)", "other", "com.facebook.flipper", { libs: /^libflipper/ }), sdk("LeakCanary (debugging tool)", "other", "leakcanary"), sdk("Chucker (debugging tool)", "other", "com.chuckerteam.chucker"), sdk("Stetho (debugging tool)", "other", "com.facebook.stetho"),
];

/* ---------------- containers ---------------- */

interface Item { path: string; data: Uint8Array; /** Where a person finds the file. */ source: string }
interface Opened { form: "APK" | "AAB" | "AAR" | "APKS" | "XAPK" | "APKM"; items: Item[]; /** The base APK's own bytes, for its signature. */ apk?: Uint8Array; /** Its files, or the bundle's. */ signedEntries: ArchiveEntry[]; splits: string[]; limitations: string[] }

function open(entries: ArchiveEntry[], bytes: Uint8Array | undefined): Opened | null {
  const plain = (es: ArchiveEntry[], prefix = ""): Item[] => es.map((e) => ({ path: e.path, data: e.data, source: prefix + e.path }));
  const manifest = entries.find((e) => e.path === "AndroidManifest.xml");
  if (manifest) {
    const aar = !isAxml(manifest.data) && entries.some((e) => e.path === "classes.jar"); // a library keeps its native code in jni/, not lib/
    return { form: aar ? "AAR" : "APK", items: aar ? plain(entries).map((i) => ({ ...i, path: i.path.replace(/^jni\//, "lib/") })) : plain(entries), apk: aar ? undefined : bytes, signedEntries: entries, splits: [], limitations: [] };
  }
  if (entries.some((e) => e.path === "base/manifest/AndroidManifest.xml")) {
    // each module of a bundle keeps its files in folders of its own; put them where an APK has them
    const items = plain(entries).map((i) => { const m = /^([^/]+)\/(manifest|dex|root|lib|assets|res)\/(.+)$/.exec(i.path); if (!m || m[1] === "META-INF" || m[1] === "BUNDLE-METADATA") return i; const [, module, kind, rest] = m as unknown as [string, string, string, string]; return { ...i, path: kind === "manifest" ? (module === "base" ? rest : `${module}/${rest}`) : kind === "dex" || kind === "root" ? rest : `${kind}/${rest}` }; });
    const splits = [...new Set(entries.map((e) => /^([^/]+)\/manifest\/AndroidManifest\.xml$/.exec(e.path)?.[1]).filter((m): m is string => !!m && m !== "base"))];
    return { form: "AAB", items, signedEntries: entries, splits, limitations: ["This is an app bundle: the phone gets smaller APKs that Google Play builds and signs from it. Text in resources.pb was not read."] };
  }
  let apks = entries.filter((e) => /^(?:[\w-]+\/)?[^/]+\.apk$/i.test(e.path));
  // only a container holds APKs and little else; a source archive with a built APK in it is not an app package
  if (!apks.length || !entries.every((e) => /\.(?:apk|obb|png|jpe?g|webp|json|pb|txt|idsig|dm)$|^META-INF\//i.test(e.path)) || entries.some((e) => /(?:^|\/)package\.json$/.test(e.path))) return null;
  if (apks.some((e) => e.path.startsWith("splits/"))) apks = apks.filter((e) => !e.path.startsWith("standalones/"));
  let wanted: unknown; try { wanted = JSON.parse(new TextDecoder().decode(entries.find((e) => e.path === "manifest.json")?.data ?? new Uint8Array(0))).package_name; } catch { /* no XAPK manifest */ }
  const file = (e: ArchiveEntry) => e.path.split("/").pop()!, bySize = [...apks].sort((a, b) => b.bytes - a.bytes);
  const base = apks.find((e) => /^base(?:-master)?\.apk$/i.test(file(e))) ?? apks.find((e) => typeof wanted === "string" && file(e) === `${wanted}.apk`) ?? bySize.find((e) => !/^(?:split_)?config\./i.test(file(e))) ?? bySize[0]!;
  const out: Opened = { form: typeof wanted === "string" ? "XAPK" : entries.some((e) => e.path === "info.json" || /\.apkm_/.test(e.path)) ? "APKM" : "APKS", items: [], apk: base.data, signedEntries: [], splits: apks.filter((e) => e !== base).map((e) => e.path), limitations: [] };
  let left = MAX_UNPACKED_BYTES;
  for (const apk of [base, ...apks.filter((e) => e !== base)].slice(0, 100)) {
    try {
      const { entries: inner, skipped } = readZip(apk.data, { maxTotalBytes: left, maxEntryBytes: 150_000_000 }); left -= inner.reduce((n, e) => n + e.bytes, 0);
      if (skipped.length) out.limitations.push(`${skipped.length} file(s) in ${apk.path} were skipped by the size limits.`);
      if (apk === base) { out.signedEntries = inner; out.items.push(...plain(inner, `${apk.path}/`)); }
      else out.items.push(...plain(inner, `${apk.path}/`).filter((i) => i.path !== "AndroidManifest.xml" && i.path !== "resources.arsc")); // a split's own describe only the split
    } catch { out.limitations.push(`${apk.path} could not be unpacked.`); }
  }
  return out.items.some((i) => i.path === "AndroidManifest.xml") ? out : null;
}

/** The compiled Java and Kotlin code of a library. Returns how many of the `left` bytes unpacking it took. */
function readJar(out: PackageAnalysis, jar: Item, left: number, o: PackageOptions): number {
  try {
    const { entries, skipped } = readZip(jar.data, { maxTotalBytes: left, maxEntries: 60_000 }), j = analyzeJvm(jar.path, entries, o); const at = (s: string) => `${jar.source}/${s}`;
    const classes = j.facts.find((f) => f.key === "classes"); if (classes) out.facts.push({ ...classes, key: jar.path === "classes.jar" ? "classes" : `classes:${jar.path}`, label: jar.path === "classes.jar" ? "Classes" : `Classes in ${jar.path}`, source: at(classes.source) });
    const tree = new Map(out.codeTree.map((c) => [c.name, c.classes])); for (const c of j.codeTree) tree.set(c.name, (tree.get(c.name) ?? 0) + c.classes);
    out.codeTree = [...tree].map(([name, n]) => ({ name, classes: n })).sort((a, b) => b.classes - a.classes || a.name.localeCompare(b.name)).slice(0, 200);
    for (const u of j.urls) if (out.urls.length < MAX_URLS) out.urls.push({ url: u.url, source: at(u.source) });
    out.dependencies.push(...j.dependencies.map((d) => ({ ...d, source: at(d.source) }))); for (const l of j.limitations) if (!out.limitations.includes(l)) out.limitations.push(l);
    if (skipped.length) out.limitations.push(`${skipped.length} file(s) in ${jar.path} were skipped by the size limits.`);
    return entries.reduce((n, e) => n + e.bytes, 0);
  } catch (e) { out.limitations.push(`${jar.path} could not be read: ${(e as Error).message}.`); return 0; }
}

/* ---------------- the manifest ---------------- */

const API_NAMES: Record<number, string> = { 16: "4.1", 17: "4.2", 18: "4.3", 19: "4.4", 21: "5.0", 22: "5.1", 23: "6", 24: "7.0", 25: "7.1", 26: "8.0", 27: "8.1", 28: "9", 29: "10", 30: "11", 31: "12", 32: "12L", 33: "13", 34: "14", 35: "15", 36: "16" };
const api = (v: string) => (API_NAMES[Number(v)] ? `${v} (Android ${API_NAMES[Number(v)]})` : v);
const MANIFEST = "AndroidManifest.xml";

interface Reading { out: PackageAnalysis; /** An `android:` attribute as text, with references looked up. */ attr: (e: XmlElement, name: string) => string | undefined; minSdk: number; targetSdk: number; pkg: string; source: string }
const finding = (out: PackageAnalysis, severity: PackageFinding["severity"], title: string, detail: string, source: string) => { if (!out.findings.some((f) => f.title === title && f.source === source)) out.findings.push({ area: "security", severity, title, detail, source }); };

function readPermissions({ out, attr, source }: Reading, root: XmlElement) {
  const seen = new Set<string>(), list: (PackagePermission & { powerful: boolean })[] = [];
  for (const e of childrenOf(root, "uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m")) {
    const name = attr(e, "name"); if (!name || seen.has(name) || seen.size >= 1000) continue; seen.add(name);
    const max = attr(e, "maxSdkVersion"); list.push({ name, ...describeAndroidPermission(name), source: `${source} (${e.name}${max ? `, only up to API level ${max}` : ""})` });
  }
  list.sort((a, b) => Number(b.risk === "sensitive") - Number(a.risk === "sensitive"));
  out.permissions = list.map(({ powerful: _p, ...p }) => p);
  for (const p of list) if (p.risk === "sensitive") finding(out, p.powerful ? "medium" : "low", `Asks for: ${p.meaning.charAt(0).toLowerCase()}${p.meaning.slice(1)}`, `${p.name} is in the manifest. That shows the app can ask for it, not that it uses it.`, p.source);
}

function readComponents(r: Reading, app: XmlElement) {
  const { out, attr, source } = r, kinds: Record<string, PackageEntryPoint["kind"]> = { activity: "activity", "activity-alias": "activity", service: "service", receiver: "receiver", provider: "provider" };
  const appGuard = attr(app, "permission"), open: Record<string, string[]> = {}, webLinks: string[] = [], links: string[] = [], linkSeen = new Set<string>();
  const parts = app.children.filter((c) => kinds[c.name]); if (parts.length > MAX_COMPONENTS) out.limitations.push(`The manifest declares ${parts.length} components; the first ${MAX_COMPONENTS} were read.`);
  for (const c of parts.slice(0, MAX_COMPONENTS)) {
    const raw = attr(c, "name") ?? "?", name = raw.startsWith(".") ? r.pkg + raw : raw.includes(".") ? raw : `${r.pkg}.${raw}`, kind = kinds[c.name]!, filters = childrenOf(c, "intent-filter");
    const names = (f: XmlElement, what: string) => childrenOf(f, what).map((x) => attr(x, "name") ?? "");
    const launcher = filters.some((f) => names(f, "action").includes("android.intent.action.MAIN") && names(f, "category").some((x) => /\.(?:LEANBACK_)?LAUNCHER$/.test(x)));
    // without the attribute: open when it has an intent filter; content providers were open by default before Android 4.2
    const stated = attr(c, "exported"), exported = stated ? stated === "true" : kind === "provider" ? r.targetSdk < 17 : filters.length > 0, off = attr(c, "enabled") === "false";
    const guard = attr(c, "permission") ?? (kind === "provider" ? (attr(c, "readPermission") && attr(c, "writePermission") ? `${attr(c, "readPermission")} / ${attr(c, "writePermission")}` : undefined) : undefined) ?? appGuard;
    const actions = [...new Set(filters.flatMap((f) => names(f, "action")))].filter((a) => a !== "android.intent.action.MAIN");
    const detail = [launcher && "opens from the launcher", c.name === "activity-alias" && `another name for ${attr(c, "targetActivity") ?? "?"}`, off && "switched off in the manifest", exported && guard && `callers need ${guard}`, kind === "provider" && attr(c, "authorities") && `content://${attr(c, "authorities")!.split(";")[0]}`, actions.length && `answers ${actions.slice(0, 4).join(", ")}${actions.length > 4 ? ` and ${actions.length - 4} more` : ""}`].filter(Boolean).join("; ");
    out.entryPoints.push({ kind, name, exposed: exported && !off, ...(detail ? { detail } : {}), source: `${source} (${c.name})` });
    if (launcher && !out.facts.some((f) => f.key === "mainActivity")) out.facts.push({ key: "mainActivity", label: "First screen", value: name, source });
    if (exported && !off && !guard && !launcher) (open[kind] ??= []).push(name);
    const special = attr(c, "permission") ? SPECIAL_SERVICES[attr(c, "permission")!] : undefined; if (special) finding(out, "medium", special[0], `${name}: ${special[1]}`, source);
    if (kind !== "activity" || !exported || off) continue;
    for (const f of filters) {
      if (!names(f, "action").includes("android.intent.action.VIEW")) continue;
      const data = childrenOf(f, "data"), all = (k: string) => [...new Set(data.map((d) => attr(d, k)).filter((x): x is string => !!x))].slice(0, 50);
      // Android combines every scheme, host and path of one filter
      const schemes = all("scheme"), hosts = all("host"), paths = [...all("path"), ...all("pathPrefix").map((p) => `${p}*`), ...all("pathPattern"), ...all("pathAdvancedPattern"), ...all("pathSuffix").map((p) => `*${p}`)].slice(0, 50), browsable = names(f, "category").includes("android.intent.category.BROWSABLE"), verified = attr(f, "autoVerify") === "true";
      for (const s of schemes) for (const h of hosts.length ? hosts : [""]) {
        const web = /^https?$/i.test(s), link = `${s}://${h}${paths[0] && h ? (paths[0].startsWith("/") ? "" : "/") + paths[0] : ""}`, key = `${link} ${name}`;
        if (/^(?:file|content)$/i.test(s) || web && !h || linkSeen.has(key) || linkSeen.size >= MAX_LINKS) continue; linkSeen.add(key);
        out.entryPoints.push({ kind: "deep-link", name: link, exposed: true, detail: [`opens ${name}`, web && (verified ? "asks Android to open it here without a choice (autoVerify)" : "Android lets the user choose the app"), browsable ? "also from web pages" : "from other apps only", paths.length > 1 && `${paths.length} path patterns`].filter(Boolean).join("; "), source: `${source} (intent-filter)` });
        if (web) { webLinks.push(link); if (!h.includes("*") && out.endpoints.length < 200) out.endpoints.push({ url: link.replace(/\*$/, ""), kind: "unknown", foundIn: source, source: `${source} (intent-filter)` }); } else if (browsable) links.push(`${s}://`);
      }
    }
  }
  const list = (l: string[]) => `${l.slice(0, 8).join(", ")}${l.length > 8 ? ` and ${l.length - 8} more` : ""}`, plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
  for (const [kind, one, many, severity, why] of [["provider", "content provider is", "content providers are", "medium", "Any app on the device can read or change what they hand out, as far as the code lets it."], ["service", "service is", "services are", "low", "Any app on the device can start or bind to them."], ["activity", "screen is", "screens are", "low", "Any app on the device can open them with data of its choice."], ["receiver", "broadcast receiver is", "broadcast receivers are", "low", "Any app on the device can send to them, unless Android reserves the broadcast for the system."]] as const) {
    const l = open[kind]; if (l) finding(out, severity, `${plural(l.length, one, many)} open to other apps without a permission`, `${why} ${list(l)}.`, source);
  }
  const own = [...new Set(links)]; if (own.length) finding(out, "info", `Web pages can open the app through its own link scheme`, `${list(own)}: any other app can claim the same scheme, so nothing secret (such as a sign-in code) should arrive this way without a second check.`, source);
}

function readFlags({ out, attr, targetSdk, minSdk, source }: Reading, app: XmlElement, config: boolean) {
  if (attr(app, "debuggable") === "true") finding(out, "high", "The app can be debugged", "android:debuggable is true: anyone with the device can attach a debugger, read the app's private files and run code as the app. Release builds should not have it.", source);
  if (attr(app, "testOnly") === "true") finding(out, "low", "Marked as a test build", "android:testOnly is true: stores refuse it and it only installs through adb.", source);
  const backup = attr(app, "allowBackup"), rules = attr(app, "dataExtractionRules") || attr(app, "fullBackupContent");
  if (backup !== "false") finding(out, backup === "true" && !rules ? "low" : "info", backup === "true" ? "Backups of the app's data are allowed" : "Backups of the app's data are not switched off", `${backup === "true" ? "android:allowBackup is true" : "android:allowBackup is not set, and Android's default is yes"}${rules ? "; the app has rules for what is copied, which were not checked" : ""}. Private files can end up in cloud backups and device transfers.`, source);
  const clear = attr(app, "usesCleartextTraffic");
  if (clear === "true") finding(out, config ? "low" : "medium", "Unencrypted HTTP is allowed", `android:usesCleartextTraffic is true.${config ? " Android 7 and later follow the app's network security file instead." : " Whoever is on the same network can read and change such traffic."}`, source);
  else if (!clear && !config && targetSdk < 28) finding(out, "low", "Unencrypted HTTP is allowed by default", `The app targets API level ${targetSdk}, where Android allows plain HTTP unless the app forbids it.`, source);
  if (minSdk && minSdk < 24) finding(out, "info", "Installs on Android versions without security updates", `The oldest version it accepts is API level ${api(String(minSdk))}.`, source);
}

/** res/xml/network_security_config.xml, wherever the manifest points. */
function readNetworkConfig({ out, attr }: Reading, doc: XmlDocument, source: string) {
  const plain = (e: XmlElement, n: string) => plainAttr(e, n) ?? attr(e, n), list = (l: string[]) => `${l.slice(0, 10).join(", ")}${l.length > 10 ? ` and ${l.length - 10} more` : ""}`;
  const open: string[] = [], pinned: string[] = [], user: string[] = []; let all = false;
  const visit = (e: XmlElement, inherited: string | undefined, depth: number) => {
    const own = childrenOf(e, "domain").map((d) => (d.text?.trim() ?? "") + (plain(d, "includeSubdomains") === "true" ? " (and subdomains)" : "")).filter(Boolean), clear = plain(e, "cleartextTrafficPermitted") ?? inherited, where = own.length ? own : ["all hosts"];
    if (e.name === "base-config" && clear === "true") all = true; if (e.name === "domain-config" && clear === "true") open.push(...own);
    if (childrenOf(e, "pin-set").some((p) => childrenOf(p, "pin").length)) pinned.push(...own);
    if (childrenOf(e, "trust-anchors").some((t) => childrenOf(t, "certificates").some((c) => plain(c, "src") === "user"))) user.push(...where);
    if (depth < 20) for (const c of childrenOf(e, "domain-config")) visit(c, clear, depth + 1);
  };
  for (const c of childrenOf(doc.root, "base-config", "domain-config")) visit(c, undefined, 0);
  if (all) finding(out, "medium", "Unencrypted HTTP is allowed to every host", "The app's network security file permits plain HTTP in its base rules. Whoever is on the same network can read and change such traffic.", source);
  if (open.length) finding(out, "low", `Unencrypted HTTP is allowed to ${open.length === 1 ? "1 host" : `${open.length} hosts`}`, `${list(open)}.`, source);
  if (user.length) finding(out, "medium", "Trusts certificates the user installed", `For ${list(user)}: anyone who gets a certificate onto the device (a company, a proxy, malware) can read this traffic.`, source);
  if (pinned.length) out.facts.push({ key: "pinnedHosts", label: "Hosts with pinned certificates", value: list(pinned), source });
}

/* ---------------- code, libraries and versions ---------------- */

/** Versions that libraries leave in the package: META-INF/<group>_<artifact>.version, <artifact>.properties and Maven's pom.properties. */
function readDependencies(out: PackageAnalysis, items: Item[]) {
  const text = (i: Item) => new TextDecoder().decode(i.data.subarray(0, 4000)), seen = new Set<string>();
  for (const i of items) {
    if (seen.size >= 2000) break;
    let name: string | undefined, version: string | undefined, m: RegExpExecArray | null;
    if ((m = /^META-INF\/([\w.-]+?)_([\w.-]+)\.version$/.exec(i.path))) { name = m[1] === "kotlinx" ? `org.jetbrains.kotlinx:kotlinx-${m[2]!.replace(/_/g, "-")}` : `${m[1]}:${m[2]}`; version = text(i).trim(); }
    else if ((m = /^((?:play-services|firebase)-[\w-]+|billing)\.properties$/.exec(i.path))) { name = `${m[1]!.startsWith("play") ? "com.google.android.gms" : m[1] === "billing" ? "com.android.billingclient" : "com.google.firebase"}:${m[1]}`; version = /^version=(.+)$/m.exec(text(i))?.[1]?.trim(); }
    else if (/^META-INF\/maven\/[^/]+\/[^/]+\/pom\.properties$/.test(i.path)) { const t = text(i), g = /^groupId=([\w.-]+)\s*$/m.exec(t)?.[1], a = /^artifactId=([\w.-]+)\s*$/m.exec(t)?.[1]; if (g && a) name = `${g}:${a}`; version = /^version=(.+)$/m.exec(t)?.[1]?.trim(); }
    if (!name || seen.has(name)) continue; seen.add(name);
    out.dependencies.push({ name, ecosystem: "maven", ...(version && /^\d[\w.+-]{0,60}$/.test(version) ? { version } : {}), source: i.source }); // some builds leave the name of a build step there
  }
}

function findSdks(out: PackageAnalysis, items: Item[], packages: Map<string, number>, libs: Map<string, string>) {
  const names = [...packages.keys()];
  for (const s of ANDROID_SDKS) {
    let source: string | undefined;
    for (const c of s.classes ?? []) if (packages.has(c) || names.some((n) => n.startsWith(c) && n[c.length] === ".")) { source = `class package ${c}`; break; }
    if (!source && s.libs) for (const [file, where] of libs) if (s.libs.test(file)) { source = where; break; }
    if (!source && s.files) source = items.find((i) => s.files!.test(i.path))?.source;
    if (!source) continue;
    const version = s.maven ? out.dependencies.find((d) => d.name === s.maven || d.name === `${s.maven}-android`)?.version : undefined;
    out.sdks.push({ name: s.name, category: s.category, ...(version ? { version } : {}), confidence: "high", source });
  }
}

/** What the frameworks put in assets/: Unity's version, Hermes bytecode, a Flutter debug build, Capacitor's settings. */
function readFrameworkFiles(out: PackageAnalysis, items: Item[], keep: (path: string, data: Uint8Array) => void) {
  const get = (re: RegExp) => items.find((i) => re.test(i.path)), named = (n: string) => out.sdks.find((s) => s.name === n);
  const bundle = get(/^assets\/index\.android\.bundle$/);
  const hermes = bundle && hermesVersion(bundle.data);
  if (bundle && hermes) {
    const known = named("Hermes"); if (known) known.version = hermes; else out.sdks.push({ name: "Hermes", category: "language", version: hermes, confidence: "high", source: bundle.source });
    out.limitations.push("The app's JavaScript is compiled to Hermes bytecode, which is not decoded here: only its presence is known.");
  } else if (bundle) keep(`${bundle.source}.js`, bundle.data);
  const unity = get(/^assets\/bin\/Data\/(?:globalgamemanagers|data\.unity3d|mainData)$/), engine = unity && /\b\d{1,4}\.\d+\.\d+[abfpx]\d+\b/.exec(new TextDecoder("latin1").decode(unity.data.subarray(0, 200)))?.[0];
  const u = named("Unity"); if (u && engine) { u.version = engine; u.source = unity!.source; }
  const kernel = get(/^assets\/flutter_assets\/kernel_blob\.bin$/); if (kernel) finding(out, "medium", "A debug build of a Flutter app", "It ships the app's Dart code in a form that can be turned back into source.", kernel.source);
  const cap = get(/^assets\/capacitor\.config\.json$/);
  if (cap) try { const url = JSON.parse(new TextDecoder().decode(cap.data))?.server?.url; if (typeof url === "string") { out.urls.push({ url: clip(url, 2000), source: cap.source }); finding(out, "medium", "The app loads its pages from a server", "Capacitor's server.url is set, so what the app shows and does can change without an update.", cap.source); } } catch { /* not JSON */ }
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/**
 * Analyse an Android package from its unpacked files. `bytes` is the package itself; without it the APK Signing Block (v2 and later) cannot
 * be seen. Returns null when the files are not an Android package. Damage is reported in `limitations`; it never throws.
 *
 * `nestedFiles` holds the manifest, network rules and default strings as text, readable JavaScript and key-shaped strings from the code.
 * They are raw, like any file of the package: the caller scans them for secrets and redacts them before storing.
 */
export function analyzeAndroid(entries: ArchiveEntry[], bytes?: Uint8Array, o: PackageOptions = {}): PackageAnalysis | null {
  const opened = open(entries, bytes); if (!opened) return null;
  const { form, items } = opened, out = emptyPackage("android", { APK: "Android app (APK)", AAB: "Android app bundle (AAB)", AAR: "Android library (AAR)", APKS: "Android app in several APKs (APKS)", XAPK: "Android app with extra files (XAPK)", APKM: "Android app in several APKs (APKM)" }[form]);
  out.limitations.push(...opened.limitations);
  const enc = new TextEncoder(), fact = (key: string, label: string, value: string | undefined, source: string) => { if (value) out.facts.push({ key, label, value: clip(value, 500), source }); };
  const url = (u: string, source: string) => { if (out.urls.length < MAX_URLS) out.urls.push({ url: u, source }); };
  let nested = 0;
  const keep = (path: string, data: Uint8Array) => { if (nested + data.length > (o.maxNestedBytes ?? MAX_NESTED_BYTES)) { if (!out.limitations.includes("Some files were not read further: too large together.")) out.limitations.push("Some files were not read further: too large together."); return; } nested += data.length; out.nestedFiles.push({ path, bytes: data.length, data }); };

  const arscItem = items.find((i) => i.path === "resources.arsc"); let res: ResourceTable | undefined;
  if (arscItem) try { res = parseArsc(arscItem.data); out.limitations.push(...res.notes); } catch (e) { out.limitations.push(`resources.arsc could not be read: ${(e as Error).message}.`); }

  /* manifest */
  const manifest = items.find((i) => i.path === MANIFEST)!; let doc: XmlDocument | undefined;
  try { doc = isAxml(manifest.data) ? parseAxml(manifest.data) : form === "AAB" ? parseProtoXml(manifest.data) : form === "AAR" ? parseTextXml(manifest.data) : undefined; if (!doc) out.limitations.push("AndroidManifest.xml is not in the compiled form of a built app, so it was not read here."); else out.limitations.push(...doc.notes.map((n) => `AndroidManifest.xml: ${n}`)); }
  catch (e) { out.limitations.push(`AndroidManifest.xml could not be read: ${(e as Error).message}.`); }
  if (doc && doc.root.name === "manifest") {
    const root = doc.root, source = manifest.source, attr: Reading["attr"] = (e, name) => { const a = androidAttr(e, name); if (!a) return undefined; const v = a.type === "reference" ? res?.resolve(a.data) ?? a.value : a.value; return v === "" ? undefined : clip(v, 2000); };
    const uses = childrenOf(root, "uses-sdk")[0], app = childrenOf(root, "application")[0], sdkOf = (n: string) => (uses && attr(uses, n)) || undefined, num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);
    const minSdk = num(sdkOf("minSdkVersion")), targetSdk = num(sdkOf("targetSdkVersion")) || minSdk || 1, pkg = plainAttr(root, "package") ?? "";
    const r: Reading = { out, attr, minSdk, targetSdk, pkg, source };
    const label = app && (attr(app, "label") ?? undefined); if (label && !/^@/.test(label)) out.name = clip(label, 200);
    fact("id", "App ID", pkg, source); fact("version", "Version", attr(root, "versionName"), source); fact("versionCode", "Version number", attr(root, "versionCode"), source);
    fact("minSdk", "Oldest Android version (API level)", sdkOf("minSdkVersion") && api(sdkOf("minSdkVersion")!), source); fact("targetSdk", "Built for Android version (API level)", sdkOf("targetSdkVersion") && api(sdkOf("targetSdkVersion")!), source); fact("compileSdk", "Compiled with (API level)", attr(root, "compileSdkVersion") ?? plainAttr(root, "platformBuildVersionCode"), source);
    if (app) fact("applicationClass", "Application class", attr(app, "name"), source);
    readPermissions(r, root);
    if (app) {
      const cfg = androidAttr(app, "networkSecurityConfig"), path = cfg && (cfg.type === "reference" ? res?.resolve(cfg.data) : cfg.value.replace(/^@xml\/(.+)$/, "res/xml/$1.xml"));
      readComponents(r, app); if (form !== "AAR") readFlags(r, app, !!cfg); // those are for the app that uses the library to decide
      if (cfg) {
        const file = path ? items.find((i) => i.path === path) : undefined;
        try { if (!file) throw new Error("the file was not found"); const n = isAxml(file.data) ? parseAxml(file.data) : parseProtoXml(file.data); readNetworkConfig(r, n, file.source); keep(`decoded/${file.path}`, enc.encode(xmlToText(n))); }
        catch (e) { out.limitations.push(`The app's network security rules could not be read: ${(e as Error).message}.`); }
      }
      for (const m of childrenOf(app, "meta-data")) for (const u of addressesIn(attr(m, "value") ?? "").urls) url(u, `${source} (meta-data)`);
    }
    keep("decoded/AndroidManifest.xml", enc.encode(xmlToText(doc)));
  }

  /* resources */
  if (res) {
    const lines: string[] = []; let size = 0;
    for (const s of res.strings()) {
      const a = addressesIn(s.value); for (const u of a.urls) url(u, `${arscItem!.source} (${s.name})`);
      if (size < 3_000_000) { const l = `  <string name="${escape(s.name.slice(s.name.indexOf("/") + 1))}">${escape(clip(s.value, 5000))}</string>`; lines.push(l); size += l.length; }
    }
    if (lines.length) keep("decoded/res/values/strings.xml", enc.encode(`<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${lines.join("\n")}\n</resources>\n`));
    if (res.locales.length) fact("locales", "Languages", `${res.locales.length}: ${res.locales.slice(0, 30).join(", ")}${res.locales.length > 30 ? ", …" : ""}`, arscItem!.source);
  }

  /* code */
  const dexes = items.filter((i) => /^classes\d*\.dex$/.test(i.path)).slice(0, 200).map((i) => ({ name: i.source, bytes: i.data }));
  const dex: DexSummary | undefined = dexes.length ? summariseDex(dexes) : undefined;
  const libs = new Map<string, string>(), abis = new Set<string>();
  for (const i of items) { const m = /^lib\/([^/]+)\/([^/]+)$/.exec(i.path); if (m) { abis.add(m[1]!); if (!libs.has(m[2]!)) libs.set(m[2]!, i.source); } }
  if (dex) {
    out.limitations.push(...dex.notes); out.codeTree = dex.tree;
    for (const u of dex.urls) url(u.value, u.source);
    for (const h of dex.hosts) url(h.value, `${h.source} (host name)`);
    for (const l of dex.deepLinks.slice(0, 100)) if (!out.entryPoints.some((e) => e.kind === "deep-link" && l.value.startsWith(e.name.split("://")[0] + "://"))) out.entryPoints.push({ kind: "deep-link", name: l.value, exposed: false, detail: "a link in the code; the manifest does not register its scheme", source: l.source });
    const where = dexes.length === 1 ? dexes[0]!.name : `${dexes.length} dex files`;
    fact("classes", "Classes", String(dex.classes), where); fact("methods", "Methods referred to", String(dex.methods), where); if (dex.nativeMethods) fact("nativeMethods", "Methods written in native code", String(dex.nativeMethods), where);
    fact("shortNames", "Classes with one- or two-letter names", `${Math.round(dex.obfuscation.share * 100)}%`, where);
    if (dex.obfuscation.likely) out.limitations.push(`${Math.round(dex.obfuscation.share * 100)}% of the classes have one- or two-letter names, as code renamed by R8 or ProGuard does. Libraries inside it can be missing from the list.`);
    const keys: string[] = []; let size = 0;
    for (const d of dexes) try { for (const s of parseDex(d.bytes).stringsWhere(keyShaped)) { if ((size += s.length + 1) > 1_000_000) break; keys.push(s); } } catch { /* noted by summariseDex */ }
    if (keys.length) keep("decoded/strings-in-code.txt", enc.encode(keys.join("\n") + "\n"));
  } else if (form !== "AAR") out.limitations.push(form === "APK" ? "The package holds no classes.dex: it has no Java or Kotlin code, or is one part of a split app." : "No classes.dex was found.");
  const libDir = form === "AAR" ? "jni/" : "lib/"; if (abis.size) fact("abis", "Processor types", [...abis].sort().join(", "), libDir); if (libs.size) fact("nativeLibraries", "Native libraries", String(libs.size), libDir);
  if (opened.splits.length) fact("splits", form === "AAB" ? "Extra modules" : "Other APKs in the package", `${opened.splits.length}: ${opened.splits.slice(0, 20).join(", ")}`, form === "AAB" ? "*/manifest/AndroidManifest.xml" : "*.apk");
  const jars = form === "AAR" ? items.filter((i) => /^(?:classes|libs\/[^/]+)\.jar$/.test(i.path)).slice(0, 100) : [];
  let left = MAX_UNPACKED_BYTES; for (const j of jars) left -= readJar(out, j, left, o);
  readDependencies(out, items); findSdks(out, items, dex?.packages ?? new Map(out.codeTree.map((c) => [c.name, c.classes])), libs); readFrameworkFiles(out, items, keep);
  if (form !== "APK" && form !== "AAB" && form !== "AAR") for (const i of items) if (/\.(?:[cm]?js|html?|json)$/i.test(i.path) && i.path.startsWith("assets/")) keep(i.source, i.data); // the caller unpacks an APK's own files, not those of APKs inside
  const packer = out.sdks.find((s) => s.name.endsWith("(packer)")); if (packer) { finding(out, "medium", "The real code is hidden by a packer", `${packer.name} unpacks the app's code only when it runs, so what was read here is mostly the wrapper.`, packer.source); out.limitations.push("The app's own code is packed and was not read."); }
  const tools = out.sdks.filter((s) => s.name.endsWith("(debugging tool)")); if (tools.length) finding(out, "low", "Debugging tools are in the app", `${tools.map((t) => t.name.replace(" (debugging tool)", "")).join(", ")}: meant for test builds; they can expose data on the device.`, tools[0]!.source);

  /* signing */
  const sign = readApkSigning(form === "AAB" ? undefined : opened.apk, opened.signedEntries); out.signing = sign.signing; out.limitations.push(...sign.notes);
  if (sign.playStamp) fact("playStamp", "Came through Google Play", "yes: it carries Play's own block", "APK Signing Block");
  if (sign.signing.some((s) => /\bCN=Android Debug\b/.test(s.subject ?? ""))) finding(out, "high", "Signed with a debug key", "The certificate has the name Android's tools give to the test key they make on a developer's machine. Such keys have a password everybody knows, and stores refuse them.", sign.signing.find((s) => /Android Debug/.test(s.subject ?? ""))!.source);
  const shared = sign.signing.find((s) => s.validFrom === "2008-02-29T01:33:46Z" && /\bCN=Android, OU=Android, O=Android\b/.test(s.subject ?? ""));
  if (shared) finding(out, "high", "Signed with Android's public test key", "The certificate has the name and dates of the test key that is published with Android's source code. Anyone can sign a changed copy with it, and Android accepts that as an update of this app.", shared.source);
  if (form !== "AAB" && opened.apk && sign.signing.length && sign.signing.every((s) => s.scheme.includes("(v1)"))) finding(out, "medium", "Only signed with the old JAR scheme (v1)", "It does not protect the whole file. On Android versions before 7, and unpatched ones up to 8, code could be added to such an app without breaking the signature (Janus, CVE-2017-13156).", sign.signing[0]!.source);
  if (form !== "AAB" && opened.apk && !sign.signing.length) out.limitations.push("No signature was found; Android refuses to install an unsigned app.");
  else if (form === "AAR" && !sign.signing.length) out.limitations.push("No signature was found in the file; repositories publish a library's signature next to it.");
  else if (!opened.apk && form === "APK") out.limitations.push("Only the unpacked files were there, so signatures of scheme v2 and later could not be looked for.");
  if (sign.signing.length) out.limitations.push("Certificates were read, not verified: the signature itself was not checked.");

  /* one address once, and no secrets in what is shown */
  if (out.urls.length >= MAX_URLS) out.limitations.push(`Only the first ${MAX_URLS} addresses were kept.`);
  const seen = new Set<string>(); out.urls = out.urls.filter((u) => !seen.has(u.url) && seen.add(u.url));
  const safe = redactList(out.urls.map((u) => u.url)); out.urls = out.urls.map((u, i) => ({ ...u, url: safe[i]! }));
  const links = redactList(out.entryPoints.map((e) => e.name.replace(/\n/g, " "))); out.entryPoints.forEach((e, i) => { e.name = links[i]!; });
  return out;
}

import type { ExpoConfig } from "expo/config";
import {
	AndroidConfig,
	type ConfigPlugin,
	withAndroidManifest,
	withGradleProperties,
	withProjectBuildGradle,
} from "expo/config-plugins";
// Expo's config loader transpiles only this file, so it cannot import sibling
// TS modules — this mirrors lib/auth/google-redirect.ts (keep the two in sync).
const googleReversedClientIdScheme = (clientId: string | undefined): string | undefined => {
	const suffix = ".apps.googleusercontent.com";
	if (!clientId?.endsWith(suffix)) return undefined;
	const prefix = clientId.slice(0, -suffix.length);
	if (!/^[a-z0-9][a-z0-9+.-]*$/i.test(prefix)) return undefined;
	return `com.googleusercontent.apps.${prefix}`;
};

// Google OAuth on Android cannot use expo-auth-session's default redirect.
// The provider derives `<applicationId>:/oauthredirect`, but our Android
// package contains underscores, which are invalid in a URI scheme (RFC 3986),
// so Google rejects the authorization request with `400 invalid_request`
// before the consent screen ever renders — registering the underscore scheme
// in the manifest (the previous fix) can't help because Google never
// redirects at all. The app instead passes Google's reversed-client-id
// redirect (`com.googleusercontent.apps.<id>:/oauthredirect`, built in
// lib/auth/google-redirect.ts and wired up in lib/auth/index.tsx), and the
// plugin below registers that scheme in the Android manifest at prebuild so
// the browser can hand the callback back to the app. iOS needs none of this:
// its bundle id uses hyphens (a valid scheme Google accepts) and Expo
// registers it in CFBundleURLSchemes automatically.
//
// The iOS bundle id uses HYPHENS (me.ethanasm.vacation-price-tracker) because
// Apple disallows underscores in CFBundleIdentifier; Android keeps underscores
// (valid there). The two ids therefore differ by design — make sure the iOS
// vs Android Google OAuth clients are each registered with the matching id.
const ANDROID_PACKAGE = "me.ethanasm.vacation_price_tracker";
const IOS_BUNDLE_ID = "me.ethanasm.vacation-price-tracker";

const ANDROID_OAUTH_SCHEME = googleReversedClientIdScheme(
	process.env.EXPO_PUBLIC_GOOGLE_OAUTH_CLIENT_ID_ANDROID,
);

const withAndroidOAuthRedirectScheme: ConfigPlugin = (cfg) =>
	withAndroidManifest(cfg, (manifestCfg) => {
		if (!ANDROID_OAUTH_SCHEME) {
			console.warn(
				"[app.config] EXPO_PUBLIC_GOOGLE_OAUTH_CLIENT_ID_ANDROID is missing or invalid — the Google OAuth redirect scheme was NOT registered, so Android sign-in cannot complete in this build.",
			);
			return manifestCfg;
		}
		// appendScheme doesn't dedupe, so guard for non-clean prebuild reruns.
		if (!AndroidConfig.Scheme.hasScheme(ANDROID_OAUTH_SCHEME, manifestCfg.modResults)) {
			manifestCfg.modResults = AndroidConfig.Scheme.appendScheme(
				ANDROID_OAUTH_SCHEME,
				manifestCfg.modResults,
			);
		}
		return manifestCfg;
	});

// The e2e APK reaches the loopback VPT e2e backend over cleartext
// http://10.0.2.2:8010 (see infra/docker-compose.e2e.yml). Android API 28+
// release builds block cleartext by default, so the e2e build needs
// android:usesCleartextTraffic="true" in its manifest. Gated on
// EXPO_PUBLIC_E2E_MODE (set only by the e2e build profile / mobile.yml),
// so prod/preview builds keep the strict HTTPS-only policy.
const IS_E2E_BUILD = process.env.EXPO_PUBLIC_E2E_MODE === "1";

const withE2EAndroidCleartext: ConfigPlugin = (cfg) =>
	withAndroidManifest(cfg, (manifestCfg) => {
		const application = manifestCfg.modResults.manifest.application?.[0];
		if (application) {
			application.$["android:usesCleartextTraffic"] = "true";
		}
		return manifestCfg;
	});

// Android 14+ turns on GWP-ASan, a sampling memory checker, for about 1% of app
// launches. It records a stack trace on sampled frees by following frame
// pointers. While Hermes compiles JS on its own separate stack, the frame-pointer
// register can hold a stale value that Android's bounds check (made for the main
// stack) accepts, so a sampled launch dies with SIGSEGV in libc.so, called from
// libhermesvm.so. Seen on x86_64 (the e2e emulator); not confirmed on ARM phones.
// Hermes 260318099 already has a partial fix that doesn't stop it. Remove this
// once the issue below is closed and an e2e run with "always" passes ("always"
// crashed nearly every launch in PR 487):
// https://github.com/software-mansion/react-native-reanimated/issues/10960
const withoutGwpAsan: ConfigPlugin = (cfg) =>
	withAndroidManifest(cfg, (manifestCfg) => {
		const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifestCfg.modResults);
		application.$["android:gwpAsanMode"] = "never";
		return manifestCfg;
	});

const config: ExpoConfig = {
	name: "Price Tracker",
	slug: "vacation-price-tracker",
	owner: "ethanasm",
	// runtimeVersion below derives the expo-updates runtime from this string.
	// mobile-deploy.yml bumps it per release. An Expo SDK upgrade or a new Google
	// client ID must bump it in the same PR: OTA updates go to every install with
	// this version. New-SDK JS crashes on an old-SDK binary, and Android sign-in
	// returns to an address built into the binary from the client ID.
	version: "0.10.0",
	orientation: "default",
	icon: "./assets/icon.png",
	scheme: "vpt",
	userInterfaceStyle: "automatic",
	ios: {
		icon: { light: "./assets/icon.png", dark: "./assets/icon-dark.png" },
		bundleIdentifier: IOS_BUNDLE_ID,
		supportsTablet: true,
		// ios.config must be a defined object — Expo's withUsesNonExemptEncryption
		// plugin does `'usesNonExemptEncryption' in config.ios.config`.
		config: {
			usesNonExemptEncryption: false,
		},
		infoPlist: {
			// No explicit UISupportedInterfaceOrientations: `orientation` above drives
			// iOS too (a portrait-only list here would keep rotation locked).
			ITSAppUsesNonExemptEncryption: false,
			// The iOS simulator hits the FastAPI dev server on localhost over the
			// dev cert; scope the insecure exception to localhost so prod policy
			// stays strict.
			NSAppTransportSecurity: {
				NSAllowsLocalNetworking: true,
				NSExceptionDomains: {
					localhost: {
						NSIncludesSubdomains: true,
						NSExceptionAllowsInsecureHTTPLoads: true,
					},
				},
			},
		},
	},
	android: {
		package: ANDROID_PACKAGE,
		adaptiveIcon: {
			foregroundImage: "./assets/adaptive-icon.png",
			monochromeImage: "./assets/adaptive-icon-monochrome.png",
			backgroundColor: "#142529",
		},
	},
	// SDK 58 defaults web output to "server"; this app's web export is a static
	// single-page compile check with no server to run.
	web: {
		output: "single",
	},
	plugins: [
		"expo-router",
		"expo-font",
		"expo-secure-store",
		// iOS only: adds the Sign in with Apple entitlement.
		"expo-apple-authentication",
		["expo-notifications", { icon: "./assets/notification-icon.png" }],
		[
			"expo-splash-screen",
			{
				// image MUST stay set or the release Android build fails at
				// processReleaseResources ("drawable/splashscreen_logo not found").
				image: "./assets/splash.png",
				imageWidth: 200,
				backgroundColor: "#142529",
				resizeMode: "contain",
			},
		],
	],
	experiments: {
		typedRoutes: true,
	},
	runtimeVersion: {
		policy: "appVersion",
	},
	// P4 (mobile-cicd): EAS Update wiring. expo-updates resolves OTA bundles from
	// this URL; the runtime version is derived from `version` above via the
	// runtimeVersion.policy='appVersion' setting.
	updates: {
		url: "https://u.expo.dev/6ab19d8f-51fd-4bce-b47f-4b2828209c04",
	},
	extra: {
		// Links this app to the EAS project (created via `eas init`). Required for
		// `eas build`/`eas update` and Expo push tokens.
		eas: {
			projectId: "6ab19d8f-51fd-4bce-b47f-4b2828209c04",
		},
	},
};

// ── Store-build trims (Android) ──────────────────────────────────────────
// EAS store builds spent ~20 of their ~21 min in Gradle, mostly compiling the
// native modules' C++ for four ABIs. Two trims, applied only when the EAS
// profile sets VPT_ANDROID_STORE_BUILD=1 (preview-store and production in
// eas.json):
//
// - ARM ABIs only. Play serves each phone a single ABI and phones are ARM;
//   x86 / x86_64 are for emulators and x86 ChromeOS devices (many of which
//   can still run ARM apps through translation; check Play Console's
//   "devices no longer supported" count after an upload). The
//   emulator-facing profiles and the mobile.yml e2e build (x86_64 via -P)
//   don't set the flag.
// - Skip lintVital*. Store builds were the only place Android lint ran (the
//   e2e build already passes `-x lintVital*`), so this is a deliberate trade:
//   CI's ESLint + tsc gate the code, and after native dependency bumps run
//   `./gradlew :app:lintRelease` locally from a prebuilt android/ dir.
const IS_STORE_BUILD = process.env.VPT_ANDROID_STORE_BUILD === "1";
const STORE_ABIS = "armeabi-v7a,arm64-v8a";
const LINT_VITAL_MARKER = "// vpt: skip lintVital on store builds";

const withStoreAbis: ConfigPlugin = (cfg) =>
	withGradleProperties(cfg, (gradleCfg) => {
		const props = gradleCfg.modResults;
		const existing = props.find(
			(item) => item.type === "property" && item.key === "reactNativeArchitectures",
		);
		if (existing && existing.type === "property") {
			existing.value = STORE_ABIS;
		} else {
			props.push({ type: "property", key: "reactNativeArchitectures", value: STORE_ABIS });
		}
		return gradleCfg;
	});

const withoutLintVital: ConfigPlugin = (cfg) =>
	withProjectBuildGradle(cfg, (gradleCfg) => {
		// The block below is Groovy; skip (and keep lint) if a future template
		// switches the root build file to Kotlin DSL.
		if (gradleCfg.modResults.language !== "groovy") return gradleCfg;
		if (!gradleCfg.modResults.contents.includes(LINT_VITAL_MARKER)) {
			gradleCfg.modResults.contents += `
${LINT_VITAL_MARKER}
subprojects {
  tasks.matching { it.name.startsWith("lintVital") }.configureEach { enabled = false }
}
`;
		}
		return gradleCfg;
	});

const withMods = withoutGwpAsan(
	withAndroidOAuthRedirectScheme(IS_E2E_BUILD ? withE2EAndroidCleartext(config) : config),
);

export default IS_STORE_BUILD ? withoutLintVital(withStoreAbis(withMods)) : withMods;

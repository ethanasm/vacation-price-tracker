const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { adoptSceneLifecycleInAppDelegate } = require("../with-ios-scene-lifecycle");

// Verbatim AppDelegate.swift from expo-template-bare-minimum@57.0.36 / @58.0.39.
const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const SDK57 = fixture("AppDelegate.sdk57.swift");
const SDK58 = fixture("AppDelegate.sdk58.swift");

test("hands window creation and RN start-up to the scene delegate", () => {
	const out = adoptSceneLifecycleInAppDelegate(SDK57);
	assert.match(out, /class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider \{/);
	assert.doesNotMatch(out, /startReactNative/);
	assert.doesNotMatch(out, /UIWindow\(frame:/);
	assert.match(out, /return super\.application\(application, didFinishLaunchingWithOptions/);
	// Nothing after the matched block is eaten: the linking overrides and the
	// React Native delegate survive untouched.
	assert.equal(out.split("// Linking API")[1], SDK57.split("// Linking API")[1]);
});

test("matches the SDK 58 template's AppDelegate apart from the marker", () => {
	// SDK 58 dropped the linking overrides (its scene delegate forwards URLs), so
	// compare everything up to them.
	const head = (s) => s.split("  // Linking API")[0].split("}\n\nclass ReactNativeDelegate")[0].trimEnd();
	const ours = head(adoptSceneLifecycleInAppDelegate(SDK57)).replace("    // [with-ios-scene-lifecycle]\n", "");
	assert.equal(ours, head(SDK58));
});

test("is idempotent across non-clean prebuilds", () => {
	const once = adoptSceneLifecycleInAppDelegate(SDK57);
	assert.equal(adoptSceneLifecycleInAppDelegate(once), once);
});

test("tells you to delete the plugin once the template adopts UIScene itself", () => {
	assert.throws(() => adoptSceneLifecycleInAppDelegate(SDK58), /delete apps\/mobile\/plugins/);
});

test("fails loudly when the template no longer matches", () => {
	assert.throws(
		() => adoptSceneLifecycleInAppDelegate("class AppDelegate: ExpoAppDelegate {}\n"),
		/does not match the Expo SDK 57 template/,
	);
});

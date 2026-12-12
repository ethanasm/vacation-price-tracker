// Adopts the UIScene life cycle on iOS at prebuild.
//
// Apps built with the iOS 27 SDK trap at launch on iOS 27 (EXC_BREAKPOINT in
// `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`) unless they
// declare a scene manifest. expo@57 already ships the runtime half
// (`ExpoAppSceneDelegate`: creates the window from the scene, starts React
// Native into it, rebuilds cold-start launch options for
// `Linking.getInitialURL()`, and re-feeds URL / user-activity / life-cycle
// events to the AppDelegate), but the SDK 57 prebuild template never wires it
// up. The SDK 58 template does; this plugin applies the same three changes to
// the SDK 57 template:
//
//   1. AppDelegate conforms to `ExpoReactNativeFactoryProvider` and no longer
//      creates the window / starts React Native itself.
//   2. `SceneDelegate.swift` (a bare `ExpoAppSceneDelegate` subclass) is added
//      to the app target.
//   3. Info.plist declares a single-scene `UIApplicationSceneManifest`.
//
// Delete this plugin when upgrading to Expo SDK 58+, whose template does this.
// Plain JS (not TS) because Expo's config loader transpiles only app.config.ts.
const fs = require("node:fs");
const path = require("node:path");
const {
	IOSConfig,
	withAppDelegate,
	withInfoPlist,
	withXcodeProject,
} = require("expo/config-plugins");

const PROVIDER = "ExpoReactNativeFactoryProvider";
// Left in the patched AppDelegate so reruns can tell our edit apart from a
// template that adopts UIScene on its own (SDK 58+), which must fail loudly.
const MARKER = "// [with-ios-scene-lifecycle]";

const SCENE_DELEGATE_SWIFT = `internal import Expo

// Added by plugins/with-ios-scene-lifecycle.js: ExpoAppSceneDelegate creates
// the window and starts React Native under the scene-based life cycle
// (required by the iOS 27 SDK).
@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
}
`;

// The SDK 57 template's window creation + startReactNative block.
const START_RN_BLOCK =
	/\n[ \t]*#if os\(iOS\) \|\| os\(tvOS\)\n[ \t]*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n[ \t]*factory\.startReactNative\([\s\S]*?\)\n[ \t]*#endif\n(?:[ \t]*\n)?/;

function adoptSceneLifecycleInAppDelegate(contents) {
	if (contents.includes(MARKER)) return contents; // already applied (non-clean prebuild)
	if (contents.includes(PROVIDER)) {
		throw new Error(
			"[with-ios-scene-lifecycle] the Expo template already adopts the UIScene life cycle; " +
				"delete apps/mobile/plugins/with-ios-scene-lifecycle.js and its app.config.ts entry.",
		);
	}
	const classDecl = /class AppDelegate: ExpoAppDelegate \{/;
	if (!classDecl.test(contents) || !START_RN_BLOCK.test(contents)) {
		throw new Error(
			"[with-ios-scene-lifecycle] AppDelegate.swift does not match the Expo SDK 57 template; " +
				"update the plugin (or drop it if the template now adopts UIScene itself).",
		);
	}
	return contents
		.replace(classDecl, `class AppDelegate: ExpoAppDelegate, ${PROVIDER} {`)
		.replace(
			START_RN_BLOCK,
			`\n    ${MARKER}\n` +
				"    // The window is created and React Native is started by `SceneDelegate` under the\n" +
				"    // scene-based life cycle (required by the iOS 27 SDK).\n",
		);
}

const SCENE_MANIFEST = {
	UIApplicationSupportsMultipleScenes: false,
	UISceneConfigurations: {
		UIWindowSceneSessionRoleApplication: [
			{
				UISceneConfigurationName: "Default Configuration",
				UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
			},
		],
	},
};

const withIosSceneLifecycle = (config) => {
	config = withAppDelegate(config, (cfg) => {
		if (cfg.modResults.language !== "swift") {
			throw new Error("[with-ios-scene-lifecycle] expected a Swift AppDelegate");
		}
		cfg.modResults.contents = adoptSceneLifecycleInAppDelegate(cfg.modResults.contents);
		return cfg;
	});

	config = withXcodeProject(config, (cfg) => {
		const projectName = IOSConfig.XcodeUtils.getProjectName(cfg.modRequest.projectRoot);
		const relPath = `${projectName}/SceneDelegate.swift`;
		fs.writeFileSync(path.join(cfg.modRequest.platformProjectRoot, relPath), SCENE_DELEGATE_SWIFT);
		// Skip the add on non-clean prebuild reruns, where the file is already in the target.
		if (!cfg.modResults.hasFile(relPath)) {
			cfg.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
				filepath: relPath,
				groupName: projectName,
				project: cfg.modResults,
			});
		}
		return cfg;
	});

	config = withInfoPlist(config, (cfg) => {
		cfg.modResults.UIApplicationSceneManifest = SCENE_MANIFEST;
		return cfg;
	});

	return config;
};

module.exports = withIosSceneLifecycle;
module.exports.adoptSceneLifecycleInAppDelegate = adoptSceneLifecycleInAppDelegate;

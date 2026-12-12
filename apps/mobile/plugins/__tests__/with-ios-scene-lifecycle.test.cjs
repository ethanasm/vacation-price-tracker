const { test } = require("node:test");
const assert = require("node:assert/strict");
const { adoptSceneLifecycleInAppDelegate } = require("../with-ios-scene-lifecycle");

// The relevant slice of the Expo SDK 57 bare template's AppDelegate.swift.
const SDK57_APP_DELEGATE = `@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

test("hands window creation and RN start-up to the scene delegate", () => {
	const out = adoptSceneLifecycleInAppDelegate(SDK57_APP_DELEGATE);
	assert.match(out, /class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider \{/);
	assert.doesNotMatch(out, /startReactNative/);
	assert.doesNotMatch(out, /UIWindow\(frame:/);
	assert.match(out, /return super\.application\(application, didFinishLaunchingWithOptions/);
});

test("is idempotent across non-clean prebuilds", () => {
	const once = adoptSceneLifecycleInAppDelegate(SDK57_APP_DELEGATE);
	assert.equal(adoptSceneLifecycleInAppDelegate(once), once);
});

test("fails loudly when the template no longer matches", () => {
	assert.throws(
		() => adoptSceneLifecycleInAppDelegate("class AppDelegate: ExpoAppDelegate {}\n"),
		/does not match the Expo SDK 57 template/,
	);
});

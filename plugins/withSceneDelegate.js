// iOS 27 (Xcode 27 SDK) refuses to launch apps that don't adopt the UIScene life cycle:
//   "Application failed to launch: UIScene life cycle is required for apps built with this SDK."
// Expo 57 ships the scene delegate (ExpoAppSceneDelegate) but the generated project doesn't turn it on.
// This plugin does that on every `expo prebuild`, so local builds and EAS builds both get it:
//   - AppDelegate conforms to ExpoReactNativeFactoryProvider and no longer creates the window itself
//   - a SceneDelegate subclass of ExpoAppSceneDelegate creates the window and starts React Native
//   - Info.plist declares that scene delegate
// Remove this plugin once Expo's own template generates the scene setup.
const { withAppDelegate, withInfoPlist } = require("expo/config-plugins");

const MARKER = "class SceneDelegate: ExpoAppSceneDelegate";
const WINDOW_BLOCK = /#if os\(iOS\) \|\| os\(tvOS\)\s*\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\s*\n\s*factory\.startReactNative\([\s\S]*?\)\s*\n#endif\s*\n/;

function patchAppDelegate(source) {
  if (source.includes(MARKER)) return source;
  if (!/class AppDelegate: ExpoAppDelegate \{/.test(source) || !WINDOW_BLOCK.test(source)) {
    throw new Error("withSceneDelegate: AppDelegate.swift doesn't match the expected Expo template. Check whether Expo now sets up the scene delegate itself, and update or remove plugins/withSceneDelegate.js.");
  }
  return source
    .replace("class AppDelegate: ExpoAppDelegate {", "class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {")
    .replace(WINDOW_BLOCK, "    // The window and React Native are started by SceneDelegate (iOS 27 scene life cycle).\n")
    + `\n// iOS 27 requires the UIScene life cycle; Expo's base class creates the window and starts React Native.\n${MARKER} {}\n`;
}

module.exports = function withSceneDelegate(config) {
  config = withAppDelegate(config, (mod) => {
    if (mod.modResults.language !== "swift") throw new Error("withSceneDelegate: expected a Swift AppDelegate.");
    mod.modResults.contents = patchAppDelegate(mod.modResults.contents);
    return mod;
  });
  return withInfoPlist(config, (mod) => {
    mod.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          { UISceneConfigurationName: "Default", UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate" },
        ],
      },
    };
    return mod;
  });
};

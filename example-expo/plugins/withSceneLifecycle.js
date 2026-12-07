// Host-app-only config plugin (not part of the library).
//
// iOS 27 stops an app built with the iOS 27 SDK that does not adopt the UIScene
// life cycle. The prebuild AppDelegate still creates its window and starts
// React Native in didFinishLaunching, before any scene connects; the
// SceneDelegate added here only attaches that same window to the scene, so
// React Native (and the cache server) start exactly once.
const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');
const {
  mergeContents,
} = require('@expo/config-plugins/build/utils/generateCode');

const SCENE_DELEGATE_SWIFT = `@objc(SceneDelegate)
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
      let appDelegate = UIApplication.shared.delegate as? AppDelegate,
      let window = appDelegate.window
    else { return }
    window.windowScene = windowScene
    self.window = window
    window.makeKeyAndVisible()
  }
}
`;

const withSceneManifest = (config) =>
  withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: 'SceneDelegate',
          },
        ],
      },
    };
    return cfg;
  });

const withSceneDelegateClass = (config) =>
  withAppDelegate(config, (cfg) => {
    if (cfg.modResults.language !== 'swift') {
      throw new Error(
        'withSceneLifecycle: expected a Swift AppDelegate from expo prebuild'
      );
    }
    const merged = mergeContents({
      tag: 'cache-video-example-scene-delegate',
      src: cfg.modResults.contents,
      newSrc: SCENE_DELEGATE_SWIFT,
      anchor: /^class ReactNativeDelegate/m,
      offset: 0,
      comment: '//',
    });
    cfg.modResults.contents = merged.contents;
    return cfg;
  });

module.exports = (config) => withSceneDelegateClass(withSceneManifest(config));

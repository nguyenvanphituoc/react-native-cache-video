#!/usr/bin/env bash
# Makes a consumer app OUTSIDE this repository and installs the packed package
# into it as an ordinary dependency: what a person who runs `npm install
# react-native-cache-video` does, and nothing more than the README tells.
#
#   consumer-app.sh cli|expo <tarball> <folder>   makes <folder>/<cli|expo>
#
# The apps are a React Native CLI app (RN 0.81) and an Expo app (SDK 54). Each
# plays one public HLS stream through the core (`rustPlayback`) when it starts,
# and shows the server state. The setup of the README is applied here as the
# README gives it: the Android network security config for 127.0.0.1 (CLI), the
# iOS exception for 127.0.0.1 and localhost (CLI), and the config plugin (Expo).
# What else is written is the platform's own, not the library's: the iOS 27
# scene life cycle that every app built with that SDK needs.
#
# An app is made again only when the tarball changed.
set -euo pipefail

KIND="${1:-}"
TARBALL="${2:-}"
DEST="${3:-}"
case "$KIND" in cli | expo) ;; *)
  echo "usage: consumer-app.sh cli|expo <tarball> <folder>" >&2
  exit 2
  ;;
esac
[ -f "$TARBALL" ] && [ -n "$DEST" ] || {
  echo "usage: consumer-app.sh cli|expo <tarball> <folder>" >&2
  exit 2
}

TARBALL="$(cd "$(dirname "$TARBALL")" && pwd)/$(basename "$TARBALL")"
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd)"
APP="$DEST/$KIND"
LOG="$DEST/$KIND.create.log"
STAMP="$(shasum -a 256 "$TARBALL" | cut -d' ' -f1)"
if [ -f "$APP/.rncv-tarball" ] && [ "$(cat "$APP/.rncv-tarball")" = "$STAMP" ]; then
  echo "consumer app $KIND is current ($APP)"
  exit 0
fi
case "$DEST" in
  "$(cd "$(dirname "$0")/../.." && pwd)"/*)
    echo "error: the consumer app must be outside the repository" >&2
    exit 2
    ;;
esac
rm -rf "$APP"
echo "making the $KIND consumer app in $APP (log: $LOG)"
: >"$LOG"

# --- what both apps show --------------------------------------------------------

write_app_source() {
  cat >"$1" <<'TSX'
import 'react-native-url-polyfill/auto';
import * as React from 'react';
import { SafeAreaView, StyleSheet, Text, View } from 'react-native';
import Video from 'react-native-video';
import {
  CacheManagerProvider,
  getServerState,
  useProxyCacheManager,
} from 'react-native-cache-video';

const STREAM = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

function Player() {
  const { cacheManager } = useProxyCacheManager();
  const [uri, setUri] = React.useState<string>();
  const [state, setState] = React.useState('starting');
  React.useEffect(() => {
    const timer = setInterval(() => {
      const server = getServerState();
      setState(server.status);
      if (server.status === 'ready') {
        setUri(cacheManager.reverseProxyURL(STREAM));
        clearInterval(timer);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [cacheManager]);
  return (
    <SafeAreaView style={styles.screen}>
      <Text testID="server-state" style={styles.text}>{`server: ${state}`}</Text>
      <View style={styles.screen}>
        {uri ? (
          <Video
            style={styles.screen}
            resizeMode="cover"
            source={{ uri }}
            repeat
          />
        ) : null}
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <CacheManagerProvider rustPlayback>
      <Player />
    </CacheManagerProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  text: { color: '#fff', padding: 8 },
});
TSX
}

install_package() {
  # an ordinary dependency: the tarball, plus what its README lists as peers
  (cd "$APP" && npm install --no-audit --no-fund "$TARBALL" \
    react-native-blob-util@^0.24.10 react-native-url-polyfill@^2.0.0 \
    react-native-video@^6.19.2) >>"$LOG" 2>&1
}

# --- React Native CLI -----------------------------------------------------------

make_cli() {
  (cd "$DEST" && npx --yes @react-native-community/cli@20.2.0 init RncvConsumerCli \
    --version 0.81.6 --directory cli --skip-install --skip-git-init --pm npm \
    --install-pods false --package-name com.rncvconsumercli) >>"$LOG" 2>&1
  (cd "$APP" && npm install --no-audit --no-fund) >>"$LOG" 2>&1
  install_package
  write_app_source "$APP/App.tsx"

  # README, "React Native CLI": cleartext to the proxy on loopback, nothing else
  local res="$APP/android/app/src/main/res/xml" manifest="$APP/android/app/src/main/AndroidManifest.xml"
  mkdir -p "$res"
  cat >"$res/network_security_config.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
        <domain includeSubdomains="false">localhost</domain>
    </domain-config>
</network-security-config>
XML
  sed -i '' 's|<application|<application android:networkSecurityConfig="@xml/network_security_config"|' "$manifest"
  local plist="$APP/ios/RncvConsumerCli/Info.plist"
  /usr/libexec/PlistBuddy \
    -c 'Delete :NSAppTransportSecurity' "$plist" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy \
    -c 'Add :NSAppTransportSecurity dict' \
    -c 'Add :NSAppTransportSecurity:NSExceptionDomains dict' \
    -c 'Add :NSAppTransportSecurity:NSExceptionDomains:127.0.0.1 dict' \
    -c 'Add :NSAppTransportSecurity:NSExceptionDomains:127.0.0.1:NSExceptionAllowsInsecureHTTPLoads bool true' \
    -c 'Add :NSAppTransportSecurity:NSExceptionDomains:localhost dict' \
    -c 'Add :NSAppTransportSecurity:NSExceptionDomains:localhost:NSExceptionAllowsInsecureHTTPLoads bool true' \
    "$plist"

  # the platform's own, and the same as example/ needs: workarounds for the
  # Xcode 26/27 compiler in RN 0.81's bundled fmt and Folly, and pods that name a
  # deployment target older than the SDK builds. Taken from example/ios/Podfile.
  node - "$APP/ios/Podfile" "$(dirname "$0")/../../example/ios/Podfile" <<'JS'
const fs = require('fs');
const [target, source] = process.argv.slice(2);
const from = fs.readFileSync(source, 'utf8');
const start = from.indexOf('    # Xcode 26 (clang >= 20)');
const end = from.indexOf('\n  end\nend', start);
const workaround = from.slice(start, end + 1);
const podfile = fs.readFileSync(target, 'utf8');
const marker = 'post_install do |installer|\n';
fs.writeFileSync(target, podfile.replace(marker, `${marker}${workaround}`));
JS

  # the platform's own: UIScene for the iOS 27 SDK, as example/ does
  local delegate="$APP/ios/RncvConsumerCli/AppDelegate.swift"
  if [ -f "$delegate" ]; then
    cat >>"$delegate" <<'SWIFT'

@objc(SceneDelegate)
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
SWIFT
    /usr/libexec/PlistBuddy \
      -c 'Add :UIApplicationSceneManifest dict' \
      -c 'Add :UIApplicationSceneManifest:UIApplicationSupportsMultipleScenes bool false' \
      -c 'Add :UIApplicationSceneManifest:UISceneConfigurations dict' \
      -c 'Add :UIApplicationSceneManifest:UISceneConfigurations:UIWindowSceneSessionRoleApplication array' \
      -c 'Add :UIApplicationSceneManifest:UISceneConfigurations:UIWindowSceneSessionRoleApplication:0 dict' \
      -c 'Add :UIApplicationSceneManifest:UISceneConfigurations:UIWindowSceneSessionRoleApplication:0:UISceneConfigurationName string Default Configuration' \
      -c 'Add :UIApplicationSceneManifest:UISceneConfigurations:UIWindowSceneSessionRoleApplication:0:UISceneDelegateClassName string SceneDelegate' \
      "$plist"
  fi
}

# --- Expo -----------------------------------------------------------------------

make_expo() {
  # not named "expo": the tool refuses a name that is a dependency's
  rm -rf "$DEST/rncvconsumerexpo"
  (cd "$DEST" && npx --yes create-expo-app@latest rncvconsumerexpo \
    --template expo-template-blank-typescript@sdk-54 --no-install --yes) >>"$LOG" 2>&1
  mv "$DEST/rncvconsumerexpo" "$APP"
  (cd "$APP" && npm install --no-audit --no-fund) >>"$LOG" 2>&1
  install_package
  write_app_source "$APP/App.tsx"
  # README, "Expo": the config plugin, and a package name for the native projects
  node - "$APP/app.json" <<'JS'
const fs = require('fs');
const file = process.argv[2];
const json = JSON.parse(fs.readFileSync(file, 'utf8'));
json.expo.plugins = [...(json.expo.plugins ?? []), 'react-native-cache-video'];
json.expo.android = { ...json.expo.android, package: 'com.rncvconsumerexpo' };
json.expo.ios = { ...json.expo.ios, bundleIdentifier: 'com.rncvconsumerexpo' };
fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
JS
  # the platform's own: the scene life cycle of the iOS 27 SDK, and pods that
  # name an older deployment target than that SDK builds
  mkdir -p "$APP/plugins"
  cp "$(dirname "$0")/../../example-expo/plugins/withSceneLifecycle.js" "$APP/plugins/"
  cp "$(dirname "$0")/../../example-expo/plugins/withPodDeploymentTarget.js" "$APP/plugins/"
  node - "$APP/app.json" <<'JS'
const fs = require('fs');
const file = process.argv[2];
const json = JSON.parse(fs.readFileSync(file, 'utf8'));
json.expo.plugins.push('./plugins/withSceneLifecycle', './plugins/withPodDeploymentTarget');
fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
JS
  (cd "$APP" && CI=1 npx expo prebuild --no-install) >>"$LOG" 2>&1
}

"make_$KIND" || {
  tail -30 "$LOG"
  echo "NOT RUN consumer-app $KIND: the app could not be made (see $LOG)" >&2
  exit 2
}
echo "$STAMP" >"$APP/.rncv-tarball"
echo "made $APP"

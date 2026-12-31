// The one place that touches the native TurboModule. Everything else in the
// library reaches it through this file: `HttpProxy` and `BridgeServer` (the
// JavaScript proxy), `rustCore.ts` (the Rust core) and `session.ts`. It is not
// exported from the package root; apps use `CacheManager`, the provider and
// the hooks. `scripts/lint/native-seam.mjs` fails the lint when a file outside
// `src/Libs/` imports it.
import { NativeModules, Platform } from 'react-native';
// Contract source of truth for the native seam (result-bearing start):
// shapeup/fix-core-caching-bugs/spec/contracts/native-start.contract.md
import type { Spec as HttpServerSpec } from '../NativeCacheVideoHttpProxy';

const linkingError = () =>
  `The package 'react-native-cache-video' doesn't seem to be linked. Make sure: \n\n` +
  Platform.select({ ios: "- You have run 'pod install'\n", default: '' }) +
  '- You rebuilt the app after installing the package\n' +
  '- You are not using Expo Go\n';

let found: HttpServerSpec | undefined;

// Looked up at the first call, never at import: importing the package touches
// nothing native and succeeds in an app that does not hold the module.
function nativeModule(): HttpServerSpec {
  if (!found) {
    // @ts-expect-error
    const isTurboModuleEnabled = global.__turboModuleProxy != null;
    found = isTurboModuleEnabled
      ? require('../NativeCacheVideoHttpProxy').default
      : NativeModules.CacheVideoHttpProxy;
    if (!found) {
      throw new Error(linkingError());
    }
  }
  return found;
}

export const CacheVideoHttpProxy = new Proxy({} as HttpServerSpec, {
  get(_target, name) {
    const module = nativeModule();
    const member = module[name as keyof HttpServerSpec] as unknown;
    return typeof member === 'function' ? member.bind(module) : member;
  },
});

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

const LINKING_ERROR =
  `The package 'react-native-cache-video' doesn't seem to be linked. Make sure: \n\n` +
  Platform.select({ ios: "- You have run 'pod install'\n", default: '' }) +
  '- You rebuilt the app after installing the package\n' +
  '- You are not using Expo Go\n';

// @ts-expect-error
const isTurboModuleEnabled = global.__turboModuleProxy != null;

const CacheVideoHttpProxyModule = isTurboModuleEnabled
  ? require('../NativeCacheVideoHttpProxy').default
  : NativeModules.CacheVideoHttpProxy;

export const CacheVideoHttpProxy: HttpServerSpec = CacheVideoHttpProxyModule
  ? CacheVideoHttpProxyModule
  : new Proxy(
      {},
      {
        get() {
          throw new Error(LINKING_ERROR);
        },
      }
    );

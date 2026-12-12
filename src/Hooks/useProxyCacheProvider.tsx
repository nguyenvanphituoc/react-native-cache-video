import React, { createContext, useEffect, useState } from 'react';

import { CacheManager } from '../ProxyCacheManager';
import { useIsForeground } from './useIsForeground';
import type { MemoryCachePolicyInterface } from '../types/type';
import { portGenerate } from '../Utils/util';
import { isMemoryCachePolicyInterface } from '../user-defined-guard';

//
/**
 * from reactjs.org/docs/context.html#reactcreatecontext: "
 *  The defaultValue argument is only used when a component does not have a matching Provider above it in the tree.
 *  This can be helpful for testing components in isolation without wrapping them.
 *  Note: passing undefined as a Provider value does not cause consuming components to use defaultValue.
 *  "
 */
// N8 provider-missing marker (issue #8, round-ledger D5 — non-breaking): the
// default context still carries a REAL CacheManager so consumers that rely on
// it keep working, but the marker lets reverseProxyURL name PROVIDER_MISSING
// instead of a generic warning when no <CacheManagerProvider> is mounted.
const defaultContextCacheManager = new CacheManager(
  'react-native-cache-video',
  __DEV__
);
defaultContextCacheManager.isDefaultContext = true;

export const CacheManagerContext = createContext<{
  cacheManager: CacheManager;
}>({
  cacheManager: defaultContextCacheManager,
});
CacheManagerContext.displayName = Symbol('CacheManagerContext').toString();

export const CacheManagerProvider = ({
  cachePolicy,
  devMode = true,
  rustPlayback = false,
  children,
}: {
  cachePolicy?: MemoryCachePolicyInterface;
  devMode?: boolean;
  /** HLS is downloaded, saved and served by the Rust core, unless the app
   * has a `urlKeyExtractor`. Its downloads use their own client: no app
   * interceptors, system proxy, certificate pinning or cookies. */
  rustPlayback?: boolean;
  children: any;
}) => {
  // Built once, on the first render only (a lazy useState initializer).
  // `useRef(new CacheManager(...))` constructed a manager on EVERY render
  // (React discards all but the first), and each throwaway manager's
  // BridgeServer constructor stopped the live native server in devMode
  // (IOC-03, IOC-08).
  const [cacheManager] = useState(
    () => new CacheManager('react-native-cache-video', devMode)
  );
  //
  const isForeground = useIsForeground();

  useEffect(() => {
    const server = cacheManager;
    // check with user define type guard to avoid undefined
    // apply cache policy that implement MemoryCachePolicyInterface

    if (isMemoryCachePolicyInterface(cachePolicy)) {
      // Known before the policy is: with the Rust core's index to own the
      // folder at the start, no JavaScript registry is built (nor loaded).
      server.rustPlayback = rustPlayback;
      server.enableMemoryCache(cachePolicy);
    }

    return () => {
      server.disableMemoryCache();
    };
  }, [cacheManager, cachePolicy, rustPlayback]);

  useEffect(() => {
    const server = cacheManager;
    if (isForeground) {
      const port = portGenerate();
      server.rustPlayback = rustPlayback;
      // Result-aware start: terminal failure is already observable via
      // serverState ('failed') + the ServerStartFailed notification, so the
      // rejection is intentionally not re-thrown into the effect.
      // RNCV_HLS_CACHING_RESTART is emitted by the CacheManager itself when
      // (and only when) the native start CONFIRMS the bind — with the ACTUAL
      // bound port, never a timer-guessed one (UC-ObserveReadiness INV-03).
      server.enableBridgeServer(port).catch(() => {});
    } else if (!isForeground) {
      // named stop cause → reverseProxyURL warns APP_BACKGROUNDED, not the
      // generic not-started reason (UC-ResolvePlaybackUrl step 3, issue #8)
      server.disableBridgeServer('backgrounded');
    }

    return () => {
      server.disableBridgeServer();
    };
  }, [cacheManager, isForeground, rustPlayback]);

  return (
    <CacheManagerContext.Provider
      value={{
        cacheManager,
      }}
    >
      {children}
    </CacheManagerContext.Provider>
  );
};

export function useProxyCacheManager() {
  const shared = React.useContext(CacheManagerContext);

  return shared;
}

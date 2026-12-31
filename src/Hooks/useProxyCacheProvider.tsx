import React, { createContext, useEffect, useState } from 'react';

import { CacheManager, indexPlanOf } from '../ProxyCacheManager';
import { coreError } from '../Libs/rustCore';
import { useIsForeground } from './useIsForeground';
import type { CoreConfig, MemoryCachePolicyInterface } from '../types/type';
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

// What a provider with no `config` and no `rustPlayback` runs with: the core is
// the default engine (REQ-16). One object, so the effects below do not rerun.
const DEFAULT_CONFIG: CoreConfig = {};

type PolicyConfig = { config: CoreConfig; refusal?: Error };

// With the core as engine and no `config`, the three built-in policies stand for
// the core's limits (REQ-16.7, 16.8); any other policy class is refused (16.9).
function configOfPolicy(policy: MemoryCachePolicyInterface): PolicyConfig {
  const plan = indexPlanOf(policy);
  if (plan === undefined) {
    return {
      config: {},
      refusal: coreError(
        'OPTION_REMOVED',
        'cachePolicy: a custom policy class was removed: the Rust core cannot run it. Use a built-in policy, `config.cache.maxVideos` / `maxBytes` and `chooseVictims`: see docs/migration-rust-core.md, or set config.legacyJsProxy: true (deprecated).',
        { field: 'cachePolicy', migration: 'docs/migration-rust-core.md' }
      ),
    };
  }
  if (plan.policy === 1) {
    return { config: { cache: { maxVideos: plan.capacity } } };
  }
  if (plan.policy === 2) {
    return { config: { cache: { maxBytes: plan.capacity } } };
  }
  console.log(
    'react-native-cache-video: FreePolicy is no limit: the cache is not bounded. Use LFUPolicy, LFUSizePolicy or config.cache to bound it.'
  );
  return { config: {} };
}

type Handlers = {
  chooseVictims?: NonNullable<CoreConfig['cache']>['chooseVictims'];
  onAccessBatch?: NonNullable<CoreConfig['cache']>['onAccessBatch'];
  onLog?: NonNullable<CoreConfig['logging']>['onLog'];
};

const handlersOf = (config: CoreConfig): Handlers => ({
  chooseVictims: config.cache?.chooseVictims,
  onAccessBatch: config.cache?.onAccessBatch,
  onLog: config.logging?.onLog,
});

// A config written inline is a new object at every render. What the core needs
// to hear again is only its data, so the data is compared by value and a change
// of a function alone is not one: the functions the core was given call the
// latest ones through `latest`. Returns `undefined` when the config cannot be
// compared (the legacy engine, a removed option, a value JSON cannot hold), and
// then the object itself is used, as before.
function signatureOf(config: CoreConfig): string | undefined {
  if (
    config.legacyJsProxy ||
    'delegate' in config ||
    'urlKeyExtractor' in config ||
    'onAccess' in config ||
    'onEvict' in config
  ) {
    return undefined;
  }
  try {
    return JSON.stringify(config, (_key, value) =>
      typeof value === 'function' ? '[function]' : value
    );
  } catch (_error) {
    return undefined;
  }
}

function withStableHandlers(
  config: CoreConfig,
  latest: { current: Handlers }
): CoreConfig {
  const stable: CoreConfig = { ...config };
  if (config.cache) {
    stable.cache = { ...config.cache };
    if (config.cache.chooseVictims) {
      stable.cache.chooseVictims = (candidates, request) =>
        latest.current.chooseVictims!(candidates, request);
    }
    if (config.cache.onAccessBatch) {
      stable.cache.onAccessBatch = (batch) =>
        latest.current.onAccessBatch?.(batch);
    }
  }
  if (config.logging?.onLog) {
    stable.logging = {
      ...config.logging,
      onLog: (event) => latest.current.onLog?.(event),
    };
  }
  return stable;
}

// Told why a config was refused: the app's handler, or a warning when it gave
// none, so a refusal is never silent.
function reportRefusal(
  error: Error & { code?: string },
  handler?: (error: Error & { code: string; field?: string }) => void
) {
  if (handler) {
    handler(error as Error & { code: string; field?: string });
    return;
  }
  console.warn(
    `react-native-cache-video: the configuration was refused (${
      error.code ?? 'error'
    }): ${
      error.message
    } Nothing is cached until it is fixed; pass onConfigError to handle this.`
  );
}

export const CacheManagerProvider = ({
  cachePolicy,
  devMode = true,
  rustPlayback,
  config: givenConfig,
  onConfigError,
  children,
}: {
  cachePolicy?: MemoryCachePolicyInterface;
  devMode?: boolean;
  /** HLS is downloaded, saved and served by the Rust core, unless the app
   * has a `urlKeyExtractor`. Its downloads use their own client: no app
   * interceptors, system proxy, certificate pinning or cookies. Ignored when
   * `config` is given. */
  rustPlayback?: boolean;
  /** The one configuration object. With it the Rust core is the engine
   * (`legacyJsProxy: true` keeps the deprecated JavaScript proxy), and
   * `cachePolicy` and `rustPlayback` do not apply to the core. A refused
   * `config` starts nothing: no server, and no fallback to the JavaScript
   * proxy. */
  config?: CoreConfig;
  /** Told why `config` was refused: `CONFIG_INVALID`, `OPTION_REMOVED`,
   * `CORE_MISSING`, `CORE_INIT_FAILED`, `ENGINE_CONFLICT`. */
  onConfigError?: (error: Error & { code: string; field?: string }) => void;
  children: any;
}) => {
  // No `config` and no `rustPlayback`: the core is the default engine.
  // A `cachePolicy` given with them is read once per policy object.
  const [derived] = useState(() => ({
    policy: undefined as unknown,
    value: undefined as PolicyConfig | undefined,
  }));
  let config = givenConfig;
  let refusal: Error | undefined;
  if (givenConfig === undefined && rustPlayback === undefined) {
    if (isMemoryCachePolicyInterface(cachePolicy)) {
      if (derived.policy !== cachePolicy || !derived.value) {
        derived.policy = cachePolicy;
        derived.value = configOfPolicy(cachePolicy);
      }
      config = derived.value.config;
      refusal = derived.value.refusal;
    } else {
      config = DEFAULT_CONFIG;
    }
  }
  // The same data gives the same object, whatever the identity of the config
  // the parent wrote (see `signatureOf`).
  // Mutable holders in state: the provider's tests give it two hooks only.
  const [latestHandlers] = useState<{ current: Handlers }>(() => ({
    current: {},
  }));
  const [stableConfig] = useState<{
    current?: { signature: string; config: CoreConfig };
  }>(() => ({}));
  if (config !== undefined && !refusal) {
    latestHandlers.current = handlersOf(config);
    const signature = signatureOf(config);
    if (signature !== undefined) {
      if (stableConfig.current?.signature !== signature) {
        stableConfig.current = {
          signature,
          config: withStableHandlers(config, latestHandlers),
        };
      }
      config = stableConfig.current.config;
    }
  }
  // Built once, on the first render only (a lazy useState initializer).
  // `useRef(new CacheManager(...))` constructed a manager on EVERY render
  // (React discards all but the first), and each throwaway manager's
  // BridgeServer constructor stopped the live native server in devMode
  // (IOC-03, IOC-08).
  const [cacheManager] = useState(
    () => new CacheManager('react-native-cache-video', devMode)
  );
  // Said while rendering: a child's effect runs before the ones below, and its
  // calls must already be the core's.
  cacheManager.coreExpected =
    config !== undefined && !(config as CoreConfig | null)?.legacyJsProxy;
  // The result of the last `configure`: the server starts after it, and only
  // when it passed. A mutable holder in state: no hook beyond the two in use.
  const [configured] = useState(() => ({
    done: undefined as Promise<boolean> | undefined,
  }));
  //
  const isForeground = useIsForeground();
  // What the effects below depend on of `config`: given or not, and the flag.
  const hasConfig = config !== undefined;
  const legacyFlag = config?.legacyJsProxy;

  useEffect(() => {
    if (config === undefined) {
      return;
    }
    if (refusal) {
      // refused: nothing starts, and no fallback to the JavaScript proxy
      configured.done = Promise.resolve(false);
      reportRefusal(refusal, onConfigError);
      return;
    }
    configured.done = cacheManager.configure(config).then(
      () => true,
      (error) => {
        reportRefusal(error, onConfigError);
        return false;
      }
    );
    // The handler is read when the configuration changes, not before.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheManager, config, configured, refusal]);

  useEffect(() => {
    const server = cacheManager;
    // check with user define type guard to avoid undefined
    // apply cache policy that implement MemoryCachePolicyInterface

    if (
      isMemoryCachePolicyInterface(cachePolicy) &&
      (config === undefined || config.legacyJsProxy === true)
    ) {
      // Known before the policy is: with the Rust core's index to own the
      // folder at the start, no JavaScript registry is built (nor loaded).
      if (config === undefined) {
        server.rustPlayback = rustPlayback === true;
      }
      server.enableMemoryCache(cachePolicy);
    }

    return () => {
      server.disableMemoryCache();
    };
    // `config` matters here only as: given or not, and the legacy flag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheManager, cachePolicy, rustPlayback, hasConfig, legacyFlag]);

  // The core is told when the app goes to the background and when it returns.
  useEffect(() => {
    cacheManager.reportAppState(isForeground ? 'active' : 'background');
  }, [cacheManager, isForeground]);

  useEffect(() => {
    const server = cacheManager;
    let cancelled = false;
    if (isForeground) {
      const port = portGenerate();
      // Result-aware start: terminal failure is already observable via
      // serverState ('failed') + the ServerStartFailed notification, so the
      // rejection is intentionally not re-thrown into the effect.
      // RNCV_HLS_CACHING_RESTART is emitted by the CacheManager itself when
      // (and only when) the native start CONFIRMS the bind — with the ACTUAL
      // bound port, never a timer-guessed one (UC-ObserveReadiness INV-03).
      if (config === undefined) {
        server.rustPlayback = rustPlayback === true;
        server.enableBridgeServer(port).catch(() => {});
      } else {
        (configured.done ?? Promise.resolve(false)).then((passed) => {
          if (passed && !cancelled) {
            server.enableBridgeServer(port).catch(() => {});
          }
        });
      }
    } else if (!isForeground) {
      // named stop cause → reverseProxyURL warns APP_BACKGROUNDED, not the
      // generic not-started reason (UC-ResolvePlaybackUrl step 3, issue #8)
      server.disableBridgeServer('backgrounded');
    }

    return () => {
      cancelled = true;
      server.disableBridgeServer();
    };
    // `config` only decides whether to wait for it: a new object is applied by
    // the effect above and does not restart the server.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheManager, isForeground, rustPlayback, hasConfig]);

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

import * as React from 'react';
import { createContext, useEffect, useState } from 'react';

import { CacheManager } from '../ProxyCacheManager';
import { warnProviderMissing } from '../CacheManagerParts/playbackUrl';
import { isPlainObject, removedOption } from '../Libs/rustCore';
import { useIsForeground } from './useIsForeground';
import type { CoreConfig } from '../types/type';
import { portGenerate } from '../Utils/util';

//
/**
 * from reactjs.org/docs/context.html#reactcreatecontext: "
 *  The defaultValue argument is only used when a component does not have a matching Provider above it in the tree.
 *  This can be helpful for testing components in isolation without wrapping them.
 *  Note: passing undefined as a Provider value does not cause consuming components to use defaultValue.
 *  "
 */
// The manager a caller with no <CacheManagerProvider> above it reaches. It is
// marked, so that it plays the origin, and removal, pre-cache and prefetch do
// nothing; the first such call of any kind warns PROVIDER_MISSING.
class UnprovidedCacheManager extends CacheManager {
  constructor() {
    super();
    // no provider starts it: nothing waits for its server
    this._state.released = true;
  }

  override async clearCache() {
    warnProviderMissing(this._state);
  }

  override async removeCachedVideo() {
    warnProviderMissing(this._state);
  }

  override async preCacheFor(url: string) {
    warnProviderMissing(this._state);
    return url;
  }

  override async preCacheForList() {
    warnProviderMissing(this._state);
  }

  override setActiveWindow() {
    warnProviderMissing(this._state);
    return undefined;
  }
}

// Built at its first use: importing the package builds no manager.
let unprovided: CacheManager | undefined;

export const CacheManagerContext = createContext<{
  cacheManager: CacheManager;
}>({
  get cacheManager() {
    if (!unprovided) {
      unprovided = new UnprovidedCacheManager();
      unprovided.isDefaultContext = true;
    }
    return unprovided;
  },
});
CacheManagerContext.displayName = Symbol('CacheManagerContext').toString();

// What a provider with no `config` runs with. One object, so the effects below
// do not rerun.
const DEFAULT_CONFIG: CoreConfig = {};

// Properties the provider had: one with any value but `undefined` is refused.
const REMOVED_PROPS = ['cachePolicy', 'rustPlayback', 'devMode'];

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
// latest ones through `latest`. A refused config is compared the same way, so
// it is reported once. Returns `undefined` when the value cannot be compared (a
// value JSON cannot hold), and then the object itself is used.
function signatureOf(config: unknown): string | undefined {
  try {
    return JSON.stringify(config, (_key, value) =>
      typeof value === 'function' ? '[function]' : value
    );
  } catch (_error) {
    return undefined;
  }
}

// Only what is an object is copied: a copy of anything else would look like one
// and pass the check it has to fail.
function withStableHandlers(
  config: CoreConfig,
  latest: { current: Handlers }
): CoreConfig {
  // as unknown: the check must not narrow the config's own type
  if (!isPlainObject(config as unknown)) {
    return config;
  }
  const stable: CoreConfig = { ...config };
  if (isPlainObject(config.cache)) {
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

export const CacheManagerProvider = (props: {
  /** The one configuration object; the Rust core is the engine. A refused
   * `config` starts nothing. */
  config?: CoreConfig;
  /** Told why `config`, or a removed property, was refused: `CONFIG_INVALID`,
   * `OPTION_REMOVED`, `CORE_MISSING`, `CORE_INIT_FAILED`. */
  onConfigError?: (error: Error & { code: string; field?: string }) => void;
  children: any;
}) => {
  const { config: givenConfig, onConfigError, children } = props;
  const removed = REMOVED_PROPS.find(
    (name) => (props as Record<string, unknown>)[name] !== undefined
  );
  let config = givenConfig === undefined ? DEFAULT_CONFIG : givenConfig;
  // The same data gives the same object, whatever the identity of the config
  // the parent wrote (see `signatureOf`).
  // Mutable holders in state: the provider's tests give it two hooks only.
  const [latestHandlers] = useState<{ current: Handlers }>(() => ({
    current: {},
  }));
  const [stableConfig] = useState<{
    current?: { signature: string; config: CoreConfig };
  }>(() => ({}));
  if (isPlainObject(config)) {
    latestHandlers.current = handlersOf(config);
  }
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
  // Built once, on the first render only (a lazy useState initializer).
  // `useRef(new CacheManager(...))` constructed a manager on EVERY render
  // (React discards all but the first), and one manager owns the native server
  // (IOC-03, IOC-08).
  const [cacheManager] = useState(() => new CacheManager());
  // `done`: the result of the last `configure`; the server starts when it
  // passed. `start`: set while the app is in the foreground, so that a config
  // accepted after a refused one still starts the server.
  const [configured] = useState(() => ({
    done: undefined as Promise<boolean> | undefined,
    start: undefined as (() => void) | undefined,
    // a `config` was given: one taken away is the defaults again
    given: false,
  }));
  //
  const isForeground = useIsForeground();

  useEffect(() => {
    // A refused update leaves the configuration in force, and its server.
    const inForce = configured.done ?? Promise.resolve(false);
    if (removed) {
      // refused: nothing starts
      configured.done = inForce;
      reportRefusal(
        removedOption(
          removed,
          `the ${removed} property of <CacheManagerProvider>`
        ),
        onConfigError
      );
      return;
    }
    configured.given ||= givenConfig !== undefined;
    configured.done = cacheManager.configure(config, configured.given).then(
      () => {
        configured.start?.();
        return true;
      },
      (error) => {
        reportRefusal(error, onConfigError);
        return inForce;
      }
    );
    // The handler is read when the configuration changes, not before.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheManager, config, configured, removed]);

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
      const start = () => {
        if (!cancelled && server.serverState.status === 'idle') {
          server.enableBridgeServer(port).catch(() => {});
        }
      };
      configured.start = start;
      configured.done?.then((passed) => {
        if (passed) {
          start();
        }
      });
    } else {
      // named stop cause → reverseProxyURL warns APP_BACKGROUNDED, not the
      // generic not-started reason (UC-ResolvePlaybackUrl step 3, issue #8)
      server.disableBridgeServer('backgrounded');
    }

    return () => {
      cancelled = true;
      configured.start = undefined;
      server.disableBridgeServer();
    };
  }, [cacheManager, configured, isForeground]);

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

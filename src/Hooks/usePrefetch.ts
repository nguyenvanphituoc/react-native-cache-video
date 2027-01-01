import { useCallback, useMemo, useState } from 'react';
import type { ViewabilityConfig, ViewToken } from 'react-native';

import { useProxyCacheManager } from './useProxyCacheProvider';
import type {
  PrefetchWindowChangedPayload,
  SetActiveWindowOpts,
} from '../types/type';

// usePrefetch() wires a list's viewability signal into setActiveWindow,
// matching the established hook/context-consumption shape (useAsyncCache,
// useProxyCacheManager). This hook does NOT render anything and does NOT wire
// the FlatList itself — it returns the props for a consumer to attach.

export interface UsePrefetchOpts extends SetActiveWindowOpts {}

export interface UsePrefetchOutput {
  currentIndex: number;
  onViewableItemsChanged: (info: {
    viewableItems: Array<Pick<ViewToken<unknown>, 'index'>>;
  }) => void;
  viewabilityConfig: ViewabilityConfig;
}

// `setActiveWindow` is called through a structurally-typed, feature-detected
// surface: a manager without it makes the hook a safe no-op.
interface PrefetchCapableCacheManager {
  setActiveWindow: (
    urls: string[],
    currentIndex: number,
    opts?: SetActiveWindowOpts
  ) => PrefetchWindowChangedPayload | void;
}

const DEFAULT_VIEWABILITY_CONFIG: ViewabilityConfig = {
  itemVisiblePercentThreshold: 50,
};

// Pure, React-free core of the hook: derives the current index from a
// viewability event and (when the cache manager supports it) calls
// `setActiveWindow`. Kept standalone — not inlined in the hook body — so it
// is directly unit-testable without a React renderer (this repo's existing
// test suite is class/module-level only; no react-test-renderer or
// @testing-library/react-hooks is installed).
export function deriveIndexAndActivateWindow(
  info: { viewableItems: Array<Pick<ViewToken<unknown>, 'index'>> } | undefined,
  urls: string[] | undefined,
  opts: UsePrefetchOpts | undefined,
  cacheManager: unknown,
  onIndex: (index: number) => void
): void {
  if (!Array.isArray(urls) || urls.length === 0) {
    // TS-REQ-urls-missing / RULE: onViewableItemsChanged is a safe no-op
    // when there is nothing to prefetch.
    return;
  }

  const index = info?.viewableItems?.[0]?.index;
  if (index == null) {
    return;
  }

  onIndex(index);

  // INV-01: setActiveWindow is called ONLY from here, and only when the
  // concrete cache manager actually implements it.
  const capable = cacheManager as Partial<PrefetchCapableCacheManager>;
  if (typeof capable?.setActiveWindow === 'function') {
    capable.setActiveWindow(urls, index, opts);
  }
}

export function usePrefetch(
  urls?: string[],
  opts?: UsePrefetchOpts
): UsePrefetchOutput {
  // useProxyCacheManager (`useProxyCacheProvider.tsx:96`) always returns a
  // real CacheManager — even with no <CacheManagerProvider> mounted, the
  // module default context carries one (N8 provider-missing guard
  // convention) — so this hook never sees `undefined` and never needs to
  // guard the read itself.
  const { cacheManager } = useProxyCacheManager();
  const [currentIndex, setCurrentIndex] = useState(0);

  const onViewableItemsChanged = useCallback(
    (info: { viewableItems: Array<Pick<ViewToken<unknown>, 'index'>> }) => {
      deriveIndexAndActivateWindow(
        info,
        urls,
        opts,
        cacheManager,
        setCurrentIndex
      );
    },
    [cacheManager, urls, opts]
  );

  const viewabilityConfig = useMemo(() => DEFAULT_VIEWABILITY_CONFIG, []);

  return { currentIndex, onViewableItemsChanged, viewabilityConfig };
}

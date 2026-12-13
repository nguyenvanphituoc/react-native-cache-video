/** prefetch-window — BUG-3 playlist registration through the delegate seam. */
import {
  PrefetchWindow,
  type HlsRegistryAwareDelegate,
} from '../Provider/PrefetchWindow';
import { resetTestHarness } from '../__mock__/harness';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import {
  b64,
  buildPlaylist,
  createFakeSession,
  createFakeRepo,
} from '../__mock__/prefetch-window-helpers';

beforeEach(() => {
  resetTestHarness();
});

// ---------------------------------------------------------------------------
// BUG-3 fix (r2-a1, round-ledger D6): a prefetch-only (never-played) HLS
// asset used to be invisible to CacheManager's registry — no owner entry
// existed for R2/R3 byte-accounting or the R9 offline-playlist-fallback
// path to see (see the EVAL report's BUG-3 / the now-superseded assertions
// in full-lifecycle.test.ts's "Stage 7" describe block, whose own registry-
// absence checks are the OLD, now-incorrect expectation this fix flips).
// ---------------------------------------------------------------------------
describe('BUG-3 fix: prefetchHlsAsset registers its playlist via the PreCacheDelegate seam (round-ledger D6)', () => {
  const PLAYLIST_URL = 'https://cdn.example.com/stream/index.m3u8';

  function createFakeHlsDelegate() {
    const store = new Map<string, any>();
    const onCachingPlaylistSource = jest.fn();
    return {
      onCachingPlaylistSource,
      memoryCache: {
        get: jest.fn((key: string) => store.get(key)),
        put: jest.fn((key: string, value: any) => store.set(key, value)),
      },
      __store: store,
    } satisfies HlsRegistryAwareDelegate & { __store: Map<string, any> };
  }

  it('unit: registers a kind:"hls" CacheEntry (playlistPath set, segment ingested and registered under it) via the delegate\'s memoryCache seam', async () => {
    const session = createFakeSession();
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(1)),
    }));
    const repo = createFakeRepo();
    const delegate = createFakeHlsDelegate();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 1,
      getDelegate: () => delegate,
    });

    const result = await window.prefetchHlsAsset(PLAYLIST_URL, 1);
    expect(result.status).toBe('settled');

    const key = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    expect(delegate.memoryCache.put).toHaveBeenCalled();
    const owner = delegate.__store.get(key);
    expect(owner).toMatchObject({
      kind: 'hls',
      // TASK-006 (BUG-10 fix): the one segment ingested above is now
      // registered under the owner immediately after ingest, before the
      // player ever requests it through the proxy.
      segmentPaths: [
        '/mock/tmp/' +
          CacheKeyPolicy.keyFor('https://cdn.example.com/stream/seg0.ts'),
      ],
    });
    expect(typeof owner.playlistPath).toBe('string');
    expect(owner.playlistPath.length).toBeGreaterThan(0);
    // the generic PreCacheDelegate seam is also invoked (fix_hint: "the
    // existing PreCacheDelegate.onCachingPlaylistSource seam")
    expect(delegate.onCachingPlaylistSource).toHaveBeenCalledWith(
      PLAYLIST_URL,
      null,
      expect.any(String)
    );
  });

  it('unit: a delegate exposing only the narrower PreCacheDelegate contract (no memoryCache) degrades gracefully — no throw, generic registration still attempted', async () => {
    const session = createFakeSession();
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(1)),
    }));
    const repo = createFakeRepo();
    const onCachingPlaylistSource = jest.fn();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 1,
      getDelegate: () => ({ onCachingPlaylistSource }),
    });

    const result = await window.prefetchHlsAsset(PLAYLIST_URL, 1);
    expect(result.status).toBe('settled');
    expect(onCachingPlaylistSource).toHaveBeenCalledWith(
      PLAYLIST_URL,
      null,
      expect.any(String)
    );
  });

  it('unit: no getDelegate configured (default) — registration is a complete no-op, existing callers are unaffected', async () => {
    const session = createFakeSession();
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(1)),
    }));
    const repo = createFakeRepo();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 1,
    });

    const result = await window.prefetchHlsAsset(PLAYLIST_URL, 1);
    expect(result.status).toBe('settled');
    // exactly 1 verifyAndPromote call (the segment) — no extra playlist
    // write was attempted without a delegate.
    expect(repo.verifyAndPromote).toHaveBeenCalledTimes(1);
  });
});

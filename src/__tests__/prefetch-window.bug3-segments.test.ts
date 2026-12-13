/** prefetch-window — BUG-3 TASK-006 segment registration. */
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
  type FakeRepo,
} from '../__mock__/prefetch-window-helpers';

beforeEach(() => {
  resetTestHarness();
});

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

  // -------------------------------------------------------------------------
  // TASK-006 (BUG-10 fix, UC-PrefetchSegmentRegistration): ingestSegment
  // registers under the owner via the SAME delegate.memoryCache seam
  // registerPrefetchedPlaylist above already uses.
  // -------------------------------------------------------------------------
  describe('TASK-006: ingestSegment registers under its owner (UC-PrefetchSegmentRegistration)', () => {
    it('an ownerKey with no prior registration (playlist registration itself discarded) → segment write does not crash and is not silently corrupted, just not registered', async () => {
      const session = createFakeSession();
      session.dataTask.mockImplementation(async () => ({
        data: b64(buildPlaylist(1)),
      }));
      const delegate = createFakeHlsDelegate();
      let verifyAndPromoteCalls = 0;
      const repo: FakeRepo = {
        writeTemp: jest.fn(async (_url: string, key: string) => ({
          tempPath: `/mock/tmp/${key}.part`,
          contentLength: 10,
        })),
        // 1st call is the playlist's own verifyAndPromote — force a discard
        // (AssetDiscarded) so NO owner entry is ever created; every
        // subsequent call (segments) promotes normally.
        verifyAndPromote: jest.fn(async (tempPath: string) => {
          verifyAndPromoteCalls++;
          return verifyAndPromoteCalls === 1
            ? { promoted: false, finalPath: null }
            : { promoted: true, finalPath: tempPath.replace(/\.part$/, '') };
        }),
      };
      const window = new PrefetchWindow(session, {
        cacheFileRepo: repo,
        segmentCount: 1,
        getDelegate: () => delegate,
      });

      const result = await expect(
        window.prefetchHlsAsset(PLAYLIST_URL, 1)
      ).resolves.toMatchObject({ status: 'settled', segmentsIngested: 1 });

      const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
      // the segment WAS written/promoted (repo.verifyAndPromote called for
      // it), but never registered — no owner entry exists to register under.
      expect(delegate.__store.get(ownerKey)).toBeUndefined();
      void result;
    });

    it('bytes = 0 → registers without error, segmentPaths gains the path', async () => {
      const session = createFakeSession();
      session.dataTask.mockImplementation(async () => ({
        data: b64(buildPlaylist(1)),
      }));
      const delegate = createFakeHlsDelegate();
      const repo: FakeRepo = {
        writeTemp: jest.fn(async (_url: string, key: string) => ({
          tempPath: `/mock/tmp/${key}.part`,
          contentLength: 0,
        })),
        verifyAndPromote: jest.fn(async (tempPath: string) => ({
          promoted: true,
          finalPath: tempPath.replace(/\.part$/, ''),
        })),
      };
      const window = new PrefetchWindow(session, {
        cacheFileRepo: repo,
        segmentCount: 1,
        getDelegate: () => delegate,
      });

      await expect(
        window.prefetchHlsAsset(PLAYLIST_URL, 1)
      ).resolves.toMatchObject({ status: 'settled' });

      const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
      const owner = delegate.__store.get(ownerKey);
      const playlistBytes = Buffer.byteLength(buildPlaylist(1), 'utf8');
      expect(owner.segmentPaths).toHaveLength(1);
      // bytes = 0 segment contributes nothing on top of the playlist bytes.
      expect(owner.bytes).toBe(playlistBytes);
    });

    it('bytes = 1 → registers correctly', async () => {
      const session = createFakeSession();
      session.dataTask.mockImplementation(async () => ({
        data: b64(buildPlaylist(1)),
      }));
      const delegate = createFakeHlsDelegate();
      const repo: FakeRepo = {
        writeTemp: jest.fn(async (_url: string, key: string) => ({
          tempPath: `/mock/tmp/${key}.part`,
          contentLength: 1,
        })),
        verifyAndPromote: jest.fn(async (tempPath: string) => ({
          promoted: true,
          finalPath: tempPath.replace(/\.part$/, ''),
        })),
      };
      const window = new PrefetchWindow(session, {
        cacheFileRepo: repo,
        segmentCount: 1,
        getDelegate: () => delegate,
      });

      await window.prefetchHlsAsset(PLAYLIST_URL, 1);

      const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
      const owner = delegate.__store.get(ownerKey);
      const playlistBytes = Buffer.byteLength(buildPlaylist(1), 'utf8');
      expect(owner.segmentPaths).toHaveLength(1);
      expect(owner.bytes).toBe(playlistBytes + 1);
    });

    it('very large segment sizes → CacheEntry.bytes sums across segments without overflow/truncation', async () => {
      const session = createFakeSession();
      session.dataTask.mockImplementation(async () => ({
        data: b64(buildPlaylist(2)),
      }));
      const delegate = createFakeHlsDelegate();
      const LARGE = 4_000_000_000; // 4GB — exceeds Int32 range
      const repo: FakeRepo = {
        writeTemp: jest.fn(async (_url: string, key: string) => ({
          tempPath: `/mock/tmp/${key}.part`,
          contentLength: LARGE,
        })),
        verifyAndPromote: jest.fn(async (tempPath: string) => ({
          promoted: true,
          finalPath: tempPath.replace(/\.part$/, ''),
        })),
      };
      const window = new PrefetchWindow(session, {
        cacheFileRepo: repo,
        segmentCount: 2,
        getDelegate: () => delegate,
      });

      await window.prefetchHlsAsset(PLAYLIST_URL, 2);

      const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
      const owner = delegate.__store.get(ownerKey);
      const playlistBytes = Buffer.byteLength(buildPlaylist(2), 'utf8');
      expect(owner.segmentPaths).toHaveLength(2);
      expect(owner.bytes).toBe(playlistBytes + LARGE * 2);
    });
  });
});

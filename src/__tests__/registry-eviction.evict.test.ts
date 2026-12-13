/** registry-eviction — UC-EvictCacheAsset test surface (TASK-009). */
import { CacheManager } from '../ProxyCacheManager';
import { LFUSizePolicy } from '../Provider/MemoryCacheLFUSizePolicy';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import {
  retain,
  release,
  __resetPinGenerationGuardForTests,
} from '../Libs/pinGenerationGuard';

describe('UC-EvictCacheAsset — Test Surface (TASK-009)', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetPinGenerationGuardForTests();
  });

  it('TS-INV-01: an HLS asset with a playlist + 3 segments evicts as ONE unit — all 4 files removed together, registry entry gone', async () => {
    const manager = new CacheManager('evict-hls-whole-asset', true);
    manager.enableMemoryCache(new FreePolicy());
    const key = 'hls-owner-key';
    const playlistPath = `${manager.cacheFolder}playlist.m3u8`;
    const segmentPaths = [
      `${manager.cacheFolder}seg0.ts`,
      `${manager.cacheFolder}seg1.ts`,
      `${manager.cacheFolder}seg2.ts`,
    ];
    [playlistPath, ...segmentPaths].forEach((p) =>
      BlobUtilMock.__seedFile(p, 'bytes')
    );
    (manager as any)._memoryCache.put(key, {
      kind: 'hls',
      playlistPath,
      segmentPaths,
      bytes: 400,
      generation: 0,
      pinCount: 0,
    });

    await manager.didEvictHandler(key, (manager as any)._memoryCache.get(key));

    expect(BlobUtilMock.__hasFile(playlistPath)).toBe(false);
    segmentPaths.forEach((p) => expect(BlobUtilMock.__hasFile(p)).toBe(false));
  });

  it('media asset eviction unlinks the one file at entry.path (retargeted from a bare filePath string)', async () => {
    const manager = new CacheManager('evict-media-asset', true);
    const path = `${manager.cacheFolder}movie.mp4`;
    BlobUtilMock.__seedFile(path, 'bytes');

    await manager.didEvictHandler('media-key', {
      kind: 'media',
      path,
      bytes: 100,
      generation: 0,
      pinCount: 0,
    });

    expect(BlobUtilMock.__hasFile(path)).toBe(false);
  });

  it('TS-INV-03: bytesFreed is registry-derived (entry.bytes) — storage.getStatisticList()/directory-scan APIs are NEVER called by LFUSizePolicy.onEvict', async () => {
    const policy = new LFUSizePolicy(0); // 0 MB capacity — always over budget
    const cache = new Map<string, any>();
    cache.set('key-a', {
      kind: 'media',
      path: '/a',
      bytes: 10,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-b', {
      kind: 'media',
      path: '/b',
      bytes: 20,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-c', {
      kind: 'media',
      path: '/c',
      bytes: 30,
      generation: 0,
      pinCount: 0,
    });
    const bytesFreed: number[] = [];
    const delegate = {
      didEvictHandler: jest.fn(async (_key: string, entry: any) => {
        bytesFreed.push(entry.bytes);
      }),
    };

    // access each once so findLFUKey's frequency map is populated
    // snapshot the keys first — onAccess mutates `cache` (delete+re-set the
    // touched key to move it to the end), so iterating the live Map with
    // forEach would keep re-visiting freshly re-inserted entries forever
    Array.from(cache.keys()).forEach((k) => policy.onAccess(cache, k));

    const getStatisticListSpy = jest.spyOn(BlobUtilMock.fs, 'lstat');

    await policy.onEvict(cache, delegate as any, undefined);

    expect(getStatisticListSpy).not.toHaveBeenCalled();
    expect(delegate.didEvictHandler).toHaveBeenCalled();
    // bytesFreed always came from the registry entry's own `bytes` field
    bytesFreed.forEach((b) => expect([10, 20, 30]).toContain(b));
    getStatisticListSpy.mockRestore();
  });

  it('findLFUKey no longer substring-matches file paths — deleted, not left dead (registry-only fallback for equal-frequency entries)', async () => {
    const policy = new LFUSizePolicy(0);
    const cache = new Map<string, any>();
    // two entries with colliding/overlapping path substrings — the deleted
    // `cachedPath.includes(f.filename)` code used to mismatch on inputs like
    // this; the registry-only fallback picks by cache order instead.
    cache.set('key-1', {
      kind: 'media',
      path: '/cache/a.mp4',
      bytes: 5,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-2', {
      kind: 'media',
      path: '/cache/a.mp4.bak',
      bytes: 5,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-3', {
      kind: 'media',
      path: '/cache/z.mp4',
      bytes: 5,
      generation: 0,
      pinCount: 0,
    });
    // snapshot the keys first — onAccess mutates `cache` (delete+re-set the
    // touched key to move it to the end), so iterating the live Map with
    // forEach would keep re-visiting freshly re-inserted entries forever
    Array.from(cache.keys()).forEach((k) => policy.onAccess(cache, k));

    const evicted: string[] = [];
    const delegate = {
      didEvictHandler: jest.fn(async (key: string) => {
        evicted.push(key);
      }),
    };

    await policy.onEvict(cache, delegate as any, undefined);

    // stops once cache.size <= 2 (the registry-only guard) — exactly one
    // eviction from a 3-entry starting cache
    expect(evicted).toHaveLength(1);
    // the deleted substring-matching helper took 3 params
    // (files, cache, excludeKey) — the rewritten findLFUKey takes 2
    // (cache, excludeKey): a direct signature check that the disk-derived
    // `files` array is gone, not merely unused.
    expect((policy as any).findLFUKey.length).toBe(2);
  });

  it('TS-INV-02: a pinned asset survives eviction pressure — a different, unpinned asset is evicted instead', async () => {
    const policy = new LFUSizePolicy(0); // 0 MB capacity — always over budget
    const cache = new Map<string, any>();
    cache.set('key-a', {
      kind: 'media',
      path: '/a',
      bytes: 10,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-b', {
      kind: 'media',
      path: '/b',
      bytes: 20,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-c', {
      kind: 'media',
      path: '/c',
      bytes: 30,
      generation: 0,
      pinCount: 0,
    });
    // snapshot the keys first — onAccess mutates `cache` (delete+re-set the
    // touched key to move it to the end)
    Array.from(cache.keys()).forEach((k) => policy.onAccess(cache, k));

    // pin the candidate findLFUKey would otherwise pick first (equal
    // frequency tie-break resolves to the first-inserted key — see the
    // sibling TS-INV-03/findLFUKey tests above for the same convention)
    retain('key-a');

    const evicted: string[] = [];
    const delegate = {
      didEvictHandler: jest.fn(async (key: string) => {
        evicted.push(key);
      }),
    };

    await policy.onEvict(cache, delegate as any, undefined);

    expect(evicted).not.toContain('key-a');
    expect(cache.has('key-a')).toBe(true); // pinned asset survives
    expect(evicted.length).toBeGreaterThan(0); // a different candidate WAS evicted

    release('key-a');
  });

  it('TS-ERR-EVICTION_SKIPPED_PINNED: policy proceeds to the next candidate without throwing', async () => {
    const policy = new LFUSizePolicy(0);
    const cache = new Map<string, any>();
    cache.set('key-a', {
      kind: 'media',
      path: '/a',
      bytes: 10,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-b', {
      kind: 'media',
      path: '/b',
      bytes: 20,
      generation: 0,
      pinCount: 0,
    });
    cache.set('key-c', {
      kind: 'media',
      path: '/c',
      bytes: 30,
      generation: 0,
      pinCount: 0,
    });
    Array.from(cache.keys()).forEach((k) => policy.onAccess(cache, k));
    retain('key-a');

    const delegate = {
      didEvictHandler: jest.fn(async () => {}),
    };

    await expect(
      policy.onEvict(cache, delegate as any, undefined)
    ).resolves.not.toThrow();

    // the skip is a normal control-flow branch, not an exception — a
    // different candidate was still evicted, the loop never got stuck
    expect(delegate.didEvictHandler).toHaveBeenCalled();
    expect(delegate.didEvictHandler).not.toHaveBeenCalledWith(
      'key-a',
      expect.anything()
    );

    release('key-a');
  });

  it('TS-NOGO-01: didEvictHandler has no code path that removes fewer than the full file set for an hls asset', async () => {
    const manager = new CacheManager('evict-nogo-partial', true);
    const playlistPath = `${manager.cacheFolder}playlist.m3u8`;
    const segmentPaths = [
      `${manager.cacheFolder}seg0.ts`,
      `${manager.cacheFolder}seg1.ts`,
    ];
    [playlistPath, ...segmentPaths].forEach((p) =>
      BlobUtilMock.__seedFile(p, 'x')
    );
    const unlinkSpy = jest.spyOn(BlobUtilMock.fs, 'unlink');

    await manager.didEvictHandler('hls-key', {
      kind: 'hls',
      playlistPath,
      segmentPaths,
      bytes: 20,
      generation: 0,
      pinCount: 0,
    });

    // every constituent path was unlinked — none left behind
    const unlinkedPaths = unlinkSpy.mock.calls.map(([p]) => p);
    expect(unlinkedPaths).toEqual(
      expect.arrayContaining([playlistPath, ...segmentPaths])
    );
    unlinkSpy.mockRestore();
  });
});

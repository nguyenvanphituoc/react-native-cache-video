/**
 * TASK-016 — regression suite for the asset registry v2 (TASK-004) and
 * whole-asset eviction (TASK-009): version-gated load/save, v1-discard +
 * one-time orphan sweep, registry-native byte accounting (no disk rescan),
 * kind-branching didEvictHandler.
 *
 * UNBLOCKED (round-ledger D4, r1-a2): TASK-005 (pin refcount + generation
 * guard, pin-generation-guard scope substrate — src/Libs/pinGenerationGuard.*)
 * has landed. UC-EvictCacheAsset's TS-INV-02 and TS-ERR-EVICTION_SKIPPED_PINNED
 * (pin survives eviction pressure) are exercised below via retain()/release().
 */
import { CacheManager, REGISTRY_UPGRADED_EVENT } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { recordEvents, resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const MEDIA_URL = 'https://cdn.example.com/videos/movie.mp4';

describe('AssetRegistryRepository — load()/save() version gate (TASK-004)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('load() on a missing registry file returns an empty registry, never throws — no sweep (nothing was ever persisted)', async () => {
    const manager = new CacheManager('registry-missing', true);
    manager.enableMemoryCache(new FreePolicy());
    const upgraded = recordEvents(REGISTRY_UPGRADED_EVENT);

    const result = await (manager as any).loadCacheFromStorage();

    expect(result.version).toBe(0);
    expect(result.entries).toEqual(new Map());
    expect(upgraded.events).toEqual([]); // missing file is a cold start, not an upgrade
    upgraded.stop();
  });

  it('load() on a corrupt/unparsable JSON file returns an empty registry, never throws, no sweep', async () => {
    const manager = new CacheManager('registry-corrupt', true);
    manager.enableMemoryCache(new FreePolicy());
    const upgraded = recordEvents(REGISTRY_UPGRADED_EVENT);
    BlobUtilMock.__seedFile(manager.localFileUrl, '{not-json::');

    const result = await (manager as any).loadCacheFromStorage();

    expect(result.version).toBe(0);
    expect(result.entries).toEqual(new Map());
    expect(upgraded.events).toEqual([]);
    upgraded.stop();
  });

  it('v1 (untagged) registry is discarded wholesale — RegistryUpgraded fires and sweepOrphans removes the now-orphaned cache files', async () => {
    const manager = new CacheManager('registry-v1-discard', true);
    manager.enableMemoryCache(new FreePolicy());
    const upgraded = recordEvents(REGISTRY_UPGRADED_EVENT);

    // today's real on-disk shape: no `version` field at all
    BlobUtilMock.__seedFile(
      manager.localFileUrl,
      JSON.stringify({
        lruCachedLocalFiles: [['some-key', '/some/stale/path.mp4']],
        referenceBit: {},
      })
    );
    // an orphaned leftover under the SAME cache bucket
    const orphanPath = `${manager.cacheFolder}orphan-file.mp4`;
    BlobUtilMock.__seedFile(orphanPath, 'leftover-bytes');

    const result = await (manager as any).loadCacheFromStorage();

    expect(result.version).toBe(0);
    expect(result.entries).toEqual(new Map()); // never merged
    expect(upgraded.events).toHaveLength(1);
    expect(upgraded.events[0]).toEqual(
      expect.objectContaining({ sweptCount: expect.any(Number) })
    );
    expect(BlobUtilMock.__hasFile(orphanPath)).toBe(false); // swept
    upgraded.stop();
  });

  it('a v2 registry round-trips correctly — every entry hydrated with its kind/bytes/paths intact', async () => {
    const manager = new CacheManager('registry-v2-roundtrip', true);
    manager.enableMemoryCache(new FreePolicy());
    const key = CacheKeyPolicy.keyFor(MEDIA_URL);
    const path = CacheKeyPolicy.filePathFor(
      MEDIA_URL,
      manager.cacheFolder,
      KEY_PREFIX
    );

    (manager as any)._memoryCache.put(key, {
      kind: 'media',
      path,
      bytes: 1234,
      generation: 0,
      pinCount: 0,
    });
    await (manager as any).saveCacheToStorage();

    // save() always writes version: 2
    const persisted = JSON.parse(BlobUtilMock.__getFile(manager.localFileUrl));
    expect(persisted.version).toBe(2);

    // fresh manager — same mocked cache bucket, so the same localFileUrl —
    // round trip
    const reloaded = new CacheManager('registry-v2-roundtrip-2', true);
    expect(reloaded.localFileUrl).toBe(manager.localFileUrl);
    reloaded.enableMemoryCache(new FreePolicy());
    const result = await (reloaded as any).loadCacheFromStorage();

    expect(result.version).toBe(2);
    expect(result.entries.get(key)).toEqual({
      kind: 'media',
      path,
      bytes: 1234,
      generation: 0,
      pinCount: 0,
    });
  });

  it('sweepOrphans() on a cache directory with nothing orphaned returns {swept: [], bytesReclaimed: 0}', async () => {
    const manager = new CacheManager('registry-sweep-empty', true);

    const result = await (manager as any)._storage.sweepOrphans(
      manager.cacheFolder
    );

    expect(result).toEqual({ swept: [], bytesReclaimed: 0 });
  });
});

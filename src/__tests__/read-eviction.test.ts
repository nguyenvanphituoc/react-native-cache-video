/**
 * A read never evicts the key it reads, and the cache stays within capacity.
 * On a full cache, looking up a freshly cached playlist used to evict it and
 * unlink its files.
 */
import { CacheManager } from '../ProxyCacheManager';
import { LFUPolicy } from '../Provider/MemoryCacheLFUPolicy';
import { LFUSizePolicy } from '../Provider/MemoryCacheLFUSizePolicy';
import { MemoryCacheProvider } from '../Provider/MemoryCacheProvider';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

function newCache<V = string>(capacity: number) {
  const cache = new MemoryCacheProvider<V>(new LFUPolicy(capacity));
  const delegate = { didEvictHandler: jest.fn(async () => {}) };
  cache.delegate = delegate;
  return { cache, delegate };
}

const keysOf = (cache: MemoryCacheProvider<any>) =>
  cache
    .export()
    .lruCachedLocalFiles.map(([key]) => key)
    .sort();

// put, then read twice: each entry ends up used more than a fresh one.
function putUsed(cache: MemoryCacheProvider<string>, keys: string[]) {
  keys.forEach((key) => {
    cache.put(key, key);
    cache.get(key);
    cache.get(key);
  });
}

describe('LFUPolicy — reading', () => {
  it('returns the newest entry when reading it finds the cache full', () => {
    const { cache, delegate } = newCache(3);
    putUsed(cache, ['a', 'b']);
    cache.put('fresh', 'fresh');

    expect(cache.get('fresh')).toBe('fresh');
    expect(delegate.didEvictHandler).not.toHaveBeenCalled();
  });

  it('evicts nothing while the cache is exactly full', () => {
    const { cache, delegate } = newCache(3);
    putUsed(cache, ['a', 'b', 'c']);

    expect(delegate.didEvictHandler).not.toHaveBeenCalled();
    expect(keysOf(cache)).toEqual(['a', 'b', 'c']);
  });

  it('evicts nothing on a miss', () => {
    const { cache, delegate } = newCache(2);
    putUsed(cache, ['a', 'b']);

    expect(cache.get('missing')).toBeUndefined();
    expect(delegate.didEvictHandler).not.toHaveBeenCalled();
  });

  it('keeps the only entry of a cache of one', () => {
    const { cache } = newCache(1);
    cache.put('a', 'a');

    expect(cache.get('a')).toBe('a');
    expect(cache.get('a')).toBe('a');
  });
});

describe('LFUPolicy — capacity', () => {
  it('evicts the least used entry to make room for a new key', () => {
    const { cache, delegate } = newCache(3);
    putUsed(cache, ['a', 'b']);
    cache.put('once', 'once');
    cache.get('once');

    cache.put('next', 'next');

    expect(keysOf(cache)).toEqual(['a', 'b', 'next']);
    expect(delegate.didEvictHandler.mock.calls).toEqual([['once', 'once']]);
  });

  it('trims a cache that syncCache pushed over capacity, keeping the key read', () => {
    const { cache } = newCache(2);
    putUsed(cache, ['a', 'b']);
    cache.syncCache('c', 'c');
    cache.syncCache('d', 'd');

    expect(cache.get('d')).toBe('d');
    expect(keysOf(cache)).toHaveLength(2);
    expect(keysOf(cache)).toContain('d');
  });

  it('never exceeds capacity and always returns the key just put', () => {
    const { cache } = newCache(3);

    for (let i = 0; i < 20; i++) {
      const key = `k${i}`;
      cache.put(key, key);
      expect(cache.get(key)).toBe(key);
      cache.get(`k${i % 3}`);
      expect(keysOf(cache).length).toBeLessThanOrEqual(3);
    }
  });
});

describe('LFUSizePolicy — reading', () => {
  it('returns the newest entry when reading it finds the budget exceeded', () => {
    const cache = new MemoryCacheProvider<{ bytes: number }>(
      new LFUSizePolicy(0)
    );
    ['a', 'b', 'fresh'].forEach((key) => cache.put(key, { bytes: 10 }));

    expect(cache.get('fresh')).toEqual({ bytes: 10 });
  });
});

describe('CacheManager with a full LFUPolicy — registering the same URL again', () => {
  const PORT = 52301;
  const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
  const filePathOf = (manager: CacheManager, url: string) =>
    CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  async function fullManager(name: string) {
    const manager = new CacheManager(name, true);
    manager.enableMemoryCache(new LFUPolicy(3));
    await manager.enableBridgeServer(PORT);
    // two entries used more often than the one under test
    ['older-a', 'older-b'].forEach((key) => {
      const cache = manager.memoryCache!;
      cache.put(key, {
        kind: 'media',
        path: `${manager.cacheFolder}${key}`,
        bytes: 1,
        generation: 0,
        pinCount: 0,
      });
      cache.get(key);
      cache.get(key);
    });
    return manager;
  }

  beforeEach(() => {
    resetTestHarness();
  });

  it('keeps the playlist file just written', async () => {
    const manager = await fullManager('read-eviction-hls');
    const url = 'https://cdn.example.com/videos/fresh/index.m3u8';
    const ingest = async () => {
      BlobUtilMock.__setFetchResponse({
        data: b64('#EXTM3U\n#EXTINF:10.0,\nseg0.ts\n#EXT-X-ENDLIST'),
        headers: {},
      });
      const res = { send: jest.fn(), sendRaw: jest.fn(), closed: false };
      await (manager as any).addPlaylistHandler(
        url,
        filePathOf(manager, url),
        {},
        res
      );
      await settle();
    };

    await ingest();
    await ingest();

    expect(manager.contain(url)).toBe(true);
    expect(BlobUtilMock.__hasFile(filePathOf(manager, url))).toBe(true);
  });

  it('keeps the media file just written', async () => {
    const manager = await fullManager('read-eviction-media');
    const url = 'https://cdn.example.com/videos/fresh.mp4';
    const ingest = async () => {
      await manager.onCachingPlaylistSource(url, 'body', manager.cacheFolder);
      await settle();
    };

    await ingest();
    await ingest();

    expect(manager.contain(url)).toBe(true);
    expect(BlobUtilMock.__hasFile(filePathOf(manager, url))).toBe(true);
  });
});

/**
 * LFUPolicy and the download guard: an asset is not evicted while something is
 * being downloaded for it, and no late write outlives an eviction.
 */
import { CacheManager } from '../ProxyCacheManager';
import { LFUPolicy } from '../Provider/MemoryCacheLFUPolicy';
import { MemoryCacheProvider } from '../Provider/MemoryCacheProvider';
import { tempCachePathFor } from '../Libs/fileSystem';
import {
  __resetPinGenerationGuardForTests,
  getGeneration,
  retain,
} from '../Libs/pinGenerationGuard';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const PORT = 52311;
const PLAYLIST = 'https://cdn.example.com/videos/guard/index.m3u8';
const SEGMENT = 'https://cdn.example.com/videos/guard/seg0.ts';
const OWNER = CacheKeyPolicy.keyFor(PLAYLIST);

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const PLAYLIST_BODY = b64('#EXTM3U\n#EXTINF:10.0,\nseg0.ts\n#EXT-X-ENDLIST');
const SEGMENT_BODY = b64('segment-bytes');

const fileFor = (manager: CacheManager, url: string) =>
  CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);

const response = () => ({
  closed: false,
  send: jest.fn(),
  sendRaw: jest.fn(),
});

async function until(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const media = (manager: CacheManager, name: string) => ({
  kind: 'media' as const,
  path: `${manager.cacheFolder}${name}`,
  bytes: 1,
  generation: 0,
  pinCount: 0,
});

// read through export(), which neither counts a use nor evicts
const entries = (manager: CacheManager) =>
  new Map<string, any>(manager.memoryCache!.export().lruCachedLocalFiles);

async function newManager(name: string, capacity: number) {
  const manager = new CacheManager(name, true);
  manager.enableMemoryCache(new LFUPolicy(capacity));
  await manager.enableBridgeServer(PORT);
  return manager;
}

async function fetchPlaylist(manager: CacheManager) {
  BlobUtilMock.__setFetchResponse({ data: PLAYLIST_BODY, headers: {} });
  await (manager as any).addPlaylistHandler(
    PLAYLIST,
    fileFor(manager, PLAYLIST),
    {},
    response()
  );
}

// an entry used more often than the asset under test
function putOlder(manager: CacheManager) {
  const cache = manager.memoryCache!;
  cache.put('older', media(manager, 'older'));
  for (let i = 0; i < 4; i++) {
    cache.get('older');
  }
}

// Holds the next origin request for `url` until `answer` is called.
function holdRequest(manager: CacheManager, url: string) {
  const task = (manager as any)._sessionTask;
  const original = task.dataTask;
  let answer: ((value: unknown) => void) | undefined;

  task.dataTask = (requested: string, ...rest: unknown[]) =>
    requested === url
      ? new Promise((resolve) => {
          answer = resolve;
        })
      : original.call(task, requested, ...rest);

  return {
    started: () => until(() => answer !== undefined),
    answer: (value: unknown) => {
      task.dataTask = original;
      answer!(value);
    },
  };
}

// The origin answers the held segment request with a complete download.
function answerSegment(
  manager: CacheManager,
  request: ReturnType<typeof holdRequest>
) {
  BlobUtilMock.__seedFile(
    tempCachePathFor(fileFor(manager, SEGMENT)),
    SEGMENT_BODY
  );
  request.answer({
    respInfo: {
      status: 200,
      headers: { 'Content-Length': String(SEGMENT_BODY.length) },
    },
  });
}

// a segment the player asks for, left in flight
async function startSegment(manager: CacheManager) {
  const request = holdRequest(manager, SEGMENT);
  const res = response();
  const path = fileFor(manager, SEGMENT);
  (manager as any).addSegmentHandler(SEGMENT, path, {}, res);
  await request.started();

  return async function finish() {
    answerSegment(manager, request);
    await until(() => res.sendRaw.mock.calls.length > 0);
  };
}

// A segment file on disk that no entry lists is left over for good.
const segmentState = (manager: CacheManager) => {
  const path = fileFor(manager, SEGMENT);
  return {
    onDisk: BlobUtilMock.__hasFile(path),
    listed: !!entries(manager).get(OWNER)?.segmentPaths.includes(path),
  };
};

beforeEach(() => {
  resetTestHarness();
  __resetPinGenerationGuardForTests();
});

describe('LFUPolicy — an asset with a download in flight', () => {
  it('is not evicted, so its segment is not left over on disk', async () => {
    const manager = await newManager('guard-segment', 2);
    await fetchPlaylist(manager);
    putOlder(manager);
    const finish = await startSegment(manager);

    manager.memoryCache!.put('next', media(manager, 'next'));
    await finish();

    expect(segmentState(manager)).toEqual({ onDisk: true, listed: true });
    expect([...entries(manager).keys()].sort()).toEqual([OWNER, 'next'].sort());
  });

  it('lets the cache exceed capacity when nothing else can go, then trims', async () => {
    const manager = await newManager('guard-only-candidate', 1);
    await fetchPlaylist(manager);
    const finish = await startSegment(manager);

    manager.memoryCache!.put('next', media(manager, 'next'));
    expect(entries(manager).size).toBe(2);
    await finish();

    expect([...entries(manager).keys()]).toEqual([OWNER]);
    expect(segmentState(manager)).toEqual({ onDisk: true, listed: true });
  });

  it('stays guarded when its playlist is fetched again meanwhile', async () => {
    const manager = await newManager('guard-repoll', 2);
    await fetchPlaylist(manager);
    putOlder(manager);
    const finish = await startSegment(manager);

    await fetchPlaylist(manager);
    manager.memoryCache!.put('next', media(manager, 'next'));
    await finish();

    expect(segmentState(manager)).toEqual({ onDisk: true, listed: true });
  });

  it('is not evicted while the prefetch window downloads its segment', async () => {
    const manager = await newManager('guard-prefetch', 2);
    await fetchPlaylist(manager);
    manager.memoryCache!.get(OWNER);
    putOlder(manager);
    const request = holdRequest(manager, SEGMENT);
    const done = (manager as any)._preCache.prefetchWindow.ingestSegment(
      SEGMENT,
      OWNER
    );
    await request.started();

    manager.memoryCache!.put('next', media(manager, 'next'));
    answerSegment(manager, request);
    await done;

    expect(segmentState(manager)).toEqual({ onDisk: true, listed: true });
  });

  it('can go again when the downloaded segment cannot be read back', async () => {
    const manager = await newManager('guard-unreadable', 1);
    await fetchPlaylist(manager);
    const request = holdRequest(manager, SEGMENT);
    const res = response();
    (manager as any).addSegmentHandler(
      SEGMENT,
      fileFor(manager, SEGMENT),
      {},
      res
    );
    await request.started();
    const read = jest
      .spyOn((manager as any)._storage, 'read')
      .mockRejectedValue(new Error('read failed'));

    request.answer({ respInfo: { status: 200, headers: {} } });
    await until(() => res.send.mock.calls.length > 0);
    read.mockRestore();
    manager.memoryCache!.put('next', media(manager, 'next'));

    expect(res.send.mock.calls[0]?.[0]).toBe(500);
    expect([...entries(manager).keys()]).toEqual(['next']);
  });

  it('answers a playlist re-fetch with the origin body under pressure', async () => {
    const manager = await newManager('guard-playlist', 1);
    await fetchPlaylist(manager);
    manager.memoryCache!.get(OWNER);
    const request = holdRequest(manager, PLAYLIST);
    const res = response();
    const done = (manager as any).addPlaylistHandler(
      PLAYLIST,
      fileFor(manager, PLAYLIST),
      {},
      res
    );
    await request.started();

    manager.memoryCache!.put('next', media(manager, 'next'));
    request.answer({
      data: PLAYLIST_BODY,
      respInfo: { status: 200, headers: {} },
    });
    await done;

    expect(res.send).not.toHaveBeenCalled();
    expect(res.sendRaw.mock.calls[0]?.[0]).toBe(200);
    expect(BlobUtilMock.__hasFile(fileFor(manager, PLAYLIST))).toBe(true);
    expect([...entries(manager).keys()]).toEqual([OWNER]);
  });
});

describe('LFUPolicy — the guard itself', () => {
  const keysOf = (cache: MemoryCacheProvider<string>) =>
    cache
      .export()
      .lruCachedLocalFiles.map(([key]) => key)
      .sort();

  it('passes over a pinned entry', () => {
    const cache = new MemoryCacheProvider<string>(new LFUPolicy(2));
    cache.put('a', 'a');
    cache.get('a');
    cache.put('b', 'b');
    cache.get('b');
    cache.get('b');
    retain('a');

    cache.put('c', 'c');

    expect(keysOf(cache)).toEqual(['a', 'c']);
  });

  it('bumps the generation of what it evicts', () => {
    const cache = new MemoryCacheProvider<string>(new LFUPolicy(1));
    cache.put('a', 'a');

    cache.put('b', 'b');

    expect(getGeneration('a')).toBe(1);
    expect(getGeneration('b')).toBe(0);
  });
});

/**
 * UC-04-SafeCacheFileNames — a cached file is never named after a raw address,
 * and the proxy GET handler refuses a request whose cache key cannot be derived.
 */
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import {
  filePathFor,
  keyFor,
  normalizeCacheKey,
  setDefaultCacheKeyPolicy,
} from '../Utils/cacheKeyPolicy';
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { QUERY_ORIGIN_PATH } from '../Utils/constants';
import { resetTestHarness } from '../__mock__/harness';

const PORT = 51299;
const GOOD = 'https://cdn.example.com/videos/a.mp4';

describe('UC-04: safe cache file names', () => {
  afterEach(() => {
    setDefaultCacheKeyPolicy({});
  });

  it('fail-safe cases give a hashed file name and usedFailSafe: true', () => {
    const throwing = {
      urlKeyExtractor: () => {
        throw new Error('boom');
      },
    };
    const cases = [
      normalizeCacheKey(''),
      normalizeCacheKey(undefined),
      normalizeCacheKey('https://cdn.example.com/video%.mp4'),
      normalizeCacheKey(GOOD, throwing),
    ];
    for (const r of cases) {
      expect(r.usedFailSafe).toBe(true);
      expect(r.filePath).toMatch(/^[0-9A-F]+(\.mp4)?$/);
    }
    // key is unchanged from 0.5.1: the original string
    expect(cases[2]!.key).toBe('https://cdn.example.com/video%.mp4');
  });

  it('unsafe extractor output is hashed; safe output is unchanged', () => {
    const via = (out: string) =>
      normalizeCacheKey(GOOD, { urlKeyExtractor: () => out });
    for (const bad of ['a/b', 'a\\b', '..', '../x', 'a\u0000b', 'a\nb']) {
      const r = via(bad);
      expect(r.key).toBe(bad);
      // the url's extension survives hashing
      expect(r.filePath).toMatch(/^[0-9A-F]+\.mp4$/);
      expect(r.usedFailSafe).toBe(false);
    }
    for (const none of ['', undefined, null, 7] as unknown as string[]) {
      const r = via(none);
      expect(r.usedFailSafe).toBe(true);
      expect(r.key).toBe(GOOD);
      expect(r.filePath).not.toBe(
        normalizeCacheKey(`${GOOD}?v=2`, { urlKeyExtractor: () => none })
          .filePath
      );
    }
    expect(via('my-key.mp4').filePath).toBe('my-key.mp4');
  });

  it('filePathFor stays inside the folder and has no .. segment', () => {
    const inputs = [
      GOOD,
      '',
      '../../etc/passwd',
      'https://cdn.example.com/%',
      'file:///../..',
    ];
    for (const i of inputs) {
      const p = filePathFor(i, '/cache/', 'pre');
      expect(p.startsWith('/cache/')).toBe(true);
      expect(p.slice('/cache/'.length)).not.toMatch(/\.\.|\//);
    }
    setDefaultCacheKeyPolicy({ urlKeyExtractor: () => '../../evil' });
    const p = filePathFor(GOOD, '/cache/', 'pre');
    expect(p.startsWith('/cache/')).toBe(true);
    expect(p).not.toContain('..');
  });

  it('default-derived names and keys equal 0.5.1 values', () => {
    // literals produced by the 0.5.1 derivation (host + path + query, hashed)
    const recorded: Array<[string, string, string]> = [
      [GOOD, '6AEAB920', '6AEAB920.mp4'],
      [
        'https://cdn.example.com/videos/stream/index.m3u8?a=1&b=2',
        '29CBAE77',
        '29CBAE77.m3u8',
      ],
      [
        'https://cdn.example.com/videos/a.mp4?Expires=1&Signature=x',
        '6AEAB920',
        '6AEAB920.mp4',
      ],
      ['https://cdn.example.com/videos/noext', '6A161844', '6A161844'],
    ];
    for (const [url, key, filePath] of recorded) {
      const r = normalizeCacheKey(url);
      expect(r.usedFailSafe).toBe(false);
      expect(r.key).toBe(key);
      expect(r.filePath).toBe(filePath);
      expect(keyFor(url)).toBe(key);
    }
    expect(keyFor(GOOD)).toBe(keyFor(`${GOOD}?Expires=9&Signature=z`));
  });

  it('a safe custom name is kept as in 0.5.1', () => {
    const r = normalizeCacheKey(GOOD, { urlKeyExtractor: () => 'my-key.mp4' });
    expect(r).toEqual({
      key: 'my-key.mp4',
      filePath: 'my-key.mp4',
      usedFailSafe: false,
    });
    expect(keyFor(GOOD, { urlKeyExtractor: () => 'my-key.mp4' })).toBe(
      'my-key.mp4'
    );
  });
});

describe('UC-04 KEY_NOT_DERIVED: the GET handler refuses an underivable key', () => {
  beforeEach(() => {
    resetTestHarness();
  });
  afterEach(() => {
    setDefaultCacheKeyPolicy({});
  });

  async function handlerFor(manager: CacheManager) {
    const get = jest.fn();
    (manager as any)._bridgeServer = { get };
    (manager as any).addRequestHandlers();
    return get.mock.calls[0]![1] as (req: any, res: any) => Promise<void>;
  }

  it('answers 400 and starts no download when usedFailSafe is true', async () => {
    const manager = new CacheManager('safe-names-handler', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(PORT);
    const handler = await handlerFor(manager);
    const dataTask = jest.fn();
    (manager as any)._sessionTask.dataTask = dataTask;

    setDefaultCacheKeyPolicy({
      urlKeyExtractor: () => {
        throw new Error('no key');
      },
    });
    const calls: number[] = [];
    const res = {
      requestId: 'r',
      closed: false,
      send: (code: number) => calls.push(code),
      sendRaw: (code: number) => calls.push(code),
      json: (_o: any, code = 200) => calls.push(code),
      html: (_h: string, code = 200) => calls.push(code),
    };
    await handler(
      {
        url: `/?${QUERY_ORIGIN_PATH}=${encodeURIComponent(GOOD)}`,
        headers: {},
      },
      res
    );
    expect(calls).toEqual([400]);
    expect(dataTask).not.toHaveBeenCalled();
    expect(CacheKeyPolicy.normalizeCacheKey(GOOD).usedFailSafe).toBe(true);
  });
});

/**
 * A range with no end (or none the JavaScript proxy can name) is answered by
 * the origin with a part of the file. The part must reach the player and must
 * never be kept under the name of the whole file.
 */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { absoluteFilePath } from '../Utils/util';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

const PLAYLIST_URL = 'https://cdn.example.com/hls/open/index.m3u8';
const SEGMENT_URL = 'https://cdn.example.com/hls/open/seg.ts';
const WHOLE = 'W'.repeat(1000);

function mockResponse() {
  const calls: Array<{
    code: number;
    body?: string;
    headers?: { [key in string]: string };
  }> = [];
  return {
    requestId: 'test-request',
    closed: false,
    send(
      code: number,
      _type: string,
      body: string,
      headers?: { [key in string]: string }
    ) {
      this.closed = true;
      calls.push({ code, body, headers });
    },
    sendRaw(
      code: number,
      _type: string,
      body: string,
      headers?: { [key in string]: string }
    ) {
      this.closed = true;
      calls.push({ code, body, headers });
    },
    json() {
      this.closed = true;
    },
    html() {
      this.closed = true;
    },
    calls,
  };
}

async function waitForResponse(res: { calls: unknown[] }) {
  for (let i = 0; i < 50 && res.calls.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function managerWithPlaylist() {
  const manager = new CacheManager('open-range', true);
  manager.enableMemoryCache(new FreePolicy());
  BlobUtilMock.__setFetchResponse({
    data: b64('#EXTM3U\n#EXTINF:10.0,\nseg.ts\n#EXT-X-ENDLIST'),
    headers: {},
  });
  const res = mockResponse();
  await (manager as any).addPlaylistHandler(
    PLAYLIST_URL,
    CacheKeyPolicy.filePathFor(PLAYLIST_URL, manager.cacheFolder, KEY_PREFIX),
    {},
    res
  );
  await waitForResponse(res);
  const base = CacheKeyPolicy.filePathFor(
    SEGMENT_URL,
    manager.cacheFolder,
    KEY_PREFIX
  );
  return { manager, base };
}

/** The names of everything in the cache folder. */
async function stored(manager: CacheManager): Promise<string[]> {
  const found = await BlobUtilMock.fs.lstat(manager.cacheFolder);
  return found.map((file) => String(file?.path)).sort();
}

async function ask(manager: CacheManager, base: string, range: string) {
  const res = mockResponse();
  await (manager as any).addSegmentHandler(
    SEGMENT_URL,
    base,
    range ? { Range: range } : {},
    res
  );
  await waitForResponse(res);
  return res.calls[0];
}

function part(first: number, last: number) {
  const body = WHOLE.slice(first, last + 1);
  return {
    status: 206,
    data: b64(body),
    headers: {
      'Content-Length': String(b64(body).length),
      'Content-Range': `bytes ${first}-${last}/${WHOLE.length}`,
    },
  };
}

beforeEach(() => {
  resetTestHarness();
});

describe('a range without an end', () => {
  it('answered 206 is passed on, and nothing is kept or listed', async () => {
    const { manager, base } = await managerWithPlaylist();
    const before = await stored(manager);
    BlobUtilMock.__setFetchResponse(part(100, 999));

    const answer = await ask(manager, base, 'bytes=100-');

    expect(answer?.code).toBe(206);
    expect(answer?.headers).toEqual({
      'Content-Range': 'bytes 100-999/1000',
    });
    expect(answer?.body).toBe(b64(WHOLE.slice(100)));
    expect(await stored(manager)).toEqual(before);
    expect(BlobUtilMock.__hasFile(base)).toBe(false);
    const owner = (manager as any)._memoryCache.get(
      CacheKeyPolicy.keyFor(PLAYLIST_URL)
    );
    expect(owner.segmentPaths ?? []).toEqual([]);
  });

  it.each(['bytes=0-', 'bytes=-500'])(
    '%s answered 206 is not kept under the whole file',
    async (range) => {
      const { manager, base } = await managerWithPlaylist();
      const before = await stored(manager);
      BlobUtilMock.__setFetchResponse(
        range === 'bytes=0-' ? part(0, 999) : part(500, 999)
      );

      const answer = await ask(manager, base, range);

      expect(answer?.code).toBe(206);
      expect(await stored(manager)).toEqual(before);
      expect(BlobUtilMock.__hasFile(base)).toBe(false);
    }
  );
});

describe('a range that names no part', () => {
  it.each(['bytes=a-b', 'bytes=', 'items=0-9', 'bytes=0-9,20-29'])(
    '%s answered 206 is not kept',
    async (range) => {
      const { manager, base } = await managerWithPlaylist();
      const before = await stored(manager);
      BlobUtilMock.__setFetchResponse(part(0, 9));

      const answer = await ask(manager, base, range);

      expect(answer?.code).toBe(206);
      expect(await stored(manager)).toEqual(before);
      expect(BlobUtilMock.__hasFile(base)).toBe(false);
      expect(
        BlobUtilMock.__hasFile(absoluteFilePath(base, { Range: 'bytes=0-9' }))
      ).toBe(false);
    }
  );

  it('a range with both ends is still kept as its own part', async () => {
    const { manager, base } = await managerWithPlaylist();
    BlobUtilMock.__setFetchResponse(part(0, 9));

    const answer = await ask(manager, base, 'bytes=0-9');

    expect(answer?.code).toBe(206);
    expect(
      BlobUtilMock.__hasFile(absoluteFilePath(base, { Range: 'bytes=0-9' }))
    ).toBe(true);
    expect(BlobUtilMock.__hasFile(base)).toBe(false);
  });
});

describe('a whole copy and an open range', () => {
  it('the copy that is cached is not touched', async () => {
    const { manager, base } = await managerWithPlaylist();
    BlobUtilMock.__seedFile(base, b64(WHOLE));
    BlobUtilMock.__setFetchResponse(part(100, 999));

    await ask(manager, base, 'bytes=100-');

    expect(BlobUtilMock.__getFile(base)).toBe(b64(WHOLE));
    expect(
      (await stored(manager)).filter((n: string) => n.endsWith('.part'))
    ).toEqual([]);
  });

  it('is answered with the whole file, not a part of it', async () => {
    const { manager, base } = await managerWithPlaylist();
    BlobUtilMock.__seedFile(base, b64(WHOLE));

    const answer = await ask(manager, base, 'bytes=100-');

    expect(answer?.code).toBe(200);
    expect(answer?.body).toBe(b64(WHOLE));
  });
});

describe('an origin that answers an open range with 200', () => {
  it('has its answer stored as the whole file, as before', async () => {
    const { manager, base } = await managerWithPlaylist();
    BlobUtilMock.__setFetchResponse({
      status: 200,
      data: b64(WHOLE),
      headers: { 'Content-Length': String(b64(WHOLE).length) },
    });

    const answer = await ask(manager, base, 'bytes=100-');

    expect(answer?.code).toBe(200);
    expect(BlobUtilMock.__getFile(base)).toBe(b64(WHOLE));
  });
});

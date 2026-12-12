/**
 * List prefetch of fMP4 and byte-range playlists: the `EXT-X-MAP` file is
 * downloaded too, a file that several lines share is downloaded once, and the
 * same files are written with `rustPlayback` on or off.
 */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const PLAYLIST_URL = 'https://cdn.example.com/v/index.m3u8';
const url = (name: string) => `https://cdn.example.com/v/${name}`;

const FMP4 = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-MAP:URI="init.mp4"',
  '#EXTINF:2.0,',
  'seg0.m4s',
  '#EXTINF:2.0,',
  'seg1.m4s',
  '#EXT-X-ENDLIST',
];

/** Every address the origin was asked for, in order. */
let asked: string[] = [];

/** An origin with one playlist; a file answers its own name, or `failing`. */
function origin(lines: string[], failing?: string) {
  asked = [];
  BlobUtilMock.__setFetchResponse((request: { url: string }) => {
    asked.push(request.url);
    if (request.url === PLAYLIST_URL) {
      return { data: Buffer.from(lines.join('\n')).toString('base64') };
    }
    const body = request.url.split('/').pop()!;
    return {
      status: request.url === failing ? 404 : 200,
      headers: { 'Content-Length': String(body.length) },
      data: body,
    };
  });
}

async function prefetch(rustPlayback = false) {
  const manager = new CacheManager('prefetch-map', true);
  manager.rustPlayback = rustPlayback;
  manager.enableMemoryCache(new FreePolicy());
  await manager.enableBridgeServer(51234);
  await manager.preCacheFor(PLAYLIST_URL);

  const fileOf = (address: string) =>
    CacheKeyPolicy.filePathFor(address, manager.cacheFolder, KEY_PREFIX);
  const entry = manager.memoryCache?.get(
    CacheKeyPolicy.keyFor(PLAYLIST_URL)
  ) as any;
  return { fileOf, entry };
}

beforeEach(() => {
  resetTestHarness();
});

it('downloads the EXT-X-MAP file and registers it with the segments', async () => {
  origin(FMP4);
  const { fileOf, entry } = await prefetch();

  const files = ['init.mp4', 'seg0.m4s', 'seg1.m4s'].map(url);
  expect(asked).toEqual([PLAYLIST_URL, ...files]);
  files.forEach((address) =>
    expect(BlobUtilMock.__hasFile(fileOf(address))).toBe(true)
  );
  expect(entry.segmentPaths).toEqual(files.map(fileOf));
});

it('takes the map of each part of a playlist, and none past the segment count', async () => {
  origin([
    '#EXTM3U',
    '#EXT-X-MAP:URI="/a/init.mp4"',
    'a0.m4s',
    'a1.m4s',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-MAP:URI="https://other.example.com/init.mp4"',
    'b0.m4s',
    '#EXT-X-MAP:URI="late.mp4"',
    'c0.m4s',
  ]);
  await prefetch();

  expect(asked).toEqual([
    PLAYLIST_URL,
    'https://cdn.example.com/a/init.mp4',
    url('a0.m4s'),
    url('a1.m4s'),
    'https://other.example.com/init.mp4',
    url('b0.m4s'),
  ]);
});

it('downloads a file that many byte-range lines share only once', async () => {
  const range = (offset: number) => [
    '#EXTINF:2.0,',
    `#EXT-X-BYTERANGE:100@${offset}`,
    'media.mp4',
  ];
  origin([
    '#EXTM3U',
    '#EXT-X-MAP:URI="media.mp4",BYTERANGE="50@0"',
    ...range(50),
    ...range(150),
    ...range(250),
    ...range(350),
  ]);
  const { fileOf, entry } = await prefetch();

  expect(asked).toEqual([PLAYLIST_URL, url('media.mp4')]);
  expect(entry.segmentPaths).toEqual([fileOf(url('media.mp4'))]);
});

it.each([
  '#EXT-X-MAP:',
  '#EXT-X-MAP:URI=""',
  '#EXT-X-MAP:URI=init.mp4',
  '#EXT-X-MAP:URI="init.mp4',
  '#EXT-X-MAP:URI="data:video/mp4;base64,AAAA"',
])('skips %s and prefetches the rest', async (line) => {
  origin(['#EXTM3U', line, 'seg0.m4s', 'seg1.m4s']);
  const { fileOf, entry } = await prefetch();

  const files = ['seg0.m4s', 'seg1.m4s'].map(url);
  expect(asked).toEqual([PLAYLIST_URL, ...files]);
  expect(entry.segmentPaths).toEqual(files.map(fileOf));
});

it('writes the same files with the Rust playback option on and off', async () => {
  const written = async (rustPlayback: boolean) => {
    resetTestHarness();
    origin(FMP4);
    const { fileOf, entry } = await prefetch(rustPlayback);
    return {
      asked,
      segmentPaths: entry.segmentPaths,
      bodies: ['index.m3u8', 'init.mp4', 'seg0.m4s', 'seg1.m4s'].map((name) =>
        BlobUtilMock.__getFile(fileOf(url(name)))
      ),
    };
  };

  const off = await written(false);
  expect(off.bodies).not.toContain(undefined);
  expect(await written(true)).toEqual(off);
});

it('registers nothing partial when the initialisation file fails', async () => {
  origin(FMP4, url('init.mp4'));
  const { fileOf, entry } = await prefetch();

  expect(asked).toEqual([PLAYLIST_URL, url('init.mp4')]);
  expect(BlobUtilMock.__hasFile(fileOf(url('init.mp4')))).toBe(false);
  expect(BlobUtilMock.__hasFile(`${fileOf(url('init.mp4'))}.part`)).toBe(false);
  expect(entry.segmentPaths).toEqual([]);
});

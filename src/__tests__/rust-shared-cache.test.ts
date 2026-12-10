/**
 * One cache folder for both proxies, the way back: files the Rust core wrote,
 * then `rustPlayback` off, and the JavaScript proxy finds and registers them.
 *
 * The core names a file as `CacheKeyPolicy.filePathFor` does (shared fixture,
 * `cache-name-fixtures.test.ts`). A relative playlist line with a query is
 * named without the query, which `rust/tests/shared_cache.rs` shows for the
 * core and the first test here for JavaScript.
 */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { getOriginURL, reverseProxyPlaylist } from '../Utils/util';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const PORT = 51234;
const PLAYLIST_URL = 'https://cdn.example.com/v/index.m3u8';
const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-MAP:URI="init.mp4?v=3"',
  '#EXTINF:2.0,',
  'seg0.ts?v=1',
  '#EXTINF:2.0,',
  'seg1.ts?token=signed',
  '#EXTINF:2.0,',
  '/root/seg2.ts?v=1',
  '#EXT-X-ENDLIST',
].join('\n');

const base64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

/** The origin addresses JavaScript derives from the playlist. */
function addressesFromJavaScript(): string[] {
  const rewritten = Buffer.from(
    reverseProxyPlaylist(base64(PLAYLIST), PLAYLIST_URL, PORT),
    'base64'
  ).toString('utf8');
  const proxied = rewritten.match(/http:\/\/127\.0\.0\.1[^"\n]+/g) ?? [];
  return proxied.map(
    (address) => getOriginURL(address.replace(/^.*?:\d+/, ''), PORT)!
  );
}

function response() {
  let answer: (value: { code: number; body: string }) => void;
  const answered = new Promise<{ code: number; body: string }>((resolve) => {
    answer = resolve;
  });
  const send = (code: number, _type: string, body: string) =>
    answer({ code, body });
  return { requestId: 'test', closed: false, send, sendRaw: send, answered };
}

describe('files the Rust core wrote, with the option then off', () => {
  let manager: CacheManager;

  const fileOf = (url: string) =>
    CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);

  const entry = () =>
    manager.memoryCache?.get(CacheKeyPolicy.keyFor(PLAYLIST_URL)) as any;

  /** One request through the JavaScript proxy's own handler. */
  async function request(url: string, headers: Record<string, string> = {}) {
    const res = response();
    const handler = url.includes('.m3u8')
      ? 'addPlaylistHandler'
      : 'addSegmentHandler';
    await (manager as any)[handler](url, fileOf(url), headers, res);
    return res.answered;
  }

  beforeEach(async () => {
    resetTestHarness();
    manager = new CacheManager('rust-shared-cache', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(PORT);
    BlobUtilMock.__setFetchResponse({ data: base64(PLAYLIST) });
  });

  it('JavaScript asks for a relative line without its query', () => {
    expect(addressesFromJavaScript()).toEqual([
      'https://cdn.example.com/v/init.mp4',
      'https://cdn.example.com/v/seg0.ts',
      'https://cdn.example.com/v/seg1.ts',
      'https://cdn.example.com/root/seg2.ts?v=1',
    ]);
  });

  it('finds them and registers them under the playlist, without a download', async () => {
    const segments = addressesFromJavaScript();
    BlobUtilMock.__seedFile(fileOf(PLAYLIST_URL), PLAYLIST);
    segments.forEach((url, i) =>
      BlobUtilMock.__seedFile(fileOf(url), base64(`segment ${i}`))
    );

    // the playlist is fetched anew, as always
    expect((await request(PLAYLIST_URL)).code).toBe(200);
    BlobUtilMock.config.mockClear();

    for (const [i, url] of segments.entries()) {
      expect(await request(url)).toEqual({
        code: 200,
        body: base64(`segment ${i}`),
      });
    }

    expect(BlobUtilMock.config).not.toHaveBeenCalled();
    expect(entry().playlistPath).toBe(fileOf(PLAYLIST_URL));
    expect(entry().segmentPaths).toEqual(segments.map(fileOf));
  });

  it('does not take a leftover of the core for a file', async () => {
    const url = addressesFromJavaScript()[1]!;
    const leftover = `${fileOf(url)}.0.core.part`;
    BlobUtilMock.__seedFile(leftover, base64('half'));
    await request(PLAYLIST_URL);
    BlobUtilMock.__setFetchResponse({
      data: base64('whole'),
      headers: { 'Content-Length': String(base64('whole').length) },
    });

    expect((await request(url)).body).toBe(base64('whole'));
    expect(entry().segmentPaths).toEqual([fileOf(url)]);
    expect(BlobUtilMock.__getFile(leftover)).toBe(base64('half'));
  });
});

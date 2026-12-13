/** Shared helpers of the content-range tests: the response double and a playlist ingest. */
import { CacheManager } from '../ProxyCacheManager';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import BlobUtilMock from './react-native-blob-util';

export const b64 = (text: string) =>
  Buffer.from(text, 'utf8').toString('base64');

export function playlist(segmentNames: string[]): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
  segmentNames.forEach((name) => {
    lines.push('#EXTINF:10.0,');
    lines.push(name);
  });
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

// minimal ResponseInterface double — mirrors full-lifecycle.test.ts's own
// mockResponse() convention.
export function mockResponse() {
  const calls: Array<{
    method: string;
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
      calls.push({ method: 'send', code, body, headers });
    },
    sendRaw(
      code: number,
      _type: string,
      base64Body: string,
      headers?: { [key in string]: string }
    ) {
      this.closed = true;
      calls.push({ method: 'sendRaw', code, body: base64Body, headers });
    },
    json(obj: any, code = 200) {
      this.closed = true;
      calls.push({ method: 'json', code, body: JSON.stringify(obj) });
    },
    html(html: string, code = 200) {
      this.closed = true;
      calls.push({ method: 'html', code, body: html });
    },
    calls,
  };
}

export async function waitForResponse(
  res: { calls: unknown[] },
  maxTicks = 50
) {
  for (let i = 0; i < maxTicks && res.calls.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export const playlistFilePath = (manager: CacheManager, url: string) =>
  CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);

export async function ingestHlsPlaylist(
  manager: CacheManager,
  playlistUrl: string,
  segNames: string[]
): Promise<string> {
  const key = CacheKeyPolicy.keyFor(playlistUrl);
  BlobUtilMock.__setFetchResponse({
    data: b64(playlist(segNames)),
    headers: {},
  });
  const pRes = mockResponse();
  await (manager as any).addPlaylistHandler(
    playlistUrl,
    playlistFilePath(manager, playlistUrl),
    {},
    pRes
  );
  await waitForResponse(pRes);
  return key;
}

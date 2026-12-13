/** Shared fixtures of the hls-ingest tests: URLs, the sample playlist, the response double. */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';

export const PORT = 51234;
export const PLAYLIST_URL = 'https://cdn.example.com/videos/stream/index.m3u8';
export const SEGMENT_URL = 'https://cdn.example.com/videos/stream/seg0.ts';
export const SEGMENT_URL_2 = 'https://cdn.example.com/videos/stream/seg1.ts';
export const SEGMENT_URL_3 = 'https://cdn.example.com/videos/stream/seg2.ts';

export const b64 = (text: string) =>
  Buffer.from(text, 'utf8').toString('base64');

export const SAMPLE_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXTINF:10.0,',
  'seg0.ts',
  '#EXTINF:10.0,',
  'seg1.ts',
  '#EXT-X-ENDLIST',
].join('\n');

// minimal ResponseInterface double — records every send/json/html call and
// flips `closed`, matching the real Response class's contract.
export function mockResponse() {
  const calls: Array<{ method: string; code: number; body?: string }> = [];
  return {
    requestId: 'test-request',
    closed: false,
    send(code: number, _type: string, body: string) {
      this.closed = true;
      calls.push({ method: 'send', code, body });
    },
    sendRaw(code: number, _type: string, base64Body: string) {
      // already base64 — recorded verbatim, never encoded a second time
      this.closed = true;
      calls.push({ method: 'sendRaw', code, body: base64Body });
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

// `addSegmentHandler` fires `systemStorage.readStream(path, callback)`
// without awaiting it (pre-existing shape, unchanged by this task) — the
// actual response send happens a few microtask/macrotask hops later, off
// the promise `addSegmentHandler` itself returns. Tests poll for the
// response instead of assuming it lands synchronously after the await.
export async function waitForResponse(
  res: { calls: unknown[] },
  maxTicks = 25
) {
  for (let i = 0; i < maxTicks && res.calls.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// setTimeout-based poll for anything driven off a manually-stalled fetch
// promise (BUG-1 regression below needs to observe the in-flight dataTask
// call before racing removeCachedVideo against it).
export async function waitFor(
  predicate: () => boolean,
  maxWaitMs = 5000,
  stepMs = 5
): Promise<void> {
  const start = Date.now();
  while (!predicate() && Date.now() - start < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

export async function newReadyManager(name: string) {
  const manager = new CacheManager(name, true);
  manager.enableMemoryCache(new FreePolicy());
  await manager.enableBridgeServer(PORT);
  return manager;
}

export const playlistFilePath = (manager: CacheManager, url: string) =>
  CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);

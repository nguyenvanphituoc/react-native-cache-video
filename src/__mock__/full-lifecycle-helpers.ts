/** Shared helpers of the full-lifecycle tests (mirror hls-ingest.test.ts and signature-rotation.test.ts). */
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

// minimal ResponseInterface double — records every send/json/html call and
// flips `closed`, matching the real Response class's contract.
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
    // Recorded under a DISTINCT method name so a test can tell which path a
    // handler took. Routing an already-base64 body through `send` is the
    // double-encoding defect found on the simulator; asserting the method
    // makes that visible in jest instead of only at runtime.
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

// `addSegmentHandler` fires `systemStorage.readStream(path, callback)`
// without awaiting it (pre-existing shape) — polls for the response instead
// of assuming it lands synchronously.
export async function waitForResponse(
  res: { calls: unknown[] },
  maxTicks = 50
) {
  for (let i = 0; i < maxTicks && res.calls.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// setImmediate-based poll for anything that goes through the native-bridge
// dispatch / readStream async chain (macrotask granularity).
export async function pollUntil(
  predicate: () => boolean,
  maxTicks = 100
): Promise<void> {
  for (let i = 0; i < maxTicks && !predicate(); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Real-timer poll for PrefetchWindow's own drain chain: `waitUntilNotBusy`
// (src/Provider/PrefetchWindow.ts) can fall back to a REAL 250ms
// `setTimeout` tick (BUSY_POLL_MS) even when nothing is actually busy for
// long — a pure microtask (`Promise.resolve()`) loop never lets that timer
// fire, so this has to advance real wall-clock time.
export async function waitFor(
  predicate: () => boolean,
  maxWaitMs = 5000,
  stepMs = 25
): Promise<void> {
  const start = Date.now();
  while (!predicate() && Date.now() - start < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

export const playlistFilePath = (manager: CacheManager, url: string) =>
  CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);

export async function ingestHlsAsset(
  manager: CacheManager,
  playlistUrl: string,
  segmentUrls: string[]
): Promise<string> {
  const key = CacheKeyPolicy.keyFor(playlistUrl);
  const segNames = segmentUrls.map((u) => u.split('/').pop()!);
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
  for (const segUrl of segmentUrls) {
    const payload = `bytes-${segUrl}`;
    BlobUtilMock.__setFetchResponse({
      data: b64(payload),
      headers: { 'Content-Length': String(b64(payload).length) },
    });
    const sRes = mockResponse();
    await (manager as any).addSegmentHandler(
      segUrl,
      CacheKeyPolicy.filePathFor(segUrl, manager.cacheFolder, KEY_PREFIX),
      {},
      sRes
    );
    await waitForResponse(sRes);
  }
  return key;
}

/** full-lifecycle — origin 4xx, single dispatch, malformed URLs (stages 10-11, AC4). */
import { DeviceEventEmitter } from 'react-native';
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { tempCachePathFor } from '../Libs/fileSystem';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { reverseProxyURL } from '../Utils/util';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import {
  b64,
  mockResponse,
  waitForResponse,
  pollUntil,
  ingestHlsAsset,
} from '../__mock__/full-lifecycle-helpers';

// ---------------------------------------------------------------------------
// Stage 10 — origin-4xx-never-cached: a non-2xx origin response for a
// segment is passed through with its real status and never promoted to a
// cache path (TASK-010, UC-OriginErrorRejection, BUG-11 regression net;
// stage-origin-4xx-never-cached).
// ---------------------------------------------------------------------------
describe('Stage 10 — origin-4xx-never-cached (stage-origin-4xx-never-cached, UC-OriginErrorRejection)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('a mocked 4xx origin response is passed through with its real status and never promoted to a final cache path', async () => {
    const manager = new CacheManager('lifecycle-origin-4xx', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52112);

    // owner must exist before a segment request proceeds past
    // OWNER_ASSET_MISSING (same convention as Stage 8).
    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-4xx/index.m3u8';
    await ingestHlsAsset(manager, PLAYLIST_URL, []);

    const SEG_URL = 'https://cdn.example.com/videos/lifecycle-4xx/seg0.ts';
    const basePath = CacheKeyPolicy.filePathFor(
      SEG_URL,
      manager.cacheFolder,
      KEY_PREFIX
    );

    const errorBody = 'Forbidden';
    BlobUtilMock.__setFetchResponse({
      status: 403,
      data: b64(errorBody),
      headers: { 'Content-Length': String(b64(errorBody).length) },
    });

    const res = mockResponse();
    await (manager as any).addSegmentHandler(SEG_URL, basePath, {}, res);
    await waitForResponse(res);

    // passed through with the origin's real status — never synthesized as
    // a generic 500, never silently swallowed as a 200.
    expect(res.calls[0]?.code).toBe(403);

    // never promoted to a cache path — neither the final path nor its
    // in-progress temp write survive, so a later request still misses and
    // re-fetches instead of being served a stale/rejected body.
    expect(BlobUtilMock.__hasFile(basePath)).toBe(false);
    expect(BlobUtilMock.__hasFile(tempCachePathFor(basePath))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Stage 11 — single-dispatch-per-request: racing two listen() calls on the
// same BridgeServer still dispatches exactly one response handler per
// request (TASK-010, UC-SingleProxyListenerLifecycle, BUG-7 regression net;
// stage-single-dispatch-per-request).
// ---------------------------------------------------------------------------
describe('Stage 11 — single-dispatch-per-request (stage-single-dispatch-per-request, UC-SingleProxyListenerLifecycle)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('two concurrent listen() calls on the same BridgeServer settle to one subscription, and a request dispatched afterward fires its handler exactly once', async () => {
    const manager = new CacheManager('lifecycle-single-dispatch', true);
    manager.enableMemoryCache(new FreePolicy());
    const PORT = 52113;
    NativeProxyMock.__setStartResult(PORT);

    // register the ONE route handler this manager will ever add (mirrors
    // enableBridgeServer's own call, done once here so racing listen()
    // below never re-registers a second callback for the same route — the
    // route-registration count is a separate concern from the listener
    // subscription this stage targets).
    (manager as any).addRequestHandlers();
    const bridgeServer = (manager as any)._bridgeServer;

    // race two concurrent listen() calls on the SAME BridgeServer instance
    // — the exact scenario UC-SingleProxyListenerLifecycle guards (mount
    // effect + AppState 'active', or a dev double-effect).
    const [boundA, boundB] = await Promise.all([
      bridgeServer.listen(PORT),
      bridgeServer.listen(PORT),
    ]);
    expect(boundA).toBe(boundB);
    expect(DeviceEventEmitter.listenerCount('httpServerResponseReceived')).toBe(
      1
    );

    // reflect the now-bound port into serverState so getOriginURL (reached
    // via addRequestHandlers' dispatch below) resolves it — enableBridgeServer
    // normally does this itself; bypassed here so the race above targets
    // `_bridgeServer.listen` directly instead of racing enableBridgeServer
    // (which would re-run addRequestHandlers and double-register the route).
    (manager as any).setServerState({ status: 'ready', port: boundA });

    const SEG_URL = 'https://cdn.example.com/videos/lifecycle-single/seg0.ts';
    const proxied = new URL(reverseProxyURL(SEG_URL, PORT));

    (NativeProxyMock.respond as jest.Mock).mockClear();
    DeviceEventEmitter.emit('httpServerResponseReceived', {
      requestId: 'req-single-dispatch',
      type: 'GET',
      url: proxied.pathname + proxied.search,
    });
    await pollUntil(
      () => (NativeProxyMock.respond as jest.Mock).mock.calls.length >= 1
    );
    // give any (bug) double-dispatch a few more macrotasks to surface
    // before asserting the final count.
    await pollUntil(() => false, 5);

    expect(NativeProxyMock.respond).toHaveBeenCalledTimes(1);
    expect(
      (NativeProxyMock.respond as jest.Mock).mock.calls.filter(
        (call: any[]) => call[0] === 'req-single-dispatch'
      )
    ).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// AC4 — a malformed/unsupported URL never crashes the process, anywhere in
// the full stack (R1 full-stack regression)
// ---------------------------------------------------------------------------
describe('AC4 — a malformed/unsupported URL never crashes the process, anywhere in the full stack (R1 full-stack regression)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('reverseProxyURL: a non-http(s) / malformed / missing string degrades to a safe fallback, never throws', async () => {
    const manager = new CacheManager('lifecycle-malformed-reverse-proxy', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52109);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    expect(() => manager.reverseProxyURL('not a url at all')).not.toThrow();
    expect(manager.reverseProxyURL('not a url at all')).toBe(
      'not a url at all'
    );
    expect(() => manager.reverseProxyURL('')).not.toThrow();
    expect(() =>
      manager.reverseProxyURL(undefined as unknown as string)
    ).not.toThrow();
    expect(() =>
      manager.reverseProxyURL('ftp://not-http.example.com/x')
    ).not.toThrow();

    warnSpy.mockRestore();
  });

  it('a malformed/garbage request URL dispatched through the REAL bridge server never crashes the process — a defined response is always sent (R10)', async () => {
    const manager = new CacheManager('lifecycle-malformed-full-stack', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52110);

    // a request whose encoded origin path is missing entirely — getOriginURL
    // returns null; addRequestHandlers' own guard must respond 400, never throw.
    expect(() => {
      DeviceEventEmitter.emit('httpServerResponseReceived', {
        requestId: 'req-malformed',
        type: 'GET',
        url: '/some/garbage/path?nothing=relevant',
      });
    }).not.toThrow();
    await pollUntil(
      () => (NativeProxyMock.respond as jest.Mock).mock.calls.length >= 1
    );
    // TASK-010 update: TASK-005 (BUG-8) base64-encodes every Response.send
    // body unconditionally now — assert on the decoded body.
    const malformedCall = (
      NativeProxyMock.respond as jest.Mock
    ).mock.calls.find((call: any[]) => call[0] === 'req-malformed')!;
    expect(malformedCall[1]).toBe(400);
    expect(malformedCall[2]).toBe('text/plain');
    expect(Buffer.from(malformedCall[3], 'base64').toString('utf8')).toBe(
      'Bad Request'
    );

    // R1/R10 REGRESSION — a PRESENT but MALFORMED origin. Distinct from the
    // missing-param case above, and the one that actually broke: measured on
    // an iOS simulator, both of these reached react-native-blob-util, whose
    // promise never settled, so respond() was never called and the request
    // HUNG (8s+, zero bytes) instead of erroring. The suite passed throughout,
    // because the mock's fetch always settles. Assert a fast, defined answer.
    const malformedOrigins: Array<[string, string]> = [
      ['req-malformed-notaurl', 'not-a-url'],
      ['req-malformed-percent', '%'],
      ['req-malformed-scheme', 'ftp://cdn.example.com/seg.ts'],
    ];
    for (const [requestId, origin] of malformedOrigins) {
      expect(() => {
        DeviceEventEmitter.emit('httpServerResponseReceived', {
          requestId,
          type: 'GET',
          url: `/seg.ts?__hls_origin_url=${origin}`,
        });
      }).not.toThrow();
    }
    await pollUntil(() =>
      malformedOrigins.every(([requestId]) =>
        (NativeProxyMock.respond as jest.Mock).mock.calls.some(
          (call: any[]) => call[0] === requestId
        )
      )
    );
    for (const [requestId] of malformedOrigins) {
      const call = (NativeProxyMock.respond as jest.Mock).mock.calls.find(
        (c: any[]) => c[0] === requestId
      );
      // the point of the test: a response EXISTS at all
      expect(call).toBeDefined();
      expect(call![1]).toBe(400);
      expect(Buffer.from(call![3], 'base64').toString('utf8')).toBe(
        'Bad Request'
      );
    }

    // an unsupported (non-HLS, never-ingested) url proxied through — routed
    // to addSegmentHandler, which always responds even with no owner known.
    const garbageUrl = 'https://cdn.example.com/not-a-real/thing.xyz';
    const proxied = new URL(
      reverseProxyURL(garbageUrl, manager.serverState.port!)
    );
    expect(() => {
      DeviceEventEmitter.emit('httpServerResponseReceived', {
        requestId: 'req-garbage',
        type: 'GET',
        url: proxied.pathname + proxied.search,
      });
    }).not.toThrow();
    await pollUntil(() =>
      (NativeProxyMock.respond as jest.Mock).mock.calls.some(
        (call: any[]) => call[0] === 'req-garbage'
      )
    );
    const garbageCall = (NativeProxyMock.respond as jest.Mock).mock.calls.find(
      (call: any[]) => call[0] === 'req-garbage'
    )!;
    expect(garbageCall[1]).toBe(404); // OWNER_ASSET_MISSING — a defined response, not a crash
  });
});

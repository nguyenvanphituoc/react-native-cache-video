/** prefetch-window — busy-poll teardown, PreCacheProvider delegation, BUG-12 master-playlist descent. */
import {
  PrefetchWindow,
  isMasterPlaylist,
  selectVariant,
} from '../Provider/PrefetchWindow';
import { PreCacheProvider } from '../Provider/PreCacheProvider';
import type { PrefetchAwareSessionTask } from '../Libs/session';
import { resetTestHarness } from '../__mock__/harness';
import {
  b64,
  buildPlaylist,
  createFakeSession,
  createFakeRepo,
} from '../__mock__/prefetch-window-helpers';

beforeEach(() => {
  resetTestHarness();
});

// ---------------------------------------------------------------------------
// UC-GracefulTestTeardown (TASK-007, BUG-14 fix)
// ---------------------------------------------------------------------------
describe('UC-GracefulTestTeardown — busy-poll timer unref/clear (TASK-007)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('TS-REQ-timer-cleared-on-cancel: cancel() while a busy-poll timer is pending clears it — the poll never fires again, no stray callback', async () => {
    const session = createFakeSession();
    session.isBusy.mockReturnValue(true); // keeps waitUntilNotBusy polling
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(1)),
    }));
    const repo = createFakeRepo();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 1,
    });

    window.setActiveWindow(
      ['https://cdn.example.com/stream/index.m3u8'],
      0,
      {}
    );
    // let the first poll's setTimeout(250) get scheduled
    await jest.advanceTimersByTimeAsync(0);
    expect(session.isBusy).toHaveBeenCalled();
    const isBusyCallsBeforeCancel = session.isBusy.mock.calls.length;

    window.cancel();

    // advance well past the 60s poll bound — if the cleared timer had fired,
    // isBusy() would be polled again (it would still be true, so dataTask
    // never fires either way; the assertion is on isBusy() call count not
    // growing, which only happens if the timer never re-armed).
    await jest.advanceTimersByTimeAsync(120_000);
    expect(session.isBusy.mock.calls.length).toBe(isBusyCallsBeforeCancel);
    expect(session.dataTask).not.toHaveBeenCalled();
  });

  it('dispose() has the same timer-teardown effect as cancel()', async () => {
    const session = createFakeSession();
    session.isBusy.mockReturnValue(true);
    const repo = createFakeRepo();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 1,
    });

    window.setActiveWindow(
      ['https://cdn.example.com/stream/index.m3u8'],
      0,
      {}
    );
    await jest.advanceTimersByTimeAsync(0);
    const isBusyCallsBeforeDispose = session.isBusy.mock.calls.length;

    window.dispose();

    await jest.advanceTimersByTimeAsync(120_000);
    expect(session.isBusy.mock.calls.length).toBe(isBusyCallsBeforeDispose);
  });

  it('cancel() with no pending timer is a safe no-op', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });
    expect(() => window.cancel()).not.toThrow();
    expect(() => window.dispose()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// PreCacheProvider.preCacheFor(hlsUrl) — TASK-012 AC3
// ---------------------------------------------------------------------------
describe('PreCacheProvider.preCacheFor(hlsUrl) — delegates into the prefetch runner (TASK-012 AC3)', () => {
  it('no longer warns-and-refuses; delegates into PrefetchWindow.prefetchHlsAsset', async () => {
    const session = createFakeSession();
    const provider = new PreCacheProvider('/mock/cache/', session);
    const ingestSpy = jest
      .spyOn(provider.prefetchWindow, 'prefetchHlsAsset')
      .mockResolvedValue({ url: 'x', status: 'settled', segmentsIngested: 1 });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const url = 'https://cdn.example.com/stream/index.m3u8';
    const result = await provider.preCacheFor(url);

    expect(result).toBe(url);
    expect(ingestSpy).toHaveBeenCalledWith(url);
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('does not support pre stream caching')
    );

    ingestSpy.mockRestore();
    warnSpy.mockRestore();
  });
});

// BUG-12 / UC-SlidingWindowSegmentDelivery, hypothesis (a) — CONFIRMED against
// the live origin on 2026-08-20. The bodies below are VERBATIM captures from
// https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 and its lowest-bandwidth
// variant, so this suite reproduces the real ladder rather than an idealised
// one. Pre-fix, fetchPlaylist returned the five variant .m3u8 URIs as if they
// were media segments: the prefetch "succeeded" having landed no video at all.
const MUX_MASTER = `#EXTM3U
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2149280,CODECS="mp4a.40.2,avc1.64001f",RESOLUTION=1280x720,NAME="720"
url_0/193039199_mp4_h264_aac_hd_7.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=246440,CODECS="mp4a.40.5,avc1.42000d",RESOLUTION=320x184,NAME="240"
url_2/193039199_mp4_h264_aac_ld_7.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=460560,CODECS="mp4a.40.5,avc1.420016",RESOLUTION=512x288,NAME="380"
url_4/193039199_mp4_h264_aac_7.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=836280,CODECS="mp4a.40.2,avc1.64001f",RESOLUTION=848x480,NAME="480"
url_6/193039199_mp4_h264_aac_hq_7.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=6221600,CODECS="mp4a.40.2,avc1.640028",RESOLUTION=1920x1080,NAME="1080"
url_8/193039199_mp4_h264_aac_fhd_7.m3u8
`;

const MUX_VARIANT = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-TARGETDURATION:10
#EXTINF:10.000,
url_526/193039199_mp4_h264_aac_ld_7.ts
#EXTINF:10.000,
url_527/193039199_mp4_h264_aac_ld_7.ts
#EXTINF:10.000,
url_528/193039199_mp4_h264_aac_ld_7.ts
#EXT-X-ENDLIST
`;

const MUX_MASTER_URL = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

describe('BUG-12 — master-playlist descent (UC-SlidingWindowSegmentDelivery)', () => {
  it('isMasterPlaylist: the real mux master is detected; its media variant is not', () => {
    expect(isMasterPlaylist(MUX_MASTER)).toBe(true);
    expect(isMasterPlaylist(MUX_VARIANT)).toBe(false);
  });

  it('selectVariant: picks the LOWEST advertised bandwidth (246440 → url_2), resolved absolute', () => {
    expect(selectVariant(MUX_MASTER, MUX_MASTER_URL)).toBe(
      'https://test-streams.mux.dev/x36xhzz/url_2/193039199_mp4_h264_aac_ld_7.m3u8'
    );
  });

  it('selectVariant: returns null for a media playlist (no variants to choose)', () => {
    expect(selectVariant(MUX_VARIANT, MUX_MASTER_URL)).toBeNull();
  });

  it("regression: pre-fix, the master's own non-tag lines are all .m3u8 — never media", () => {
    // This is the defect, expressed directly: the old rule (every non-# line is
    // a segment) yields five playlists. If this ever yields a .ts, the fixture
    // stopped representing the real stream.
    const preFixSegments = MUX_MASTER.split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));
    expect(preFixSegments).toHaveLength(5);
    expect(preFixSegments.every((u) => u.endsWith('.m3u8'))).toBe(true);
    expect(preFixSegments.some((u) => u.endsWith('.ts'))).toBe(false);
  });

  it("fetchPlaylist descends one level: a master yields the VARIANT's .ts segments, and the master body is still what gets cached", async () => {
    const bodies: Record<string, string> = {
      [MUX_MASTER_URL]: MUX_MASTER,
      'https://test-streams.mux.dev/x36xhzz/url_2/193039199_mp4_h264_aac_ld_7.m3u8':
        MUX_VARIANT,
    };
    const seen: string[] = [];
    const session = {
      dataTask: jest.fn(async (url: string) => {
        seen.push(url);
        return { data: b64(bodies[url] ?? ''), headers: {} };
      }),
      cancelTask: jest.fn(),
      cancelAllTask: jest.fn(),
    } as unknown as PrefetchAwareSessionTask;

    const window = new PrefetchWindow(session);
    const result = await (window as any).fetchPlaylist(MUX_MASTER_URL);

    // both levels were fetched, master first
    expect(seen).toEqual([
      MUX_MASTER_URL,
      'https://test-streams.mux.dev/x36xhzz/url_2/193039199_mp4_h264_aac_ld_7.m3u8',
    ]);
    // Real media segments, absolute, from the VARIANT. Note the `url_2/`
    // prefix: a relative URI resolves against the PLAYLIST that contains it
    // (RFC 8216 §4.1), i.e. the variant's URL — not the master's. Verified
    // against the live origin 2026-08-20:
    //   .../x36xhzz/url_2/url_526/...ts -> 200, 272412 bytes
    //   .../x36xhzz/url_526/...ts       -> 404
    const segmentUrls = result.segments.map((s: { url: string }) => s.url);
    expect(segmentUrls).toEqual([
      'https://test-streams.mux.dev/x36xhzz/url_2/url_526/193039199_mp4_h264_aac_ld_7.ts',
      'https://test-streams.mux.dev/x36xhzz/url_2/url_527/193039199_mp4_h264_aac_ld_7.ts',
      'https://test-streams.mux.dev/x36xhzz/url_2/url_528/193039199_mp4_h264_aac_ld_7.ts',
    ]);
    expect(segmentUrls.every((u: string) => u.endsWith('.ts'))).toBe(true);
    // the cached body remains the MASTER — that is what this URL serves
    expect(result.text).toBe(MUX_MASTER);
  });

  it('a media playlist is unchanged by the fix — exactly one fetch, no descent', async () => {
    const seen: string[] = [];
    const session = {
      dataTask: jest.fn(async (url: string) => {
        seen.push(url);
        return { data: b64(MUX_VARIANT), headers: {} };
      }),
      cancelTask: jest.fn(),
      cancelAllTask: jest.fn(),
    } as unknown as PrefetchAwareSessionTask;

    const window = new PrefetchWindow(session);
    const result = await (window as any).fetchPlaylist(MUX_MASTER_URL);

    expect(seen).toHaveLength(1);
    expect(result.segments).toHaveLength(3);
    expect(result.text).toBe(MUX_VARIANT);
  });

  it('a self-referential master descends at most once, then stops (no infinite loop)', async () => {
    const seen: string[] = [];
    const session = {
      dataTask: jest.fn(async (url: string) => {
        seen.push(url);
        // every level claims to be a master pointing at itself
        return { data: b64(MUX_MASTER), headers: {} };
      }),
      cancelTask: jest.fn(),
      cancelAllTask: jest.fn(),
    } as unknown as PrefetchAwareSessionTask;

    const window = new PrefetchWindow(session);
    const result = await (window as any).fetchPlaylist(MUX_MASTER_URL);

    // master + one variant fetch, and no more
    expect(seen).toHaveLength(2);
    // the inner level is not descended again, so its non-tag lines come back
    // as-is rather than recursing forever
    expect(result.segments).toHaveLength(5);
  });
});

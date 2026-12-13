/** prefetch-window — UC-PrefetchHlsAsset and the R8 combined regression. */
import { PrefetchWindow } from '../Provider/PrefetchWindow';
import { resetTestHarness } from '../__mock__/harness';
import {
  b64,
  buildPlaylist,
  createFakeSession,
  createFakeRepo,
  waitFor,
} from '../__mock__/prefetch-window-helpers';

beforeEach(() => {
  resetTestHarness();
});

// ---------------------------------------------------------------------------
// UC-PrefetchHlsAsset — Test Surface
// ---------------------------------------------------------------------------
describe('UC-PrefetchHlsAsset — Test Surface (TASK-012)', () => {
  const PLAYLIST_URL = 'https://cdn.example.com/stream/index.m3u8';

  it('TS-INV-01: HLS prefetch fetches exactly the first N segments — segments 4-10 are never requested', async () => {
    const session = createFakeSession();
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(10)),
    }));
    const repo = createFakeRepo();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 3,
    });

    const result = await window.prefetchHlsAsset(PLAYLIST_URL, 3);

    expect(result.status).toBe('settled');
    expect(result.segmentsIngested).toBe(3);
    expect(repo.writeTemp).toHaveBeenCalledTimes(3);
    const fetchedUrls = repo.writeTemp.mock.calls.map(([url]) => url);
    expect(fetchedUrls).toEqual([
      'https://cdn.example.com/stream/seg0.ts',
      'https://cdn.example.com/stream/seg1.ts',
      'https://cdn.example.com/stream/seg2.ts',
    ]);
    expect(fetchedUrls).not.toEqual(
      expect.arrayContaining(['https://cdn.example.com/stream/seg3.ts'])
    );
  });

  describe('isBusy() playback-priority gate', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('TS-INV-02: no new download starts while isBusy() stays true; one starts once it flips false', async () => {
      const session = createFakeSession();
      session.isBusy.mockReturnValue(true);
      session.dataTask.mockImplementation(async () => ({
        data: b64(buildPlaylist(1)),
      }));
      const repo = createFakeRepo();
      const window = new PrefetchWindow(session, {
        cacheFileRepo: repo,
        segmentCount: 1,
      });

      window.setActiveWindow([PLAYLIST_URL], 0, {});

      await jest.advanceTimersByTimeAsync(0);
      expect(session.dataTask).not.toHaveBeenCalled();

      session.isBusy.mockReturnValue(false);
      await jest.advanceTimersByTimeAsync(500);

      expect(session.dataTask).toHaveBeenCalled();
    });
  });

  it('TS-ERR-PREFETCH_CANCELLED: an item cancelled (window exit) mid-segment-fetch stops after the in-flight segment settles, without starting the next one or throwing', async () => {
    const session = createFakeSession();
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(5)),
    }));
    const repo = createFakeRepo();
    let writeTempCalls = 0;
    let releaseSecondSegment: () => void = () => {};
    repo.writeTemp.mockImplementation(async (_url: string, key: string) => {
      writeTempCalls++;
      if (writeTempCalls === 2) {
        await new Promise<void>((resolve) => {
          releaseSecondSegment = resolve;
        });
      }
      return { tempPath: `/mock/tmp/${key}.part`, contentLength: 10 };
    });

    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 5,
    });

    window.setActiveWindow([PLAYLIST_URL], 0, {});
    await waitFor(() => writeTempCalls === 2);

    // the item leaves the window WHILE its 2nd segment is still in flight
    expect(() => window.setActiveWindow([], 0, {})).not.toThrow();
    expect(session.cancelTask).toHaveBeenCalledWith(PLAYLIST_URL);
    expect(window.getQueuedUrls()).not.toContain(PLAYLIST_URL);

    releaseSecondSegment();
    await waitFor(() => writeTempCalls >= 2, 200);
    // give the drain loop's continuation a few more microtask hops to decide
    // whether to (incorrectly) start segment 3
    await waitFor(() => false, 20).catch(() => {});

    // exactly 2 segments were fetched (0 and 1) — the in-flight one settled,
    // the next one never started; no throw surfaced anywhere in this test.
    expect(writeTempCalls).toBe(2);
  });

  it('TS-REQ-segmentCount-boundary: segmentCount 0 ingests the playlist only; an oversized count ingests all available segments without an out-of-range error', async () => {
    const session = createFakeSession();
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(2)),
    }));

    const repoZero = createFakeRepo();
    const windowZero = new PrefetchWindow(session, {
      cacheFileRepo: repoZero,
    });
    const zeroResult = await windowZero.prefetchHlsAsset(PLAYLIST_URL, 0);
    expect(zeroResult.status).toBe('settled');
    expect(zeroResult.segmentsIngested).toBe(0);
    expect(repoZero.writeTemp).not.toHaveBeenCalled();

    const repoBig = createFakeRepo();
    const windowBig = new PrefetchWindow(session, { cacheFileRepo: repoBig });
    const bigResult = await windowBig.prefetchHlsAsset(PLAYLIST_URL, 999);
    expect(bigResult.status).toBe('settled');
    expect(bigResult.segmentsIngested).toBe(2);
    expect(repoBig.writeTemp).toHaveBeenCalledTimes(2);
  });

  it('TS-NOGO-01: at most one download is in flight from the prefetch runner at any time', async () => {
    const session = createFakeSession();
    session.dataTask.mockImplementation(async () => ({
      data: b64(buildPlaylist(1)),
    }));
    let inFlight = 0;
    let maxInFlight = 0;
    const repo = createFakeRepo();
    repo.writeTemp.mockImplementation(async (_url: string, key: string) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      await Promise.resolve();
      inFlight--;
      return { tempPath: `/mock/tmp/${key}.part`, contentLength: 10 };
    });

    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 1,
    });
    const urls = Array.from(
      { length: 5 },
      (_, i) => `https://cdn.example.com/stream${i}/index.m3u8`
    );
    window.setActiveWindow(urls, 2, { ahead: 2, behind: 2 });

    await waitFor(() => repo.writeTemp.mock.calls.length >= 5, 500);

    expect(repo.writeTemp).toHaveBeenCalledTimes(5);
    expect(maxInFlight).toBeLessThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// TASK-018 — R8 combined regression
// ---------------------------------------------------------------------------
describe('R8 combined regression: playback priority + cancel-on-exit', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('the queue neither starts a new download while busy NOR keeps downloading the item that left the window', async () => {
    const session = createFakeSession();
    session.isBusy.mockReturnValue(true);
    session.dataTask.mockImplementation(async () => ({
      data: Buffer.from(buildPlaylist(1), 'utf8').toString('base64'),
    }));
    const repo = createFakeRepo();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: repo,
      segmentCount: 1,
    });

    const hlsUrl = 'https://cdn.example.com/a/index.m3u8';
    const mediaUrl = 'https://cdn.example.com/b.mp4';
    window.setActiveWindow([hlsUrl, mediaUrl], 0, { ahead: 1, behind: 0 });

    await jest.advanceTimersByTimeAsync(0);
    expect(session.dataTask).not.toHaveBeenCalled(); // busy — nothing started

    // the feed scrolls: the HLS item (still stalled on isBusy()) leaves the window
    window.setActiveWindow([mediaUrl], 0, { ahead: 0, behind: 0 });
    expect(session.cancelTask).toHaveBeenCalledWith(hlsUrl);
    expect(window.getQueuedUrls()).not.toContain(hlsUrl);

    session.isBusy.mockReturnValue(false);
    await jest.advanceTimersByTimeAsync(1000);

    // the cancelled item never starts downloading even after isBusy() clears
    expect(session.dataTask).not.toHaveBeenCalled();
  });
});

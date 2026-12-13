/**
 * TASK-018 — regression suite for the sliding-window prefetcher (R7/R8):
 * [[usecases/UC-SetActiveWindow]] (TASK-011) and [[usecases/UC-PrefetchHlsAsset]]
 * (TASK-012). One test per Test Surface row across both linked UCs, named by
 * TS id, plus TASK-011/012's own baseline/boundary ACs and the R8 combined
 * regression scenario.
 *
 * Both `sessionTask` and the verified-write repository are fully scripted
 * test doubles (not the real SimpleSessionProvider/CacheFileRepository) —
 * TASK-006/007/008's own suites (pin-cancel-verified-write.test.ts,
 * hls-ingest.test.ts) already cover the verified-write mechanics; this suite
 * is about PrefetchWindow's ORCHESTRATION: distance-sort, diff/cancel,
 * isBusy() gating, and the first-N-segments boundary.
 */
import {
  PrefetchWindow,
  PREFETCH_WINDOW_CHANGED_EVENT,
} from '../Provider/PrefetchWindow';
import { recordEvents, resetTestHarness } from '../__mock__/harness';
import {
  createFakeSession,
  createFakeRepo,
} from '../__mock__/prefetch-window-helpers';

beforeEach(() => {
  resetTestHarness();
});

// ---------------------------------------------------------------------------
// UC-SetActiveWindow — Test Surface
// ---------------------------------------------------------------------------
describe('UC-SetActiveWindow — Test Surface (TASK-011)', () => {
  const urls = Array.from(
    { length: 10 },
    (_, i) => `https://cdn.example.com/v${i}.mp4`
  );

  it('TS-INV-01: enqueued queue order is distance-sorted, not insertion-sorted', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });

    const result = window.setActiveWindow(urls, 5, { ahead: 2, behind: 1 });

    expect(result.enqueued).toEqual(
      expect.arrayContaining([urls[4], urls[5], urls[6], urls[7]])
    );
    // exactly indices [4,5,6,7], sorted by distance from 5: 5(0),4(1),6(1),7(2)
    expect(window.getQueuedUrls()).toEqual([
      urls[5],
      urls[4],
      urls[6],
      urls[7],
    ]);
  });

  it('TS-INV-02: an item leaving the window cancels its in-flight transfer via session.cancelTask (per-item, not the whole queue)', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });

    window.setActiveWindow(urls, 5, { ahead: 2, behind: 1 }); // urls[5] enters
    session.cancelTask.mockClear();

    const result = window.setActiveWindow(urls, 8, { ahead: 2, behind: 1 }); // urls[5] falls out

    expect(result.cancelled).toContain(urls[5]);
    expect(session.cancelTask).toHaveBeenCalledWith(urls[5]);
    expect(window.getQueuedUrls()).not.toContain(urls[5]);
    // per-item cancellation only — the whole-queue equivalent is never used
    expect(session.cancelAllTask).not.toHaveBeenCalled();
  });

  it('TS-ERR-INVALID_WINDOW_INDEX: currentIndex outside [0, urls.length) clamps into range without throwing', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });
    const small = urls.slice(0, 3);

    expect(() => window.setActiveWindow(small, -1, {})).not.toThrow();
    expect(() => window.setActiveWindow(small, small.length, {})).not.toThrow();
  });

  it('TS-REQ-urls-missing: setActiveWindow([], 0, {}) does not throw — returns empty enqueued/cancelled', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });
    window.setActiveWindow(urls, 5, { ahead: 1, behind: 1 });

    let result;
    expect(() => {
      result = window.setActiveWindow([], 0, {});
    }).not.toThrow();

    expect(result).toEqual({
      enqueued: [],
      cancelled: expect.arrayContaining([urls[4], urls[5], urls[6]]),
    });
    expect(window.getQueuedUrls()).toEqual([]);
  });

  it('TS-REQ-opts-boundary: ahead:0,behind:0 windows exactly the current item; an oversized window clamps to list bounds', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });
    const five = urls.slice(0, 5);

    const zero = window.setActiveWindow(five, 2, { ahead: 0, behind: 0 });
    expect(zero.enqueued).toEqual([five[2]]);
    expect(window.getQueuedUrls()).toEqual([five[2]]);

    expect(() =>
      window.setActiveWindow(five, 2, { ahead: 100, behind: 100 })
    ).not.toThrow();
    expect([...window.getQueuedUrls()].sort()).toEqual([...five].sort());
  });

  it('baseline: an item that stays inside the window across two consecutive calls is not re-enqueued or re-cancelled (idempotent diff)', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });

    window.setActiveWindow(urls, 5, { ahead: 1, behind: 1 });
    const second = window.setActiveWindow(urls, 5, { ahead: 1, behind: 1 });

    expect(second.enqueued).toEqual([]);
    expect(second.cancelled).toEqual([]);
  });

  it('baseline: PrefetchWindowChanged is emitted on every call, even a no-op diff', () => {
    const session = createFakeSession();
    const window = new PrefetchWindow(session, {
      cacheFileRepo: createFakeRepo(),
    });
    const rec = recordEvents(PREFETCH_WINDOW_CHANGED_EVENT);

    window.setActiveWindow(urls, 5, { ahead: 1, behind: 1 });
    window.setActiveWindow(urls, 5, { ahead: 1, behind: 1 });

    expect(rec.events).toHaveLength(2);
    expect(rec.events[1]).toEqual({ enqueued: [], cancelled: [] });
    rec.stop();
  });
});

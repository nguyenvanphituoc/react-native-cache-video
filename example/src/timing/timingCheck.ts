// N9 timing check (UC-06): a pure helper — fetch the proxied address, record
// ms to first byte and total ms, and read hit/miss from the cache status
// event for that request (N10). Uses only injected collaborators, so the
// library's public API is the only thing the example app relies on (INV-02).

export type TimingResult = {
  firstByteMs: number;
  totalMs: number;
  cache: 'hit' | 'miss';
};

export type TimingOutcome =
  | { ok: true; result: TimingResult }
  | { ok: false; error: 'TIMING_FAILED'; message: string };

type StatusEvent = { key: string; status: string };

export type TimingDeps = {
  fetchFn: (url: string) => Promise<{
    ok: boolean;
    status: number;
    arrayBuffer: () => Promise<ArrayBuffer>;
  }>;
  now: () => number;
  // registers a listener for RNCV_CACHE_STATUS; returns the unsubscribe
  onCacheStatus: (listener: (event: StatusEvent) => void) => () => void;
};

function failed(message: string): TimingOutcome {
  return { ok: false, error: 'TIMING_FAILED', message };
}

export async function runTimingCheck(
  proxiedUrl: string,
  deps: TimingDeps
): Promise<TimingOutcome> {
  let lastStatus: string | undefined;
  const unsubscribe = deps.onCacheStatus((event) => {
    lastStatus = event.status;
  });
  try {
    const start = deps.now();
    const response = await deps.fetchFn(proxiedUrl);
    const firstByteMs = deps.now() - start;
    if (!response.ok) {
      return failed(`request failed with status ${response.status}`);
    }
    await response.arrayBuffer();
    const totalMs = deps.now() - start;
    // only a status event seen for this request counts as a measured hit;
    // anything else is reported as a miss (a miss emits MISS or no event)
    const cache = lastStatus === 'HIT' ? 'hit' : 'miss';
    return { ok: true, result: { firstByteMs, totalMs, cache } };
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'request failed');
  } finally {
    unsubscribe();
  }
}

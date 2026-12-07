// N9 timing check (UC-06): a pure helper — fetch the proxied address, record
// ms to first byte (response headers) and total ms, and read hit/miss from the cache status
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
  // registry key of the asset being timed; events for other keys are ignored
  cacheKey: string;
  // must resolve when the response headers arrive, not after the body
  fetchFn: (url: string) => Promise<{
    ok: boolean;
    status: number;
    arrayBuffer: () => Promise<ArrayBuffer>;
  }>;
  now: () => number;
  // registers a listener for RNCV_CACHE_STATUS; returns the unsubscribe
  onCacheStatus: (listener: (event: StatusEvent) => void) => () => void;
};

// React Native's `fetch` resolves only once the whole body has arrived, so it
// cannot time the first byte. XMLHttpRequest reports the headers on their own.
export function fetchOnHeaders(
  url: string,
  createRequest: () => XMLHttpRequest = () => new XMLHttpRequest()
): ReturnType<TimingDeps['fetchFn']> {
  return new Promise((resolve, reject) => {
    const xhr = createRequest();
    let finish: (body: ArrayBuffer) => void;
    let abort: (error: Error) => void;
    const body = new Promise<ArrayBuffer>((res, rej) => {
      finish = res;
      abort = rej;
    });
    // a failure before the headers is reported by `reject` below
    body.catch(() => {});
    const fail = () => {
      const error = new Error('request failed');
      reject(error);
      abort(error);
    };
    xhr.onreadystatechange = () => {
      // status 0 is a transport failure, reported by onerror
      if (xhr.readyState === 2 && xhr.status !== 0) {
        resolve({
          ok: xhr.status >= 200 && xhr.status < 300,
          status: xhr.status,
          arrayBuffer: () => body,
        });
      }
    };
    xhr.onload = () => finish(new ArrayBuffer(0));
    xhr.onerror = fail;
    xhr.onabort = fail;
    xhr.ontimeout = fail;
    xhr.open('GET', url);
    xhr.send();
  });
}

function failed(message: string): TimingOutcome {
  return { ok: false, error: 'TIMING_FAILED', message };
}

export async function runTimingCheck(
  proxiedUrl: string,
  deps: TimingDeps
): Promise<TimingOutcome> {
  let lastStatus: string | undefined;
  const unsubscribe = deps.onCacheStatus((event) => {
    if (event.key === deps.cacheKey) {
      lastStatus = event.status;
    }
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
    // only a status event seen for this asset counts as a measured hit;
    // anything else is reported as a miss (a miss emits MISS or no event)
    const cache = lastStatus === 'HIT' ? 'hit' : 'miss';
    return { ok: true, result: { firstByteMs, totalMs, cache } };
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'request failed');
  } finally {
    unsubscribe();
  }
}

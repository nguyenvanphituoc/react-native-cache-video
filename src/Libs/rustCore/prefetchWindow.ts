// What the app wants prefetched, and what the running core was told of it. The
// prefetch lives in the caching server, so a new server knows nothing: the
// window is kept here and sent again, and so is every pre-cache address the core
// may not be done with.
import { CacheVideoHttpProxy } from '../nativeProxy';
import { nativeAnswer, refusal } from './native';

export interface CorePrefetch {
  /** The window, the address nearest to the one on screen first. */
  window: string[];
  /** Segments of each video, when a call named a number. */
  segmentCount?: number;
  /** What the running server was last told; undefined: tell it again. */
  sent?: string;
  /** Pre-cache addresses not known to be done, each with the number of the
   * call that gave it last. */
  added: Map<string, number>;
  calls: number;
}

export const newCorePrefetch = (): CorePrefetch => ({
  window: [],
  added: new Map(),
  calls: 0,
});

export const isWebAddress = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value);

/** The addresses from `behind` before `currentIndex` to `ahead` after it, the
 * nearest first and each once; an index outside the list is moved into it. */
export function nearestFirst(
  urls: unknown,
  currentIndex: number,
  ahead: number = 2,
  behind: number = 1
): string[] {
  if (!Array.isArray(urls) || urls.length === 0) {
    return [];
  }
  const last = urls.length - 1;
  const at = Math.min(
    Math.max(Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : 0, 0),
    last
  );
  const indexes: number[] = [];
  for (let i = Math.max(0, at - behind); i <= Math.min(last, at + ahead); i++) {
    indexes.push(i);
  }
  // a stable sort: at the same distance the one before comes first
  indexes.sort((a, b) => Math.abs(a - at) - Math.abs(b - at));
  const addresses = indexes
    .map((i) => urls[i] as unknown)
    .filter((url): url is string => typeof url === 'string' && url.length > 0);
  return [...new Set(addresses)];
}

async function accepted(send: () => Promise<string>): Promise<void> {
  const answer = await nativeAnswer(send);
  if (answer.code !== 0) {
    throw refusal(answer);
  }
}

/** Tells the running server the window, unless it has it already. */
export async function sendWindow(prefetch: CorePrefetch): Promise<void> {
  const { window, segmentCount } = prefetch;
  const signature = JSON.stringify([window, segmentCount]);
  if (prefetch.sent === signature) {
    return;
  }
  prefetch.sent = signature;
  // neither waits for the other: the bridge keeps the order of the calls
  const counted =
    segmentCount === undefined
      ? undefined
      : accepted(() =>
          CacheVideoHttpProxy.rustPrefetchSegmentCount(String(segmentCount))
        );
  const windowed = accepted(() =>
    CacheVideoHttpProxy.rustPrefetchWindow(JSON.stringify(window))
  );
  try {
    await Promise.all([counted, windowed]);
  } catch (error) {
    prefetch.sent = undefined;
    throw error;
  }
}

/** Whether nothing waits and nothing downloads; `false` when the core cannot
 * say. Never rejects. */
export async function prefetchIdle(): Promise<boolean> {
  try {
    const answer = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustPrefetchStatus()
    );
    return answer.code === 0 && answer.queued === 0 && answer.active === 0;
  } catch (error) {
    return false;
  }
}

/** Downloads `addresses` too, the window unchanged. */
export async function sendAdds(addresses: string[]): Promise<void> {
  if (addresses.length === 0) {
    return;
  }
  await accepted(() =>
    CacheVideoHttpProxy.rustPrefetchAdd(JSON.stringify(addresses))
  );
}

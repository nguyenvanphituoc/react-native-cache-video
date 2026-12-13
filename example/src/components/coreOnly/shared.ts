// `scripts/origin/server.mjs` on the development machine.
export const ORIGIN = 'http://127.0.0.1:8899';
// the cache holds this many videos
export const MAX_VIDEOS = 2;
// the core waits this long for the policy
export const EVICTION_TIMEOUT_MS = 2000;
// the JavaScript thread is kept busy this long, longer than the timeout
export const BUSY_MS = 6000;

export type CoreOnlyRun = {
  step: 'main' | 'verify' | 'roundtrip' | 'perf';
  /** perf only: the engine that serves, the core or the JavaScript proxy */
  engine: 'core' | 'js';
  removed: boolean;
  busy: boolean;
};

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function waitFor(
  done: () => boolean,
  ms = 30000
): Promise<boolean> {
  const limit = Date.now() + ms;
  while (!done() && Date.now() < limit) {
    await sleep(100);
  }
  return done();
}

// A proxy address of the Rust core carries its secret, which no log may hold.
export const withoutSecret = (value: string | number) =>
  String(value).replace(/(__rncv_secret=)[0-9a-f]+/g, '$1hidden');

export async function report(values: Record<string, string | number>) {
  const query = Object.entries(values)
    .map(
      ([name, value]) => `${name}=${encodeURIComponent(withoutSecret(value))}`
    )
    .join('&');
  await fetch(`${ORIGIN}/rncv/report?${query}`).catch(() => {});
}

// `explainKey` and `dump` spell a key the same way.
export const isKey = (owner: string, key: string) => owner === key;

// The N40 loop: nothing in it yields until the time is up.
export function blockJavaScript(ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // busy
  }
}

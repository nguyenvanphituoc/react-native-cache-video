import { CacheVideoHttpProxy } from '../nativeProxy';
import { coreError, fromNative } from './errors';
import { nativeAnswer, refusal } from './native';
import type { ParsedCoreConfig } from './config';

// The query parameters of a signed address the server leaves out of its names.
const SERVE_DENYLIST = [
  'Expires',
  'Signature',
  'Key-Pair-Id',
  'Policy',
  'token',
];

// 128 bits as hex, what the core makes.
const isSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

let cacheDir: string | undefined;

/** Where the cache is kept: the folder every version of this library used, so
 * a cache written by an earlier one is found. The core creates it. */
export function cacheDirectory(): string {
  if (cacheDir === undefined) {
    const { cache } = JSON.parse(CacheVideoHttpProxy.fsDirs());
    cacheDir = `${cache.replace(/\/$/, '')}/react-native-cache-video/`;
  }
  return cacheDir;
}

/** Resolves with the bound port and the secret every request to it must
 * carry; rejects when the core cannot start or gives no secret. */
export async function startRustCore(
  port: number,
  cacheFolder: string
): Promise<{ port: number; secret: string }> {
  // inside an async function: a binary without the method rejects too
  const bound = await CacheVideoHttpProxy.rustServe(
    port,
    cacheFolder,
    SERVE_DENYLIST.map((name) => `${name}\n`).join('')
  );
  const secret: unknown = await CacheVideoHttpProxy.rustSecret();
  if (!isSecret(secret)) {
    // the value is not quoted: it must not reach a log
    throw new Error('the Rust core gave no secret');
  }
  return { port: bound, secret };
}

export function stopRustCore(): void {
  CacheVideoHttpProxy.rustStop();
}

/** Loads the core. Rejects CORE_MISSING (not in the build, or no method for
 * it) or CORE_INIT_FAILED (there, and its start-up failed); never starts it
 * silently as anything else. */
export async function probeRustCore(): Promise<void> {
  try {
    const ready: unknown = await CacheVideoHttpProxy.rustInit();
    if (ready !== true) {
      throw coreError('CORE_INIT_FAILED', 'the Rust core did not start');
    }
  } catch (error) {
    const failure = fromNative(error);
    if (
      failure.code === 'CORE_INIT_FAILED' ||
      failure.code === 'CORE_MISSING'
    ) {
      throw failure;
    }
    throw coreError(
      'CORE_MISSING',
      `the Rust core is not available: ${failure.message}`
    );
  }
}

// The core's signing list is process-wide: once a configuration named one, a
// later one without it puts the default back.
let signingParamsSent = false;

/**
 * Sends what the core takes from the configuration. `serving`: a caching
 * server runs (prefetch lives in it); `indexing`: the index runs (the eviction
 * request lives in it). The core's refusal of a value the guards allowed is
 * thrown with its field.
 */
export async function sendCoreConfig(
  config: ParsedCoreConfig,
  scope: { serving: boolean; indexing: boolean }
): Promise<void> {
  const { level, ringSize, evictionTimeoutMs } = config.logging;
  const logged = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustLogConfigure(level, ringSize)
  );
  if (logged.code !== 0) {
    throw refusal(logged);
  }
  const ruled = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustKeyRules(JSON.stringify(config.keyRules))
  );
  if (ruled.code !== 0) {
    throw refusal(ruled);
  }
  const headed = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustOriginHeaders(JSON.stringify(config.originHeaders))
  );
  if (headed.code !== 0) {
    throw refusal(headed);
  }
  const allowed = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustAllowPrivateHosts(
      JSON.stringify(config.allowPrivateHosts)
    )
  );
  if (allowed.code !== 0) {
    throw refusal(allowed);
  }
  if (config.signingParams !== undefined || signingParamsSent) {
    const signed = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustSigningParams(
        JSON.stringify(config.signingParams ?? [])
      )
    );
    if (signed.code !== 0) {
      throw refusal(signed);
    }
    signingParamsSent = true;
  }
  if (scope.serving) {
    const { window, concurrency, runInBackground, segmentCount } =
      config.prefetch;
    const fetched = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustPrefetchConfigure(
        window,
        concurrency,
        runInBackground
      )
    );
    if (fetched.code !== 0) {
      throw refusal(fetched);
    }
    if (segmentCount !== undefined) {
      const counted = await nativeAnswer(() =>
        CacheVideoHttpProxy.rustPrefetchSegmentCount(String(segmentCount))
      );
      if (counted.code !== 0) {
        throw refusal(counted);
      }
    }
  }
  if (scope.indexing) {
    // the list lives with the index and replaces the one before
    const protectedKeys = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustEvictionProtect(
        JSON.stringify(config.cache.protect ?? [])
      )
    );
    if (protectedKeys.code !== 0) {
      throw refusal(protectedKeys);
    }
    if (config.cache.chooseVictims) {
      const started = await nativeAnswer(() =>
        CacheVideoHttpProxy.rustEvictionStart(evictionTimeoutMs)
      );
      if (started.code !== 0) {
        throw refusal(started);
      }
    } else {
      try {
        CacheVideoHttpProxy.rustEvictionStop();
      } catch (error) {
        // an old binary has no developer policy to stop
      }
    }
  }
}

/** Tells the core whether the app is in the background: with
 * `prefetch.runInBackground` off, downloads pause at the end of the file they
 * are on, and go on when the app is back. The option has no effect while the
 * provider stops the server in the background. */
export async function sendAppStateToCore(background: boolean): Promise<void> {
  const answer = await nativeAnswer(() =>
    CacheVideoHttpProxy.rustPrefetchAppState(background)
  );
  if (answer.code !== 0) {
    throw refusal(answer);
  }
}

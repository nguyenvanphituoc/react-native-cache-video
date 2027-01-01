/* eslint-env jest, node */
/** The caching server: start, serve, secret, poll, cancel, totals. */

const s = require('./state');

// As rust/src/controller/bridge/cache.rs and view/dto: the refusals of an
// address, in the core's order, and the key and file of a video.
function videoOf(address, stoppedToo) {
  if (!/^https?:\/\//i.test(address)) {
    return { refusal: { code: -10, error: 'no-key' } };
  }
  const base = address.split(/[?#]/)[0];
  const extension = /\.(m3u8|mp4|m4v|mov|webm|avi|wmv)$/i.exec(base)?.[1];
  if (!extension) {
    return {
      refusal: { code: -12, error: 'unsupported', reason: 'not a video' },
    };
  }
  if (!s.rustPort && !stoppedToo) {
    return { refusal: { code: -2, error: 'no-server' } };
  }
  let hash = 0;
  for (const char of base) {
    hash = (hash * 31 + char.charCodeAt(0)) % 4294967296;
  }
  const key = `${hash.toString(16)}.${extension}`;
  const file = `react-native-cache-video-${key}`;
  return { key, file, path: `${s.rustCacheFolder}${file}` };
}

// A prefetch call: a JSON array of strings, refused without a caching server.
function prefetchCall(name, text, take) {
  if (typeof text !== 'string') {
    return s.rustBadCall(name, [text]);
  }
  if (!s.rustPort) {
    return s.rustAnswer({ code: -2, error: 'no-server' });
  }
  if (s.rustPrefetchRefused) {
    return s.rustAnswer({ code: -11, error: 'no-cache' });
  }
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    list = null;
  }
  if (!Array.isArray(list) || !list.every((a) => typeof a === 'string')) {
    return s.rustAnswer({ code: -1, error: 'bad-argument' });
  }
  return s.rustAnswer({ code: 0, accepted: take(list) });
}

const methods = {
  // --- a video by its address, and the hooks' prefetch ----------------------
  rustLookup: jest.fn((address) => {
    if (typeof address !== 'string') {
      return s.rustBadCall('rustLookup', [address]);
    }
    // a stopped server's files are still looked up
    const video = videoOf(address, s.rustServed);
    if (video.refusal) {
      return s.rustAnswer(video.refusal);
    }
    const bytes = s.rustCached.get(address);
    return s.rustAnswer(
      bytes === undefined
        ? { code: 0, key: video.key, cached: false }
        : { code: 0, key: video.key, cached: true, path: video.path, bytes }
    );
  }),

  rustRemoveUrl: jest.fn((address) => {
    if (typeof address !== 'string') {
      return s.rustBadCall('rustRemoveUrl', [address]);
    }
    const video = videoOf(address);
    if (video.refusal) {
      return s.rustAnswer(video.refusal);
    }
    const removed = s.rustCached.delete(address) ? [video.file] : [];
    return s.rustAnswer({ code: 0, key: video.key, removed });
  }),

  rustPrefetchWindow: jest.fn((addresses) =>
    prefetchCall('rustPrefetchWindow', addresses, (list) => {
      s.rustWindow = list.slice(0, s.rustPrefetchSettings.window);
      if (!list.length) {
        s.rustAdded = [];
      }
      return s.rustWindow.length;
    })
  ),

  rustPrefetchAdd: jest.fn((addresses) =>
    prefetchCall('rustPrefetchAdd', addresses, (list) => {
      s.rustAdded.push(...list);
      return new Set(list).size;
    })
  ),

  rustPrefetchSegmentCount: jest.fn((count) => {
    if (typeof count !== 'string') {
      return s.rustBadCall('rustPrefetchSegmentCount', [count]);
    }
    if (!/^\d+$/.test(count)) {
      return s.rustAnswer({
        code: -1,
        error: 'bad-argument',
        field: 'prefetch.segmentCount',
      });
    }
    return s.rustAnswer(
      s.rustPort ? { code: 0 } : { code: -2, error: 'no-server' }
    );
  }),

  rustSigningParams: jest.fn((params) => {
    if (typeof params !== 'string') {
      return s.rustBadCall('rustSigningParams', [params]);
    }
    const names = JSON.parse(params);
    return s.rustAnswer(
      names.some((name) => !name || /[\r\n]/.test(name))
        ? { code: -7, error: 'bad-config', field: 'signingParams' }
        : { code: 0, params: names.length || 5 }
    );
  }),

  rustAllowPrivateHosts: jest.fn((hosts) => {
    if (typeof hosts !== 'string') {
      return s.rustBadCall('rustAllowPrivateHosts', [hosts]);
    }
    const names = JSON.parse(hosts);
    const at = names.findIndex((name) => /[*/:]/.test(name));
    return s.rustAnswer(
      at < 0
        ? { code: 0, hosts: names.length }
        : {
            code: -7,
            error: 'bad-config',
            field: `origin.allowPrivateHosts[${at}]`,
          }
    );
  }),

  /** A video the core holds whole: a lookup of `address` finds it. */
  __setRustCached(address, bytes = 1) {
    s.rustCached.set(address, bytes);
  },
  __forgetRustCached(address) {
    s.rustCached.delete(address);
  },
  /** The core takes no prefetch from now on. */
  __setRustPrefetchRefused(refused = true) {
    s.rustPrefetchRefused = refused;
  },
  // Mirrors the native contract: resolves the bound port (any free one for 0)
  // and rejects RUST_START_FAILED for a value that is not a port, and for every
  // call after __setRustCoreMissing() (an app built without the core).
  rustStart: jest.fn((port) => s.rustStartResult(port)),

  // As rustStart; the real core also refuses a cache folder that is not an
  // absolute path, and reads one parameter name per ended line.
  rustServe: jest.fn((port, cacheFolder, denylist) => {
    const violations = s.violations;
    if (typeof cacheFolder !== 'string' || !cacheFolder) {
      violations.push(`cacheFolder is ${String(cacheFolder)}`);
    }
    if (typeof denylist !== 'string' || /[^\n]$/.test(denylist)) {
      violations.push(`denylist is not ended lines: ${String(denylist)}`);
    }
    const result = s.rustStartResult(port);
    result.then(
      (bound) => {
        s.rustPort = bound;
        s.rustServed = true;
        s.rustCacheFolder = cacheFolder;
        s.rustWindow = null;
        s.rustAdded = [];
        // as the core: a restart goes back to the default prefetch settings
        s.rustPrefetchSettings = {
          window: 3,
          concurrency: 1,
          background: true,
        };
      },
      () => {}
    );
    return result;
  }),

  // As the core: 32 hex characters, other ones after each start. Rejects in an
  // app built without the core.
  rustSecret: jest.fn(() => {
    if (s.rustCoreMissing) {
      return s.rustRejection(
        'the Rust core is not in this build',
        'RUST_CALL_FAILED'
      );
    }
    if (s.rustSecretBehavior.kind === 'reject') {
      return s.rustRejection(s.rustSecretBehavior.value, 'RUST_CALL_FAILED');
    }
    if (s.rustSecretBehavior.kind === 'resolve') {
      return Promise.resolve(s.rustSecretBehavior.value);
    }
    const start = methods.rustServe.mock.calls.length;
    return Promise.resolve(start.toString(16).padStart(32, '0'));
  }),

  rustStop: jest.fn(() => {
    s.rustPort = 0;
  }),

  // As the core: each report and busy name is given once, then forgotten
  // (busy stays until the next __setRustReports).
  rustPoll: jest.fn(() => {
    if (s.rustCoreMissing) {
      return s.rustRejection('the Rust core is not in this build', 'RUST_CALL');
    }
    const reports = s.rustReports;
    s.rustReports = [];
    const extras = s.rustPollExtras ?? {};
    if (!s.rustPollExtrasRepeat) {
      s.rustPollExtras = null;
    }
    return Promise.resolve(
      JSON.stringify({ port: s.rustPort, busy: s.rustBusy, reports, ...extras })
    );
  }),

  // As the core: what was not yet taken of a cancelled video is dropped.
  rustCancel: jest.fn((playlistFile, listed) => {
    const violations = s.violations;
    if (typeof playlistFile !== 'string' || typeof listed !== 'boolean') {
      violations.push(`rustCancel(${playlistFile}, ${listed})`);
    }
    s.rustReports = s.rustReports.filter(
      (report) =>
        playlistFile !== '' && (report.owner || report.file) !== playlistFile
    );
    if (s.rustCancelBehavior.kind === 'reject') {
      return s.rustRejection(s.rustCancelBehavior.value, 'RUST_CALL_FAILED');
    }
    return Promise.resolve(JSON.stringify(s.rustCancelBehavior.value));
  }),

  rustSaveTotals: jest.fn((cacheFolder, totals) => {
    const violations = s.violations;
    if (!cacheFolder || !/^(\d+\t[^\t\n/]+\n)+$/.test(totals)) {
      violations.push(`rustSaveTotals: ${String(totals)}`);
    }
  }),
};

module.exports = methods;

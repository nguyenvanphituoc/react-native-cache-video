/* eslint-env jest, node */
/**
 * Controllable mock for the CacheVideoHttpProxy native module (TASK-001).
 *
 * Installed as NativeModules.CacheVideoHttpProxy in jest.setup.js BEFORE any
 * test imports src/Libs/httpProxy.ts (which captures the module at import
 * time). `start` resolution/rejection is scriptable per test via the knobs.
 */

const defaultStartBehavior = () => ({ kind: 'resolve', value: true });

let startBehavior = defaultStartBehavior();

// downloadToFile (TASK-004): default mirrors a plain 200 with no headers.
const defaultDownloadBehavior = () => ({
  kind: 'resolve',
  value: { status: 200, headers: {}, contentLength: null, contentRange: null },
});

let downloadBehavior = defaultDownloadBehavior();

// requestId -> the Promise executor's `reject`, for in-flight downloadToFile
// calls only (removed once settled, either way).
const pendingDownloads = new Map();

let rustCoreMissing = false;
// The caching server's port, and what it has to report.
let rustPort = 0;
let rustBusy = [];
let rustReports = [];
let rustCancelBehavior = { kind: 'resolve', value: [] };
// The caching server's secret: a new one for each rustServe call.
let rustSecretBehavior = { kind: 'made' };

// The core's cache index, as far as the app can tell. Off by default: a test
// that wants the index calls __enableRustIndex(), and every other test sees a
// core whose index does not start, so the JavaScript registry owns the folder.
let rustIndexEnabled = false;
let rustIndexStart = { kind: 'ok', notices: [] };
let rustIndex = null;
const INDEX_FILE = /^react-native-cache-video-[^/\\\t\n]+$/;

function rustRejection(reason, code) {
  const error = new Error(reason);
  error.code = code;
  const rejection = Promise.reject(error);
  rejection.catch(() => {});
  return rejection;
}

function rustStartResult(port) {
  let reason;
  if (rustCoreMissing) {
    reason = 'the Rust core is not in this build';
  } else if (!Number.isInteger(port) || port < 0 || port > 65535) {
    reason = 'not a port';
  }
  if (reason) {
    return rustRejection(reason, 'RUST_START_FAILED');
  }
  return Promise.resolve(port || 49152);
}

// Deletes what an entry lists, from the stand-in file system; the names.
function rustIndexDelete(entry) {
  const blob = require('./react-native-blob-util');
  const unlink = blob.fs.unlink.getMockImplementation();
  const names = entry ? [...entry.files.keys()] : [];
  names.forEach((name) => unlink(rustIndex.folder + name));
  return names;
}

// The limit of the running index: the oldest video without a mark goes first,
// and `spared` (the one just added) stays.
function rustIndexApplyLimit(spared) {
  if (!rustIndex || rustIndex.policy === 0) {
    return;
  }
  const size = (entry) =>
    [...entry.files.values()].reduce((sum, file) => sum + file.bytes, 0);
  const over = () =>
    rustIndex.policy === 1
      ? rustIndex.entries.size > rustIndex.capacity
      : [...rustIndex.entries.values()].reduce((sum, e) => sum + size(e), 0) >
        rustIndex.capacity;
  while (over()) {
    const victim = [...rustIndex.entries].find(
      ([owner]) => owner !== spared && !rustIndex.using.get(owner)
    );
    if (!victim) {
      return;
    }
    const [owner, entry] = victim;
    const bytes = size(entry);
    rustIndex.entries.delete(owner);
    rustReports = [
      ...rustReports,
      { kind: 'evicted', owner, files: rustIndexDelete(entry), bytes },
    ];
  }
}

const NativeCacheVideoHttpProxyMock = {
  start: jest.fn((_port, _serviceName) => {
    if (startBehavior.kind === 'throw') {
      throw startBehavior.error;
    }
    if (startBehavior.kind === 'reject') {
      const rejection = Promise.reject(startBehavior.error);
      // pre-handled so fire-and-forget callers don't crash the test run
      rejection.catch(() => {});
      return rejection;
    }
    return Promise.resolve(startBehavior.value);
  }),

  stop: jest.fn(),

  // Mirrors the REAL native contract, not just the signature (the BUG-6
  // lesson: a mock that only reproduces the happy path hides the platform's
  // failure modes). Violations are recorded rather than thrown, because the
  // shipped natives are themselves defensive — iOS ignores a malformed
  // headersJson and Android catches it — so throwing here would test a
  // behaviour the platform does not have. Assert on __contractViolations.
  respond: jest.fn((_requestId, code, _type, body, headersJson) => {
    const violations = NativeCacheVideoHttpProxyMock.__contractViolations;

    // Android's Base64.getDecoder().decode() is strict and throws on
    // plain text — every body must be valid base64.
    if (typeof body !== 'string') {
      violations.push(`body is ${typeof body}, expected a base64 string`);
    } else if (body.length > 0 && !/^[A-Za-z0-9+/]*={0,2}$/.test(body)) {
      violations.push(`body is not valid base64: ${body.slice(0, 32)}`);
    }

    // Android does Response.Status.lookup(code), which returns null for a
    // non-standard code and used to hang the request.
    if (typeof code !== 'number' || !Number.isInteger(code)) {
      violations.push(`code is ${String(code)}, expected an integer`);
    }

    // headersJson is optional; when present it must parse to a flat
    // string->string object, which is all both platforms apply.
    if (headersJson !== undefined) {
      if (typeof headersJson !== 'string') {
        violations.push(
          `headersJson is ${typeof headersJson}, expected string`
        );
      } else {
        try {
          const parsed = JSON.parse(headersJson);
          if (
            parsed === null ||
            typeof parsed !== 'object' ||
            Array.isArray(parsed)
          ) {
            violations.push('headersJson did not parse to an object');
          } else {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v !== 'string') {
                violations.push(
                  `header "${k}" is ${typeof v}, expected string`
                );
              }
            }
          }
        } catch (e) {
          violations.push(`headersJson is not valid JSON: ${headersJson}`);
        }
      }
    }
  }),

  /** Contract breaches observed by `respond` since the last __reset(). */
  __contractViolations: [],

  /** Parsed headers of the Nth respond() call, or null if none were sent. */
  __headersOfCall(n = 0) {
    const call = NativeCacheVideoHttpProxyMock.respond.mock.calls[n];
    if (!call || call[4] === undefined) {
      return null;
    }
    return JSON.parse(call[4]);
  },

  /** Decoded (utf8) body of the Nth respond() call. */
  __bodyOfCall(n = 0) {
    const call = NativeCacheVideoHttpProxyMock.respond.mock.calls[n];
    return call ? Buffer.from(call[3], 'base64').toString('utf8') : null;
  },

  // Mirrors the REAL Android native contract (TASK-004): streams to
  // `destPath` and resolves a JSON-ENCODED STRING (same convention as
  // `respond`'s headersJson — see src/NativeCacheVideoHttpProxy.ts). Invalid
  // arguments are recorded as violations rather than thrown (same pattern as
  // `respond`), since the shipped native is itself defensive.
  downloadToFile: jest.fn((url, headersJson, destPath, requestId) => {
    const violations = NativeCacheVideoHttpProxyMock.__contractViolations;

    if (typeof url !== 'string' || url.length === 0) {
      violations.push(`url is ${typeof url}, expected a non-empty string`);
    }
    if (typeof headersJson !== 'string') {
      violations.push(
        `headersJson is ${typeof headersJson}, expected a string`
      );
    } else {
      try {
        const parsed = JSON.parse(headersJson);
        if (
          parsed === null ||
          typeof parsed !== 'object' ||
          Array.isArray(parsed)
        ) {
          violations.push('headersJson did not parse to an object');
        }
      } catch (e) {
        violations.push(`headersJson is not valid JSON: ${headersJson}`);
      }
    }
    if (typeof destPath !== 'string' || destPath.length === 0) {
      violations.push(
        `destPath is ${typeof destPath}, expected a non-empty string`
      );
    }
    if (typeof requestId !== 'string' || requestId.length === 0) {
      violations.push(
        `requestId is ${typeof requestId}, expected a non-empty string`
      );
    }

    if (downloadBehavior.kind === 'reject') {
      const rejection = Promise.reject(downloadBehavior.error);
      rejection.catch(() => {});
      return rejection;
    }

    // Stays genuinely pending across the current synchronous turn so a
    // same-tick __cancelDownload(requestId) can still intercept it (the
    // resolution below is deferred to a microtask) — mirrors the real
    // native's async streaming Call, where cancelDownload races the read.
    const promise = new Promise((resolve, reject) => {
      pendingDownloads.set(requestId, { reject });
      Promise.resolve().then(() => {
        if (!pendingDownloads.has(requestId)) {
          return; // settled early by __cancelDownload
        }
        pendingDownloads.delete(requestId);
        resolve(JSON.stringify(downloadBehavior.value));
      });
    });
    promise.catch(() => {});
    return promise;
  }),

  // Cancels the tracked pending downloadToFile call for `requestId`,
  // rejecting its promise with a cancellation reason. A `requestId` with no
  // tracked in-flight call resolves as a no-op (matches
  // android-download-transport.contract#Method-cancelDownload Error Cases).
  cancelDownload: jest.fn((requestId) => {
    const pending = pendingDownloads.get(requestId);
    if (pending) {
      pendingDownloads.delete(requestId);
      pending.reject(new Error(`Download cancelled: ${requestId}`));
    }
    return Promise.resolve();
  }),

  // Mirrors the native contract: resolves the bound port (any free one for 0)
  // and rejects RUST_START_FAILED for a value that is not a port, and for every
  // call after __setRustCoreMissing() (an app built without the core).
  rustStart: jest.fn((port) => rustStartResult(port)),

  // As rustStart; the real core also refuses a cache folder that is not an
  // absolute path, and reads one parameter name per ended line.
  rustServe: jest.fn((port, cacheFolder, denylist) => {
    const violations = NativeCacheVideoHttpProxyMock.__contractViolations;
    if (typeof cacheFolder !== 'string' || !cacheFolder) {
      violations.push(`cacheFolder is ${String(cacheFolder)}`);
    }
    if (typeof denylist !== 'string' || /[^\n]$/.test(denylist)) {
      violations.push(`denylist is not ended lines: ${String(denylist)}`);
    }
    const result = rustStartResult(port);
    result.then(
      (bound) => {
        rustPort = bound;
      },
      () => {}
    );
    return result;
  }),

  // As the core: 32 hex characters, other ones after each start. Rejects in an
  // app built without the core.
  rustSecret: jest.fn(() => {
    if (rustCoreMissing) {
      return rustRejection(
        'the Rust core is not in this build',
        'RUST_CALL_FAILED'
      );
    }
    if (rustSecretBehavior.kind === 'reject') {
      return rustRejection(rustSecretBehavior.value, 'RUST_CALL_FAILED');
    }
    if (rustSecretBehavior.kind === 'resolve') {
      return Promise.resolve(rustSecretBehavior.value);
    }
    const start = NativeCacheVideoHttpProxyMock.rustServe.mock.calls.length;
    return Promise.resolve(start.toString(16).padStart(32, '0'));
  }),

  rustStop: jest.fn(() => {
    rustPort = 0;
  }),

  // As the core: each report and busy name is given once, then forgotten
  // (busy stays until the next __setRustReports).
  rustPoll: jest.fn(() => {
    if (rustCoreMissing) {
      return rustRejection('the Rust core is not in this build', 'RUST_CALL');
    }
    const reports = rustReports;
    rustReports = [];
    return Promise.resolve(
      JSON.stringify({ port: rustPort, busy: rustBusy, reports })
    );
  }),

  // As the core: what was not yet taken of a cancelled video is dropped.
  rustCancel: jest.fn((playlistFile, listed) => {
    const violations = NativeCacheVideoHttpProxyMock.__contractViolations;
    if (typeof playlistFile !== 'string' || typeof listed !== 'boolean') {
      violations.push(`rustCancel(${playlistFile}, ${listed})`);
    }
    rustReports = rustReports.filter(
      (report) =>
        playlistFile !== '' && (report.owner || report.file) !== playlistFile
    );
    if (rustCancelBehavior.kind === 'reject') {
      return rustRejection(rustCancelBehavior.value, 'RUST_CALL_FAILED');
    }
    return Promise.resolve(JSON.stringify(rustCancelBehavior.value));
  }),

  rustSaveTotals: jest.fn((cacheFolder, totals) => {
    const violations = NativeCacheVideoHttpProxyMock.__contractViolations;
    if (!cacheFolder || !/^(\d+\t[^\t\n/]+\n)+$/.test(totals)) {
      violations.push(`rustSaveTotals: ${String(totals)}`);
    }
  }),

  // --- the cache index: the same calls as rncv_core_index_* -----------------
  // A small stand-in for the core's index: what it lists, the marks, a count
  // or byte limit that evicts the oldest free video (never the one just
  // registered), and the files it deletes. Anything the real core would
  // refuse is recorded in __contractViolations or answered as it answers.
  rustIndexStart: jest.fn((folder, policy, capacity, owned) => {
    const violations = NativeCacheVideoHttpProxyMock.__contractViolations;
    if (
      typeof folder !== 'string' ||
      !folder ||
      typeof policy !== 'number' ||
      typeof capacity !== 'number' ||
      typeof owned !== 'boolean'
    ) {
      violations.push(
        `rustIndexStart(${String(folder)}, ${policy}, ${capacity}, ${owned})`
      );
    }
    if (rustCoreMissing || !rustIndexEnabled) {
      return rustRejection(
        'the Rust core is not in this build',
        'RUST_CALL_FAILED'
      );
    }
    if (rustIndexStart.kind === 'unwritable') {
      rustIndex = null;
      return Promise.resolve('{"code":-5,"error":"unwritable"}');
    }
    rustIndex = null;
    if (!owned) {
      return Promise.resolve('{"code":0,"notices":[]}');
    }
    if (![0, 1, 2].includes(policy)) {
      return Promise.resolve('{"code":-1,"error":"bad-argument"}');
    }
    if (policy !== 0 && !(Number.isSafeInteger(capacity) && capacity >= 1)) {
      return Promise.resolve('{"code":-4,"error":"bad-limit"}');
    }
    rustIndex = {
      folder,
      policy,
      capacity,
      entries: new Map(),
      using: new Map(),
    };
    return Promise.resolve(
      JSON.stringify({ code: 0, notices: rustIndexStart.notices })
    );
  }),

  rustIndexRegister: jest.fn((owner, files) => {
    const violations = NativeCacheVideoHttpProxyMock.__contractViolations;
    if (typeof owner !== 'string' || typeof files !== 'string') {
      violations.push(`rustIndexRegister(${String(owner)}, ${String(files)})`);
    }
    if (!rustIndex) {
      return Promise.resolve(-3);
    }
    const blob = require('./react-native-blob-util');
    let count = 0;
    const entry = rustIndex.entries.get(owner) ?? { files: new Map() };
    files
      .split('\n')
      .filter(Boolean)
      .forEach((line) => {
        const [bytes, total, name] = line.split('\t');
        if (
          !/^\d+$/.test(bytes ?? '') ||
          !(total === '' || /^\d+$/.test(total ?? ''))
        ) {
          violations.push(`rustIndexRegister line: ${line}`);
          return;
        }
        // refused as the core refuses: 0 bytes, a foreign name, no such file
        if (
          Number(bytes) > 0 &&
          INDEX_FILE.test(name ?? '') &&
          !name.includes('..') &&
          blob.__hasFile(rustIndex.folder + name)
        ) {
          entry.files.set(name, {
            bytes: Number(bytes),
            total: total === '' ? undefined : Number(total),
          });
          count += 1;
        }
      });
    if (entry.files.size && !rustIndex.entries.has(owner)) {
      rustIndex.entries.set(owner, entry);
    }
    rustIndexApplyLimit(owner);
    return Promise.resolve(count);
  }),

  rustIndexMark: jest.fn((owner) => {
    if (typeof owner !== 'string') {
      NativeCacheVideoHttpProxyMock.__contractViolations.push(
        `rustIndexMark(${String(owner)})`
      );
    }
    // as the core: a video that is not listed yet can be marked
    if (rustIndex) {
      rustIndex.using.set(owner, (rustIndex.using.get(owner) ?? 0) + 1);
    }
  }),

  rustIndexRelease: jest.fn((owner) => {
    if (typeof owner !== 'string') {
      NativeCacheVideoHttpProxyMock.__contractViolations.push(
        `rustIndexRelease(${String(owner)})`
      );
    }
    const marks = rustIndex?.using.get(owner) ?? 0;
    if (marks > 1) {
      rustIndex.using.set(owner, marks - 1);
    } else {
      rustIndex?.using.delete(owner);
    }
    rustIndexApplyLimit();
  }),

  // As the core: the names deleted, and a rejection when no index runs.
  rustIndexRemove: jest.fn((owner) => {
    if (typeof owner !== 'string') {
      NativeCacheVideoHttpProxyMock.__contractViolations.push(
        `rustIndexRemove(${String(owner)})`
      );
    }
    if (!rustIndex) {
      return rustRejection('the Rust core did not answer', 'RUST_CALL_FAILED');
    }
    const entry = rustIndex.entries.get(owner);
    rustIndex.entries.delete(owner);
    return Promise.resolve(JSON.stringify(rustIndexDelete(entry)));
  }),

  rustIndexClear: jest.fn(() => {
    if (!rustIndex) {
      return rustRejection('the Rust core did not answer', 'RUST_CALL_FAILED');
    }
    const names = [];
    rustIndex.entries.forEach((entry) => names.push(...rustIndexDelete(entry)));
    rustIndex.entries.clear();
    return Promise.resolve(JSON.stringify(names));
  }),

  rustIndexSetLimit: jest.fn((capacity) => {
    if (!rustIndex) {
      return Promise.resolve(-3);
    }
    if (!(Number.isSafeInteger(capacity) && capacity >= 1)) {
      return Promise.resolve(-4);
    }
    rustIndex.capacity = capacity;
    rustIndexApplyLimit();
    return Promise.resolve(0);
  }),

  rustIndexStatus: jest.fn(() => {
    if (!rustIndex) {
      return rustRejection('the Rust core did not answer', 'RUST_CALL_FAILED');
    }
    return Promise.resolve(
      JSON.stringify(NativeCacheVideoHttpProxyMock.__rustIndex())
    );
  }),

  rustIndexStop: jest.fn(() => {
    rustIndex = null;
  }),

  // --- test knobs -----------------------------------------------------------
  __setRustCoreMissing() {
    rustCoreMissing = true;
  },
  __setRustSecret(value) {
    rustSecretBehavior = { kind: 'resolve', value };
  },
  __setRustSecretRejection(reason) {
    rustSecretBehavior = { kind: 'reject', value: reason };
  },
  __setRustReports(reports, busy = []) {
    rustReports = reports;
    rustBusy = busy;
  },
  __setRustFiles(files) {
    rustCancelBehavior = { kind: 'resolve', value: files };
  },
  __setRustCancelRejection(reason) {
    rustCancelBehavior = { kind: 'reject', value: reason };
  },

  /** The core has a cache index (default: it has not, so the app falls back). */
  __enableRustIndex() {
    rustIndexEnabled = true;
  },
  /** The next index starts answer "the folder cannot be written". */
  __setRustIndexUnwritable() {
    rustIndexStart = { kind: 'unwritable', notices: [] };
  },
  /** The notices the next index start returns. */
  __setRustIndexNotices(notices) {
    rustIndexStart = { kind: 'ok', notices };
  },
  /** What the index lists now, or null when none runs. */
  __rustIndex() {
    if (!rustIndex) {
      return null;
    }
    const owners = {};
    rustIndex.entries.forEach((entry, owner) => {
      owners[owner] = {
        files: [...entry.files.keys()],
        marks: rustIndex.using.get(owner) ?? 0,
      };
    });
    return {
      folder: rustIndex.folder,
      policy: rustIndex.policy,
      capacity: rustIndex.capacity,
      owners,
    };
  },
  /** Stops the index without the app asking (the core was restarted). */
  __stopRustIndexUnasked() {
    rustIndex = null;
  },
  __stopRustCoreUnasked() {
    rustPort = 0;
  },
  __setStartResult(value) {
    startBehavior = { kind: 'resolve', value };
  },
  __setStartRejection(error) {
    startBehavior = { kind: 'reject', error };
  },
  __setStartThrow(error) {
    startBehavior = { kind: 'throw', error };
  },
  __setDownloadResponse(response) {
    downloadBehavior = { kind: 'resolve', value: response };
  },
  __setDownloadError(error) {
    downloadBehavior = { kind: 'reject', error };
  },
  __reset() {
    startBehavior = defaultStartBehavior();
    downloadBehavior = defaultDownloadBehavior();
    pendingDownloads.clear();
    rustCoreMissing = false;
    rustPort = 0;
    rustBusy = [];
    rustReports = [];
    rustCancelBehavior = { kind: 'resolve', value: [] };
    rustSecretBehavior = { kind: 'made' };
    rustIndexEnabled = false;
    rustIndexStart = { kind: 'ok', notices: [] };
    rustIndex = null;
    [
      'rustIndexStart',
      'rustIndexRegister',
      'rustIndexMark',
      'rustIndexRelease',
      'rustIndexRemove',
      'rustIndexClear',
      'rustIndexSetLimit',
      'rustIndexStatus',
      'rustIndexStop',
    ].forEach((name) => NativeCacheVideoHttpProxyMock[name].mockClear());
    NativeCacheVideoHttpProxyMock.rustSecret.mockClear();
    NativeCacheVideoHttpProxyMock.rustPoll.mockClear();
    NativeCacheVideoHttpProxyMock.rustCancel.mockClear();
    NativeCacheVideoHttpProxyMock.rustSaveTotals.mockClear();
    NativeCacheVideoHttpProxyMock.rustStart.mockClear();
    NativeCacheVideoHttpProxyMock.rustServe.mockClear();
    NativeCacheVideoHttpProxyMock.rustStop.mockClear();
    NativeCacheVideoHttpProxyMock.start.mockClear();
    NativeCacheVideoHttpProxyMock.stop.mockClear();
    NativeCacheVideoHttpProxyMock.respond.mockClear();
    NativeCacheVideoHttpProxyMock.downloadToFile.mockClear();
    NativeCacheVideoHttpProxyMock.cancelDownload.mockClear();
    NativeCacheVideoHttpProxyMock.__contractViolations.length = 0;
  },
};

module.exports = NativeCacheVideoHttpProxyMock;

/* eslint-env jest, node */
/**
 * The mutable state every part of the CacheVideoHttpProxy mock shares, and the
 * defaults __reset() restores.
 */

const defaultStartBehavior = () => ({ kind: 'resolve', value: true });

// downloadToFile (TASK-004): default mirrors a plain 200 with no headers.
const defaultDownloadBehavior = () => ({
  kind: 'resolve',
  value: { status: 200, headers: {}, contentLength: null, contentRange: null },
});

const defaultPrefetchSettings = () => ({
  window: 3,
  concurrency: 1,
  background: true,
});

const s = {
  // Contract breaches observed by the mock since the last __reset().
  violations: [],
  startBehavior: defaultStartBehavior(),
  downloadBehavior: defaultDownloadBehavior(),
  // true once a test scripted the native answer itself (see http.js)
  downloadKnobSet: false,
  // requestId -> the Promise executor's `reject`, for in-flight downloadToFile
  // calls only (removed once settled, either way).
  pendingDownloads: new Map(),
  rustCoreMissing: false,
  // The caching server's port, and what it has to report.
  rustPort: 0,
  rustServed: false,
  rustBusy: [],
  rustReports: [],
  rustCancelBehavior: { kind: 'resolve', value: [] },
  // The cache folder the server was given, the videos a lookup finds there
  // (address -> bytes), the window and the addresses added besides it.
  rustCacheFolder: '',
  rustCached: new Map(),
  rustWindow: null,
  rustAdded: [],
  rustPrefetchRefused: false,
  // The caching server's secret: a new one for each rustServe call.
  rustSecretBehavior: { kind: 'made' },
  // The core's cache index, as far as the app can tell. Off by default: a test
  // that wants the index calls __enableRustIndex(), and every other test sees a
  // core whose index does not start, so the JavaScript registry owns the folder.
  rustIndexEnabled: false,
  rustIndexStart: { kind: 'ok', notices: [] },
  rustIndex: null,
  // The core as the default engine: what the app configured, as the core holds it.
  rustInitFails: false,
  rustLog: { level: 'off', ringSize: 256 },
  rustKeyRules: [],
  rustOriginHeaders: [],
  rustKeyRulesRefusal: null,
  rustPrefetchSettings: defaultPrefetchSettings(),
  rustPrefetchedAddresses: [],
  rustPrefetchAppStateInBackground: false,
  rustProtectedKeys: [],
  rustEvictionTimeoutMs: null,
  // What the next poll(s) carry besides reports: evictionRequest, accessBatch, log.
  rustPollExtras: null,
  rustPollExtrasRepeat: false,
  // The request waiting for the developer, and when the core made it.
  rustPendingRequest: null,
  rustEvictionReplies: [],
};

function resetState() {
  s.violations.length = 0;
  s.startBehavior = defaultStartBehavior();
  s.downloadBehavior = defaultDownloadBehavior();
  s.downloadKnobSet = false;
  s.pendingDownloads.clear();
  s.rustCoreMissing = false;
  s.rustPort = 0;
  s.rustServed = false;
  s.rustCacheFolder = '';
  s.rustCached = new Map();
  s.rustWindow = null;
  s.rustAdded = [];
  s.rustPrefetchRefused = false;
  s.rustBusy = [];
  s.rustReports = [];
  s.rustCancelBehavior = { kind: 'resolve', value: [] };
  s.rustSecretBehavior = { kind: 'made' };
  s.rustIndexEnabled = false;
  s.rustIndexStart = { kind: 'ok', notices: [] };
  s.rustIndex = null;
  s.rustInitFails = false;
  s.rustLog = { level: 'off', ringSize: 256 };
  s.rustKeyRules = [];
  s.rustOriginHeaders = [];
  s.rustKeyRulesRefusal = null;
  s.rustPrefetchSettings = defaultPrefetchSettings();
  s.rustPrefetchedAddresses = [];
  s.rustPrefetchAppStateInBackground = false;
  s.rustProtectedKeys = [];
  s.rustEvictionTimeoutMs = null;
  s.rustPollExtras = null;
  s.rustPollExtrasRepeat = false;
  s.rustPendingRequest = null;
  s.rustEvictionReplies = [];
}

function rustRejection(reason, code) {
  const error = new Error(reason);
  error.code = code;
  const rejection = Promise.reject(error);
  rejection.catch(() => {});
  return rejection;
}

function rustAnswer(value) {
  return Promise.resolve(JSON.stringify(value));
}

// What the real methods do with a null, a missing or a wrong-typed argument:
// refuse it with RUST_CALL_FAILED and live. The mock records the call.
function rustBadCall(name, args) {
  s.violations.push(`${name}(${args.map(String).join(', ')})`);
  return rustRejection(`${name}: wrong arguments`, 'RUST_CALL_FAILED');
}

function rustStartResult(port) {
  let reason;
  if (s.rustCoreMissing) {
    reason = 'the Rust core is not in this build';
  } else if (!Number.isInteger(port) || port < 0 || port > 65535) {
    reason = 'not a port';
  }
  if (reason) {
    return rustRejection(reason, 'RUST_START_FAILED');
  }
  return Promise.resolve(port || 49152);
}

module.exports = Object.assign(s, {
  defaultPrefetchSettings,
  resetState,
  rustRejection,
  rustAnswer,
  rustBadCall,
  rustStartResult,
});

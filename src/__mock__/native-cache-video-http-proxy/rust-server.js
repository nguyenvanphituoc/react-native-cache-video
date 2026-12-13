/* eslint-env jest, node */
/** The caching server: start, serve, secret, poll, cancel, totals. */

const s = require('./state');

const methods = {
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

/* eslint-env jest, node */
/** The test knobs: what the next call of the mock answers, what it holds. */

const s = require('./state');

const methods = {
  // --- test knobs -----------------------------------------------------------
  __setRustCoreMissing(missing = true) {
    s.rustCoreMissing = missing;
  },
  /** The core is in the build and its start-up fails (or, with false, works). */
  __setRustInitFails(fails = true) {
    s.rustInitFails = fails;
  },
  /** What the core holds now of the configuration. */
  __rustConfiguration() {
    return {
      log: s.rustLog,
      keyRules: s.rustKeyRules,
      originHeaders: s.rustOriginHeaders,
      prefetch: s.rustPrefetchSettings,
      prefetched: s.rustPrefetchedAddresses,
      evictionTimeoutMs: s.rustEvictionTimeoutMs,
      appInBackground: s.rustPrefetchAppStateInBackground,
      protected: s.rustProtectedKeys,
    };
  },
  /** The core refuses the key rules, naming `field` (null: it does not). */
  __setRustKeyRulesRefusal(field) {
    s.rustKeyRulesRefusal = field;
  },
  /**
   * What the poll carries besides reports: `evictionRequest`, `accessBatch`,
   * `log`. Once, or at every poll with `repeat`. A request is remembered, with
   * the time it was made, for the timeout of `rustEvictionReply`.
   */
  __setRustPollExtras(extras, repeat = false) {
    s.rustPollExtras = extras;
    s.rustPollExtrasRepeat = repeat;
    if (extras && extras.evictionRequest) {
      s.rustPendingRequest = {
        ...extras.evictionRequest,
        createdAt: Date.now(),
      };
    }
  },
  /** The answers the core gave to replies: { requestId, victims, outcome }. */
  __rustEvictionReplies() {
    return s.rustEvictionReplies;
  },
  __setRustSecret(value) {
    s.rustSecretBehavior = { kind: 'resolve', value };
  },
  __setRustSecretRejection(reason) {
    s.rustSecretBehavior = { kind: 'reject', value: reason };
  },
  __setRustReports(reports, busy = []) {
    s.rustReports = reports;
    s.rustBusy = busy;
  },
  __setRustFiles(files) {
    s.rustCancelBehavior = { kind: 'resolve', value: files };
  },
  __setRustCancelRejection(reason) {
    s.rustCancelBehavior = { kind: 'reject', value: reason };
  },

  /** The core has a cache index (default: it has not, so the app falls back). */
  __enableRustIndex() {
    s.rustIndexEnabled = true;
  },
  /** The next index starts answer "the folder cannot be written". */
  __setRustIndexUnwritable() {
    s.rustIndexStart = { kind: 'unwritable', notices: [] };
  },
  /** The notices the next index start returns. */
  __setRustIndexNotices(notices) {
    s.rustIndexStart = { kind: 'ok', notices };
  },
  /** What the index lists now, or null when none runs. */
  __rustIndex() {
    if (!s.rustIndex) {
      return null;
    }
    const owners = {};
    s.rustIndex.entries.forEach((entry, owner) => {
      owners[owner] = {
        files: [...entry.files.keys()],
        marks: s.rustIndex.using.get(owner) ?? 0,
      };
    });
    return {
      folder: s.rustIndex.folder,
      policy: s.rustIndex.policy,
      capacity: s.rustIndex.capacity,
      owners,
    };
  },
  /** Stops the index without the app asking (the core was restarted). */
  __stopRustIndexUnasked() {
    s.rustIndex = null;
  },
  __stopRustCoreUnasked() {
    s.rustPort = 0;
  },
  __setStartResult(value) {
    s.startBehavior = { kind: 'resolve', value };
  },
  __setStartRejection(error) {
    s.startBehavior = { kind: 'reject', error };
  },
  __setStartThrow(error) {
    s.startBehavior = { kind: 'throw', error };
  },
  __setDownloadResponse(response) {
    s.downloadBehavior = { kind: 'resolve', value: response };
    s.downloadKnobSet = true;
  },
  __setDownloadError(error) {
    s.downloadBehavior = { kind: 'reject', error };
    s.downloadKnobSet = true;
  },
};

module.exports = methods;

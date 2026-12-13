/* eslint-env jest, node */
/** The core as the default engine: init, log, key rules, prefetch. */

const s = require('./state');

const methods = {
  // --- the core as the default engine ---------------------------------------
  // As the native methods: CORE_MISSING for a build without the core,
  // CORE_INIT_FAILED when it is there and its start-up failed.
  rustInit: jest.fn(() => {
    if (s.rustCoreMissing) {
      return s.rustRejection(
        'the Rust core is not in this build',
        'CORE_MISSING'
      );
    }
    if (s.rustInitFails) {
      return s.rustRejection('the Rust core did not start', 'CORE_INIT_FAILED');
    }
    return Promise.resolve(true);
  }),

  // As the core: a whole ring from 1 to 10000, a level it knows.
  rustLogConfigure: jest.fn((level, ringSize) => {
    if (typeof level !== 'string' || typeof ringSize !== 'number') {
      return s.rustBadCall('rustLogConfigure', [level, ringSize]);
    }
    if (!['off', 'error', 'warn', 'info', 'debug'].includes(level)) {
      return s.rustAnswer({ code: -7, error: 'bad-config', field: 'logLevel' });
    }
    if (!Number.isInteger(ringSize) || ringSize < 1 || ringSize > 10000) {
      return s.rustAnswer({
        code: -7,
        error: 'bad-config',
        field: 'logRingSize',
      });
    }
    s.rustLog = { level, ringSize };
    return s.rustAnswer({ code: 0 });
  }),

  rustKeyRules: jest.fn((rules) => {
    if (typeof rules !== 'string') {
      return s.rustBadCall('s.rustKeyRules', [rules]);
    }
    if (s.rustKeyRulesRefusal) {
      return s.rustAnswer({
        code: -7,
        error: 'bad-config',
        field: s.rustKeyRulesRefusal,
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(rules);
    } catch (error) {
      parsed = null;
    }
    if (!Array.isArray(parsed)) {
      return s.rustAnswer({ code: -1, error: 'bad-argument' });
    }
    s.rustKeyRules = parsed;
    return s.rustAnswer({ code: 0, rules: parsed.length });
  }),

  rustOriginHeaders: jest.fn((rules) => {
    if (typeof rules !== 'string') {
      return s.rustBadCall('s.rustOriginHeaders', [rules]);
    }
    let parsed;
    try {
      parsed = JSON.parse(rules);
    } catch (error) {
      parsed = null;
    }
    if (!Array.isArray(parsed)) {
      return s.rustAnswer({ code: -1, error: 'bad-argument' });
    }
    s.rustOriginHeaders = parsed;
    return s.rustAnswer({ code: 0, rules: parsed.length });
  }),

  // The prefetch lives in the caching server: -2 without one, and a restart
  // goes back to the defaults.
  rustPrefetchConfigure: jest.fn((window, concurrency, background) => {
    if (
      typeof window !== 'number' ||
      typeof concurrency !== 'number' ||
      typeof background !== 'boolean'
    ) {
      return s.rustBadCall('rustPrefetchConfigure', [
        window,
        concurrency,
        background,
      ]);
    }
    if (!s.rustPort) {
      return s.rustAnswer({ code: -2, error: 'no-server' });
    }
    if (!Number.isInteger(window) || window < 0 || window > 1000) {
      return s.rustAnswer({
        code: -7,
        error: 'bad-config',
        field: 'prefetchWindow',
      });
    }
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
      return s.rustAnswer({
        code: -7,
        error: 'bad-config',
        field: 'prefetchConcurrency',
      });
    }
    s.rustPrefetchSettings = { window, concurrency, background };
    return s.rustAnswer({ code: 0 });
  }),

  rustPrefetch: jest.fn((addresses) => {
    if (typeof addresses !== 'string') {
      return s.rustBadCall('rustPrefetch', [addresses]);
    }
    if (!s.rustPort) {
      return s.rustAnswer({ code: -2, error: 'no-server' });
    }
    let list;
    try {
      list = JSON.parse(addresses);
    } catch (error) {
      list = null;
    }
    if (!Array.isArray(list) || !list.every((a) => typeof a === 'string')) {
      return s.rustAnswer({ code: -1, error: 'bad-argument' });
    }
    s.rustPrefetchedAddresses = list;
    return s.rustAnswer({
      code: 0,
      accepted: Math.min(list.length, s.rustPrefetchSettings.window),
    });
  }),

  rustPrefetchAppState: jest.fn((background) => {
    if (typeof background !== 'boolean') {
      return s.rustBadCall('rustPrefetchAppState', [background]);
    }
    s.rustPrefetchAppStateInBackground = background;
    return s.rustAnswer({ code: 0 });
  }),

  rustPrefetchStatus: jest.fn(() =>
    s.rustAnswer({
      code: 0,
      queued: s.rustPrefetchedAddresses.length,
      active: 0,
      done: 0,
      failed: 0,
      paused: false,
    })
  ),

  // As the core for an address with a key: the address without its query, and
  // the first key rule that names a parameter of it.
  rustExplainKey: jest.fn((address) => {
    if (typeof address !== 'string') {
      return s.rustBadCall('rustExplainKey', [address]);
    }
    if (!s.rustPort) {
      return s.rustAnswer({ code: -2, error: 'no-server' });
    }
    if (!/^https?:\/\/[^/]+/.test(address)) {
      return s.rustAnswer({ code: -10, error: 'no-key' });
    }
    const [base, query = ''] = address.split('?');
    const names = query.split('&').map((pair) => pair.split('=')[0]);
    const applied = [];
    s.rustKeyRules.forEach((rule, index) => {
      if (
        rule.rule === 'dropParams' &&
        rule.params.some((name) => names.includes(name))
      ) {
        applied.push({ index, rule: `dropParams ${rule.params.join(',')}` });
      }
    });
    // as the core: a hash and the extension, without the file prefix
    let hash = 0;
    for (const char of base) {
      hash = (hash * 31 + char.charCodeAt(0)) % 4294967296;
    }
    const extension = /\.([a-z0-9]+)$/i.exec(base)?.[1] ?? 'm3u8';
    return s.rustAnswer({
      code: 0,
      key: `${hash.toString(16)}.${extension}`,
      rule: applied.length ? applied[0].rule : null,
      applied,
    });
  }),
};

module.exports = methods;

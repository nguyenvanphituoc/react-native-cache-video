/* eslint-env jest, node */
/** Index dump and the developer-eviction calls of the core. */

const s = require('./state');

const methods = {
  rustIndexDump: jest.fn(() => {
    if (!s.rustIndex) {
      return s.rustAnswer({ code: -3, error: 'no-index' });
    }
    const entries = [...s.rustIndex.entries].map(([key, entry], at) => ({
      key,
      size: [...entry.files.values()].reduce((sum, f) => sum + f.bytes, 0),
      files: entry.files.size,
      count: 0,
      lastAccess: at,
      loose: false,
    }));
    return s.rustAnswer({ code: 0, entries });
  }),

  // The timeout is the core's own: a reply later than it is dropped, as the
  // built-in policy has decided by then.
  rustEvictionStart: jest.fn((timeoutMs) => {
    if (typeof timeoutMs !== 'number') {
      return s.rustBadCall('rustEvictionStart', [timeoutMs]);
    }
    if (!s.rustIndex) {
      return s.rustAnswer({ code: -3, error: 'no-index' });
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
      return s.rustAnswer({
        code: -6,
        error: 'bad-config',
        field: 'evictionTimeoutMs',
      });
    }
    s.rustEvictionTimeoutMs = timeoutMs;
    return s.rustAnswer({ code: 0 });
  }),

  // As the core: a JSON array of up to 10000 non-empty strings replaces the
  // list; anything else is refused naming cache.protect and the list stays.
  rustEvictionProtect: jest.fn((keys) => {
    if (typeof keys !== 'string') {
      return s.rustBadCall('rustEvictionProtect', [keys]);
    }
    if (!s.rustIndex) {
      return s.rustAnswer({ code: -3, error: 'no-index' });
    }
    let list = null;
    try {
      list = JSON.parse(keys);
    } catch (error) {
      list = null;
    }
    if (
      !Array.isArray(list) ||
      list.length > 10000 ||
      list.some((key) => typeof key !== 'string' || key === '')
    ) {
      return s.rustAnswer({
        code: -7,
        error: 'bad-config',
        field: 'cache.protect',
      });
    }
    s.rustProtectedKeys = [...new Set(list)];
    return s.rustAnswer({ code: 0, protected: s.rustProtectedKeys.length });
  }),

  rustEvictionStop: jest.fn(() => {
    s.rustEvictionTimeoutMs = null;
  }),

  rustEvictionReply: jest.fn((requestId, victims) => {
    if (typeof requestId !== 'number' || typeof victims !== 'string') {
      return s.rustBadCall('rustEvictionReply', [requestId, victims]);
    }
    const request = s.rustPendingRequest;
    const late =
      !request ||
      request.id !== requestId ||
      (s.rustEvictionTimeoutMs !== null &&
        Date.now() - request.createdAt > s.rustEvictionTimeoutMs);
    if (late) {
      s.rustEvictionReplies.push({ requestId, victims, outcome: 'dropped' });
      return s.rustAnswer({ code: -8, error: 'dropped' });
    }
    let keys;
    try {
      keys = JSON.parse(victims);
    } catch (error) {
      keys = null;
    }
    const known = request.candidates.map((candidate) => candidate.key);
    const valid =
      Array.isArray(keys) &&
      keys.every((key) => typeof key === 'string' && known.includes(key)) &&
      new Set(keys).size === keys.length;
    if (!valid) {
      s.rustEvictionReplies.push({ requestId, victims, outcome: 'rejected' });
      return s.rustAnswer({ code: -9, error: 'rejected' });
    }
    s.rustEvictionReplies.push({ requestId, victims, outcome: 'applied' });
    s.rustPendingRequest = null;
    return s.rustAnswer({
      code: 0,
      status: 'applied',
      evicted: keys.length,
      skipped: 0,
    });
  }),
};

module.exports = methods;

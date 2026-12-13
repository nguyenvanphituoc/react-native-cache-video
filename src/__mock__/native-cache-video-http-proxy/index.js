/* eslint-env jest, node */
/**
 * Controllable mock for the CacheVideoHttpProxy native module (TASK-001).
 *
 * Installed as NativeModules.CacheVideoHttpProxy in jest.setup.js BEFORE any
 * test imports src/Libs/httpProxy.ts (which captures the module at import
 * time). `start` resolution/rejection is scriptable per test via the knobs.
 *
 * The parts live beside this file: http (respond, downloads), rust-server,
 * rust-index, rust-config, rust-eviction, knobs, and the shared state.
 */

const s = require('./state');

const NativeCacheVideoHttpProxyMock = {
  ...require('./http'),
  ...require('./fs'),
  ...require('./rust-server'),
  ...require('./rust-index'),
  ...require('./rust-config'),
  ...require('./rust-eviction'),
  ...require('./knobs'),

  /** Contract breaches observed by `respond` since the last __reset(). */
  __contractViolations: s.violations,

  __reset() {
    s.resetState();
    Object.values(NativeCacheVideoHttpProxyMock).forEach((member) => {
      if (typeof member === 'function' && member.mockClear) {
        member.mockClear();
      }
    });
  },
};

module.exports = NativeCacheVideoHttpProxyMock;

/* eslint-env jest, node */
/** respond, downloadToFile and the plain start/stop calls. */

const s = require('./state');

const methods = {
  start: jest.fn((_port, _serviceName) => {
    if (s.startBehavior.kind === 'throw') {
      throw s.startBehavior.error;
    }
    if (s.startBehavior.kind === 'reject') {
      const rejection = Promise.reject(s.startBehavior.error);
      // pre-handled so fire-and-forget callers don't crash the test run
      rejection.catch(() => {});
      return rejection;
    }
    return Promise.resolve(s.startBehavior.value);
  }),

  stop: jest.fn(),

  // Mirrors the REAL native contract, not just the signature (the BUG-6
  // lesson: a mock that only reproduces the happy path hides the platform's
  // failure modes). Violations are recorded rather than thrown, because the
  // shipped natives are themselves defensive — iOS ignores a malformed
  // headersJson and Android catches it — so throwing here would test a
  // behaviour the platform does not have. Assert on __contractViolations.
  respond: jest.fn((_requestId, code, _type, body, headersJson) => {
    const violations = s.violations;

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

  /** Parsed headers of the Nth respond() call, or null if none were sent. */
  __headersOfCall(n = 0) {
    const call = methods.respond.mock.calls[n];
    if (!call || call[4] === undefined) {
      return null;
    }
    return JSON.parse(call[4]);
  },

  /** Decoded (utf8) body of the Nth respond() call. */
  __bodyOfCall(n = 0) {
    const call = methods.respond.mock.calls[n];
    return call ? Buffer.from(call[3], 'base64').toString('utf8') : null;
  },

  // Mirrors the REAL Android native contract (TASK-004): streams to
  // `destPath` and resolves a JSON-ENCODED STRING (same convention as
  // `respond`'s headersJson — see src/NativeCacheVideoHttpProxy.ts). Invalid
  // arguments are recorded as violations rather than thrown (same pattern as
  // `respond`), since the shipped native is itself defensive.
  downloadToFile: jest.fn((url, headersJson, destPath, requestId) => {
    const violations = s.violations;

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

    // A test that scripted a fetch response (BlobUtilMock.__setFetchResponse,
    // __queueFetchResponse, __setFetchError) runs the download on the
    // in-memory engine: it writes the scripted body to `destPath` and answers
    // with the scripted status and headers. `config` is called with what the
    // library asked for, so tests can read the path and headers it used.
    // Otherwise a download answers with the native knob (default: a 200); and
    // leaves an empty file at `destPath` unless a test put one there.
    const engine = require('../react-native-blob-util');
    if (engine.__isScripted() && !s.downloadKnobSet) {
      const parsedHeaders = JSON.parse(headersJson || '{}');
      const hasHeaders = Object.keys(parsedHeaders).length > 0;
      const fetchTask = engine
        .config({
          overwrite: true,
          fileCache: true,
          path: destPath,
          ...(hasHeaders ? { headers: parsedHeaders } : {}),
        })
        .fetch('GET', url, parsedHeaders);
      const promise = new Promise((resolve, reject) => {
        s.pendingDownloads.set(requestId, {
          reject: (error) => {
            fetchTask.cancel();
            reject(error);
          },
        });
        fetchTask.then(
          (response) => {
            s.pendingDownloads.delete(requestId);
            resolve(JSON.stringify(response.respInfo));
          },
          (error) => {
            s.pendingDownloads.delete(requestId);
            reject(error);
          }
        );
      });
      promise.catch(() => {});
      return promise;
    }
    if (typeof destPath === 'string' && !engine.__hasFile(destPath)) {
      engine.__seedFile(destPath, '');
    }

    if (s.downloadBehavior.kind === 'reject') {
      const rejection = Promise.reject(s.downloadBehavior.error);
      rejection.catch(() => {});
      return rejection;
    }

    // Stays genuinely pending across the current synchronous turn so a
    // same-tick __cancelDownload(requestId) can still intercept it (the
    // resolution below is deferred to a microtask) — mirrors the real
    // native's async streaming Call, where cancelDownload races the read.
    const promise = new Promise((resolve, reject) => {
      s.pendingDownloads.set(requestId, { reject });
      Promise.resolve().then(() => {
        if (!s.pendingDownloads.has(requestId)) {
          return; // settled early by __cancelDownload
        }
        s.pendingDownloads.delete(requestId);
        resolve(JSON.stringify(s.downloadBehavior.value));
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
    const pending = s.pendingDownloads.get(requestId);
    if (pending) {
      s.pendingDownloads.delete(requestId);
      pending.reject(new Error(`Download cancelled: ${requestId}`));
    }
    return Promise.resolve();
  }),
};

module.exports = methods;

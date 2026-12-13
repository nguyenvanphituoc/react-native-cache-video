/* eslint-env jest */
/**
 * In-memory file system and scriptable fetch of the jest suite (TASK-001
 * regression net). The library no longer uses react-native-blob-util: the mock
 * of the native module (native-cache-video-http-proxy/fs.js, http.js) runs on
 * this engine, so `fsRead`, `fsMove`, `downloadToFile`... see the files and
 * the fetch scripts below. Tests import this file directly (same module
 * instance) to reach the __ knobs: seed files, script the next fetch
 * response/error, inspect the in-memory file system.
 */

const dirs = {
  CacheDir: '/mock/CacheDir',
  DocumentDir: '/mock/DocumentDir',
  DownloadDir: '/mock/DownloadDir',
  MainBundleDir: '/mock/MainBundleDir',
};

// ---------------------------------------------------------------------------
// In-memory virtual file system
// ---------------------------------------------------------------------------
let files = new Map(); // normalized path -> content (string)
let folders = new Set();

const normalize = (path) => (path.endsWith('/') ? path.slice(0, -1) : path);

// KNOWN FIDELITY GAP (documented, not fixed here).
// Real react-native-blob-util honours the encoding argument: readFile(p,'base64')
// and readStream(p,'base64') return base64, and config({path}).fetch writes the
// DECODED bytes to disk. This mock ignores encoding on both sides and stores the
// script's `data` verbatim, so the two unfaithfulnesses cancel out and most
// assertions still hold. They did NOT cancel out for the proxy's response path:
// because the mock never produced real base64, `send`-encoding an already-base64
// body was indistinguishable from encoding plain text, and a double-encoding
// defect that served base64 TEXT to the player passed the whole suite. It was
// caught by curling the running proxy on a simulator instead.
// Making reads faithful alone breaks byte-accounting expectations that were
// calibrated against the write side's matching gap, so this needs fixing on both
// sides together. Until then, the double-encoding class of bug is covered
// directly at the Response layer in src/__tests__/http-proxy.test.ts.
function seedDefaultFolders() {
  folders = new Set(Object.values(dirs));
}
seedDefaultFolders();

function statOf(path) {
  const normalized = normalize(path);
  if (files.has(normalized)) {
    return {
      filename: normalized.split('/').pop(),
      path: normalized,
      size: String(files.get(normalized)).length,
      type: 'file',
      lastModified: Date.now(),
    };
  }
  if (folders.has(normalized)) {
    return {
      filename: normalized.split('/').pop(),
      path: normalized,
      size: 0,
      type: 'directory',
      lastModified: Date.now(),
    };
  }
  return null;
}

const fs = {
  dirs,

  exists: jest.fn(async (path) => statOf(path) !== null),

  mkdir: jest.fn(async (path) => {
    folders.add(normalize(path));
    return true;
  }),

  stat: jest.fn(async (path) => {
    const stat = statOf(path);
    if (!stat) {
      throw new Error(`stat failed: '${path}' does not exist`);
    }
    return stat;
  }),

  lstat: jest.fn(async (path) => {
    const prefix = normalize(path) + '/';
    return Array.from(files.keys())
      .filter((filePath) => filePath.startsWith(prefix))
      .map((filePath) => statOf(filePath));
  }),

  mv: jest.fn(async (from, to) => {
    const source = normalize(from);
    const dest = normalize(to);
    if (!files.has(source)) {
      throw new Error(`mv failed: source '${from}' does not exist`);
    }
    // The native fsMove replaces an existing destination (the old
    // blob-util mv failed on one: BUG-6).
    files.set(dest, files.get(source));
    files.delete(source);
    return true;
  }),

  cp: jest.fn(async (from, to) => {
    const source = normalize(from);
    if (!files.has(source)) {
      throw new Error(`cp failed: source '${from}' does not exist`);
    }
    files.set(normalize(to), files.get(source));
    return true;
  }),

  unlink: jest.fn(async (path) => {
    const normalized = normalize(path);
    files.delete(normalized);
    folders.delete(normalized);
    // unlinking a folder removes its contents too
    Array.from(files.keys())
      .filter((filePath) => filePath.startsWith(normalized + '/'))
      .forEach((filePath) => files.delete(filePath));
  }),

  readFile: jest.fn(async (path, _encoding) => {
    const normalized = normalize(path);
    if (!files.has(normalized)) {
      throw new Error(`readFile failed: '${path}' does not exist`);
    }
    return files.get(normalized);
  }),

  writeFile: jest.fn(async (path, data, _encoding) => {
    files.set(normalize(path), data);
  }),

  readStream: jest.fn(async (path, _encoding, _bufferSize) => {
    const handlers = {};
    return {
      open() {
        // deferred so onData/onError/onEnd registered right after open() still run
        queueMicrotask(() => {
          const normalized = normalize(path);
          if (!files.has(normalized)) {
            if (handlers.error) {
              handlers.error(
                new Error(`readStream failed: '${path}' does not exist`)
              );
            }
            return;
          }
          if (handlers.data) {
            handlers.data(files.get(normalized));
          }
          if (handlers.end) {
            handlers.end();
          }
        });
      },
      onData(callback) {
        handlers.data = callback;
      },
      onError(callback) {
        handlers.error = callback;
      },
      onEnd(callback) {
        handlers.end = callback;
      },
    };
  }),
};

// ---------------------------------------------------------------------------
// Controllable fetch — backs config().fetch / SimpleSessionProvider.dataTask
// ---------------------------------------------------------------------------
const defaultFetchScript = () => ({
  status: 200,
  headers: { 'Content-Type': 'application/octet-stream' },
  data: '',
});

let fetchScript = defaultFetchScript();
let fetchQueue = [];
// True once a test scripted a response; the native mock then answers
// downloadToFile from this engine instead of its own knob.
let scripted = false;

function buildResponse(script, configOptions) {
  if (script.error) {
    throw script.error;
  }
  const status = script.status != null ? script.status : 200;
  const headers = script.headers || {};
  const path = script.path != null ? script.path : configOptions.path;
  const data = script.data != null ? script.data : '';

  if (path) {
    // path: support — the "download" lands on the virtual file system
    files.set(normalize(path), data);
  }

  return {
    // real blob-util resolves data to the file path when config({ path }) is set
    data: path != null ? path : data,
    path: () => path,
    respInfo: { status, headers },
    info: () => ({ status, headers }),
    text: async () => String(data),
    json: async () => JSON.parse(String(data)),
  };
}

const config = jest.fn((configOptions = {}) => ({
  fetch: jest.fn((method, url, requestHeaders) => {
    let cancelled = false;
    const script = fetchQueue.length > 0 ? fetchQueue.shift() : fetchScript;
    const task = new Promise((resolve, reject) => {
      queueMicrotask(() => {
        if (cancelled) {
          reject(new Error(`fetch canceled: ${url}`));
          return;
        }
        try {
          const resolved =
            typeof script === 'function'
              ? script({
                  method,
                  url,
                  headers: requestHeaders,
                  options: configOptions,
                })
              : script;
          resolve(buildResponse(resolved, configOptions));
        } catch (error) {
          reject(error);
        }
      });
    });
    task.cancel = jest.fn((callback) => {
      cancelled = true;
      if (callback) {
        callback();
      }
    });
    task.progress = jest.fn(() => task);
    return task;
  }),
}));

const RNBlobUtilMock = {
  DocumentDir: dirs.DocumentDir,
  config,
  fs,
  session: jest.fn(() => ({ list: () => [], dispose: async () => {} })),

  // --- test knobs -----------------------------------------------------------
  /** Script every subsequent fetch: {data, headers, status, path} | {error} | fn(request) */
  __setFetchResponse(script) {
    scripted = true;
    fetchScript = script;
  },
  /** Script only the next fetch (FIFO), then fall back to the current default */
  __queueFetchResponse(script) {
    scripted = true;
    fetchQueue.push(script);
  },
  __setFetchError(error) {
    scripted = true;
    fetchScript = { error };
  },
  /** Seed / inspect the in-memory file system */
  __seedFile(path, data) {
    files.set(normalize(path), data);
  },
  __getFile(path) {
    return files.get(normalize(path));
  },
  __hasFile(path) {
    return files.has(normalize(path));
  },
  __isScripted: () => scripted,
  __reset() {
    scripted = false;
    files = new Map();
    seedDefaultFolders();
    fetchScript = defaultFetchScript();
    fetchQueue = [];
    config.mockClear();
    Object.values(fs).forEach((maybeFn) => {
      if (jest.isMockFunction(maybeFn)) {
        maybeFn.mockClear();
      }
    });
  },
};

module.exports = RNBlobUtilMock;

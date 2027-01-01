/* eslint-env jest, node */
/** The cache index: the same calls as rncv_core_index_*. */

const s = require('./state');

const INDEX_FILE = /^react-native-cache-video-[^/\\\t\n]+$/;

// Deletes what an entry lists, from the stand-in file system; the names.
function rustIndexDelete(entry) {
  const blob = require('../react-native-blob-util');
  const unlink = blob.fs.unlink.getMockImplementation();
  const names = entry ? [...entry.files.keys()] : [];
  names.forEach((name) => unlink(s.rustIndex.folder + name));
  return names;
}

// The limit of the running index: the oldest video without a mark goes first,
// and `spared` (the one just added) stays.
function rustIndexApplyLimit(spared) {
  if (!s.rustIndex || s.rustIndex.policy === 0) {
    return;
  }
  const size = (entry) =>
    [...entry.files.values()].reduce((sum, file) => sum + file.bytes, 0);
  const over = () =>
    s.rustIndex.policy === 1
      ? s.rustIndex.entries.size > s.rustIndex.capacity
      : [...s.rustIndex.entries.values()].reduce((sum, e) => sum + size(e), 0) >
        s.rustIndex.capacity;
  while (over()) {
    const victim = [...s.rustIndex.entries].find(
      ([owner]) => owner !== spared && !s.rustIndex.using.get(owner)
    );
    if (!victim) {
      return;
    }
    const [owner, entry] = victim;
    const bytes = size(entry);
    s.rustIndex.entries.delete(owner);
    s.rustReports = [
      ...s.rustReports,
      { kind: 'evicted', owner, files: rustIndexDelete(entry), bytes },
    ];
  }
}

const methods = {
  // --- the cache index: the same calls as rncv_core_index_* -----------------
  // A small stand-in for the core's index: what it lists, the marks, a count
  // or byte limit that evicts the oldest free video (never the one just
  // registered), and the files it deletes. Anything the real core would
  // refuse is recorded in __contractViolations or answered as it answers.
  rustIndexStart: jest.fn((folder, policy, capacity, owned) => {
    const violations = s.violations;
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
    if (s.rustCoreMissing || !s.rustIndexEnabled) {
      return s.rustRejection(
        'the Rust core is not in this build',
        'RUST_CALL_FAILED'
      );
    }
    if (s.rustIndexStart.kind === 'unwritable') {
      s.rustIndex = null;
      return Promise.resolve('{"code":-5,"error":"unwritable"}');
    }
    s.rustIndex = null;
    if (!owned) {
      return Promise.resolve('{"code":0,"notices":[]}');
    }
    if (![0, 1, 2].includes(policy)) {
      return Promise.resolve('{"code":-1,"error":"bad-argument"}');
    }
    if (policy !== 0 && !(Number.isSafeInteger(capacity) && capacity >= 1)) {
      return Promise.resolve('{"code":-4,"error":"bad-limit"}');
    }
    s.rustProtectedKeys = [];
    s.rustIndex = {
      folder,
      policy,
      capacity,
      entries: new Map(),
      using: new Map(),
    };
    return Promise.resolve(
      JSON.stringify({ code: 0, notices: s.rustIndexStart.notices })
    );
  }),

  rustIndexRegister: jest.fn((owner, files) => {
    const violations = s.violations;
    if (typeof owner !== 'string' || typeof files !== 'string') {
      violations.push(`rustIndexRegister(${String(owner)}, ${String(files)})`);
    }
    if (!s.rustIndex) {
      return Promise.resolve(-3);
    }
    const blob = require('../react-native-blob-util');
    let count = 0;
    const entry = s.rustIndex.entries.get(owner) ?? { files: new Map() };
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
          blob.__hasFile(s.rustIndex.folder + name)
        ) {
          entry.files.set(name, {
            bytes: Number(bytes),
            total: total === '' ? undefined : Number(total),
          });
          count += 1;
        }
      });
    if (entry.files.size && !s.rustIndex.entries.has(owner)) {
      s.rustIndex.entries.set(owner, entry);
    }
    rustIndexApplyLimit(owner);
    return Promise.resolve(count);
  }),

  rustIndexMark: jest.fn((owner) => {
    if (typeof owner !== 'string') {
      s.violations.push(`rustIndexMark(${String(owner)})`);
    }
    // as the core: a video that is not listed yet can be marked
    if (s.rustIndex) {
      s.rustIndex.using.set(owner, (s.rustIndex.using.get(owner) ?? 0) + 1);
    }
  }),

  rustIndexRelease: jest.fn((owner) => {
    if (typeof owner !== 'string') {
      s.violations.push(`rustIndexRelease(${String(owner)})`);
    }
    const marks = s.rustIndex?.using.get(owner) ?? 0;
    if (marks > 1) {
      s.rustIndex.using.set(owner, marks - 1);
    } else {
      s.rustIndex?.using.delete(owner);
    }
    rustIndexApplyLimit();
  }),

  // As the core: the names deleted, and a rejection when no index runs.
  rustIndexRemove: jest.fn((owner) => {
    if (typeof owner !== 'string') {
      s.violations.push(`rustIndexRemove(${String(owner)})`);
    }
    if (!s.rustIndex) {
      return s.rustRejection(
        'the Rust core did not answer',
        'RUST_CALL_FAILED'
      );
    }
    const entry = s.rustIndex.entries.get(owner);
    s.rustIndex.entries.delete(owner);
    return Promise.resolve(JSON.stringify(rustIndexDelete(entry)));
  }),

  rustIndexClear: jest.fn(() => {
    if (!s.rustIndex) {
      return s.rustRejection(
        'the Rust core did not answer',
        'RUST_CALL_FAILED'
      );
    }
    // the files are gone from disk
    s.rustCached.clear();
    const names = [];
    s.rustIndex.entries.forEach((entry) =>
      names.push(...rustIndexDelete(entry))
    );
    s.rustIndex.entries.clear();
    return Promise.resolve(JSON.stringify(names));
  }),

  rustIndexSetLimit: jest.fn((capacity) => {
    if (!s.rustIndex) {
      return Promise.resolve(-3);
    }
    if (!(Number.isSafeInteger(capacity) && capacity >= 1)) {
      return Promise.resolve(-4);
    }
    s.rustIndex.capacity = capacity;
    rustIndexApplyLimit();
    return Promise.resolve(0);
  }),

  rustIndexStatus: jest.fn(() => {
    if (!s.rustIndex) {
      return s.rustRejection(
        'the Rust core did not answer',
        'RUST_CALL_FAILED'
      );
    }
    // as the core: the totals
    const files = [...s.rustIndex.entries.values()].flatMap((entry) => [
      ...entry.files.values(),
    ]);
    return Promise.resolve(
      JSON.stringify({
        // the core names its policy: free, lfu (videos) or lfu-size (bytes)
        policy: ['free', 'lfu', 'lfu-size'][s.rustIndex.policy],
        capacity: s.rustIndex.capacity,
        entries: s.rustIndex.entries.size,
        files: files.length,
        bytes: files.reduce((sum, file) => sum + file.bytes, 0),
      })
    );
  }),

  rustIndexStop: jest.fn(() => {
    s.rustIndex = null;
  }),
};

module.exports = methods;

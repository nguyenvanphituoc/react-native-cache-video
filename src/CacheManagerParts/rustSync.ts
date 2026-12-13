import {
  cacheKeyOfFile,
  cancelInRustCore,
  pollRustCore,
  type RustCoreReport,
} from '../Libs/rustCore';
import { bumpGeneration, setDownloading } from '../Libs/pinGenerationGuard';
import { handleCorePoll } from './coreSession';
import {
  emitCacheStatus,
  registerHlsOwner,
  registerSegmentUnderOwner,
} from './hlsRegistry';
import { deliverNotice } from './notices';
import { registryKeys } from './registry';
import { cacheFolder, setServerState, type ManagerState } from './state';

// How often the Rust core is asked what it wrote.
const RUST_POLL_MS = 500;

// - MARK: Rust core bookkeeping: the core writes, this index lists.
export function watchRustCore(s: ManagerState, cycle: number) {
  clearTimeout(s.rustPollTimer);
  const timer = setTimeout(async () => {
    await syncRustCore(s).catch(() => {});
    if (cycle === s.enableCycle && s.serverState.status === 'ready') {
      watchRustCore(s, cycle);
    }
  }, RUST_POLL_MS);
  // under Node a waiting poll must not keep the process alive
  (timer as { unref?: () => void }).unref?.();
  s.rustPollTimer = timer;
}

export function unwatchRustCore(s: ManagerState) {
  clearTimeout(s.rustPollTimer);
  holdRustDownloads(s, []);
}

export async function syncRustCore(s: ManagerState): Promise<void> {
  const cycle = s.enableCycle;
  const sent = ++s.rustSequence;
  const poll = await pollRustCore();
  if (!poll) {
    return;
  }
  const current = cycle === s.enableCycle && s.serverState.status === 'ready';
  // before the reports: listing one must not evict a video being fetched
  if (current) {
    holdRustDownloads(s, poll.busy.map(cacheKeyOfFile));
  }
  poll.reports.forEach((report) => applyRustReport(s, report, sent));
  if (current && s.engine === 'core') {
    await handleCorePoll(s, poll);
  }
  // the core stopped without being told to
  if (current && poll.port !== s.serverState.port) {
    unwatchRustCore(s);
    setServerState(s, { status: 'failed', port: null });
  }
}

function holdRustDownloads(s: ManagerState, keys: string[]) {
  const busy = new Set(keys);
  busy.forEach((key) => {
    if (!s.rustBusy.has(key)) {
      setDownloading(key, true);
    }
  });
  s.rustBusy.forEach((key) => {
    if (!busy.has(key)) {
      setDownloading(key, false);
    }
  });
  s.rustBusy = busy;
}

function applyRustReport(
  s: ManagerState,
  report: RustCoreReport,
  sent: number
) {
  if (report.kind === 'notice') {
    deliverNotice(report);
    return;
  }
  if (report.kind === 'evicted') {
    // the index took the video out and deleted its files: a download of it
    // that is still running must not list it again
    bumpGeneration(cacheKeyOfFile(report.owner));
    report.files.forEach((name) =>
      s.segmentTotalLengths.delete(cacheFolder(s) + name)
    );
    return;
  }
  const key = cacheKeyOfFile(
    report.kind === 'playlist' ? report.file : report.owner
  );
  const removedAt = Math.max(
    s.rustRemovedAt.get(key) ?? 0,
    s.rustRemovedAt.get('') ?? 0
  );
  if (removedAt > sent) {
    return;
  }
  const path = cacheFolder(s) + report.file;
  if (s.indexMode) {
    // The core lists what it wrote: the status is all JavaScript takes.
    if (report.kind === 'playlist') {
      emitCacheStatus(key, report.status);
    }
    return;
  }
  if (report.kind === 'playlist') {
    emitCacheStatus(key, report.status);
    if (report.bytes !== undefined) {
      registerHlsOwner(s, key, path, report.bytes);
    }
    return;
  }
  registerSegmentUnderOwner(s, key, path, report.bytes);
  if (report.total !== undefined) {
    s.segmentTotalLengths.set(path, report.total);
  }
}

// The native call is made before this returns, so every later poll is
// answered after the core has dropped the video.
export function cancelRustWrites(
  s: ManagerState,
  playlistFile: string,
  listed: boolean
): Promise<string[]> {
  s.rustRemovedAt.set(
    playlistFile && cacheKeyOfFile(playlistFile),
    ++s.rustSequence
  );
  return cancelInRustCore(playlistFile, listed);
}

export async function unlinkIfThere(
  s: ManagerState,
  paths: string[]
): Promise<void> {
  await Promise.all(
    paths.map(async (path) => {
      s.segmentTotalLengths.delete(path);
      try {
        await s.storage.unlinkFile(path);
      } catch (_error) {
        // named, but never written or already deleted
      }
    })
  );
}

// The files the core named for a removed video, and the entries of the
// playlists among them (the variants of a removed master).
export async function deleteRustFiles(
  s: ManagerState,
  names: string[]
): Promise<void> {
  for (const name of names) {
    const key = cacheKeyOfFile(name);
    if (!name.endsWith('.m3u8') || !registryKeys(s).includes(key)) {
      continue;
    }
    const entry = s.memoryCache?.get(key);
    if (entry?.kind === 'hls') {
      s.memoryCache?.syncCache(key);
      await unlinkIfThere(s, entry.segmentPaths);
    }
  }
  await unlinkIfThere(
    s,
    names.map((name) => cacheFolder(s) + name)
  );
}
// END: Rust core bookkeeping

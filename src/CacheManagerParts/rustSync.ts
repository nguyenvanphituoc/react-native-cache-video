import {
  cacheKeyOfFile,
  pollRustCore,
  type RustCoreReport,
} from '../Libs/rustCore';
import { handleCorePoll } from './coreSession';
import { forgetFiles } from './knownFiles';
import { deliverNotice, emitCacheStatus } from './notices';
import { settlePrefetch } from './preCacheDelegate';
import { removeServing, servingManagers } from './serverShare';
import { setServerState, type ManagerState } from './state';

// How often the Rust core is asked what it did.
const RUST_POLL_MS = 500;

// - MARK: What the Rust core reports. It writes and lists by itself:
// JavaScript passes on the statuses and the notices.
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
}

export async function syncRustCore(s: ManagerState): Promise<void> {
  const cycle = s.enableCycle;
  const sent = ++s.rustSequence;
  const poll = await pollRustCore();
  if (!poll) {
    return;
  }
  const current = cycle === s.enableCycle && s.serverState.status === 'ready';
  poll.reports.forEach((report) => applyRustReport(s, report, sent));
  if (current) {
    await handleCorePoll(s, poll);
    await Promise.all(servingManagers().map(settlePrefetch));
  }
  // the core stopped without being told to
  if (current && poll.port !== s.serverState.port) {
    unwatchRustCore(s);
    // every manager it served
    new Set([...servingManagers(), s]).forEach((manager) => {
      removeServing(manager);
      setServerState(manager, { status: 'failed', port: null });
    });
  }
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
    forgetFiles([report.owner, ...report.files]);
    return;
  }
  if (report.kind === 'playlist' && s.rustClearedAt <= sent) {
    emitCacheStatus(cacheKeyOfFile(report.file), report.status);
  }
}

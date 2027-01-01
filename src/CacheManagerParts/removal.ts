import { coreError, removeUrlInCore } from '../Libs/rustCore';
import { clearIndexed } from './indexOwner';
import { forgetFiles, rememberFile } from './knownFiles';
import { indexUnavailable } from './notices';
import { forgetPrefetch, stopPrefetch } from './preCacheDelegate';
import { serverExpected, serverSettled } from './serverWait';
import { coreServes, type ManagerState } from './state';

// How long a removal waits for the server: asked at a mount, or while the app
// is in the background, it runs once the server is there.
const REMOVAL_WAIT_MS = 10_000;

async function waitForServer(s: ManagerState): Promise<void> {
  if (serverExpected(s)) {
    await serverSettled(s, REMOVAL_WAIT_MS);
  }
  if (s.configFailure) {
    throw s.configFailure;
  }
  if (!coreServes(s)) {
    throw indexUnavailable();
  }
}

// The core deletes; JavaScript touches no file. A core that cannot be asked
// changes nothing and says so.
export async function removeCachedVideo(
  s: ManagerState,
  url: string
): Promise<void> {
  if (typeof url !== 'string' || url === '') {
    throw coreError('INVALID_ARGUMENT', 'url: expected a non-empty string', {
      field: 'url',
    });
  }
  forgetPrefetch(s, url);
  rememberFile(url, undefined);
  if (s.configFailure) {
    throw s.configFailure;
  }
  if (!coreServes(s)) {
    await waitForServer(s);
  }
  await removeUrlInCore(url);
}

export async function clearCache(s: ManagerState): Promise<void> {
  stopPrefetch(s);
  forgetFiles();
  if (s.configFailure) {
    throw s.configFailure;
  }
  if (!coreServes(s)) {
    await waitForServer(s);
  }
  return clearIndexed(s);
}

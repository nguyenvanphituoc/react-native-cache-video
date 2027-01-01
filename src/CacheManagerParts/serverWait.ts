import { subscribeServerState } from './readiness';
import type { ManagerState } from './state';

/** Whether a server can still be expected: not failed, and not stopped by its
 * owner. One stopped for the background comes back. */
export function serverExpected(s: ManagerState): boolean {
  return !s.released && !s.configFailure && s.serverState.status !== 'failed';
}

/** Until the server is ready, has failed or was stopped for good, at most
 * `ms`. */
export function serverSettled(s: ManagerState, ms: number): Promise<void> {
  const settled = () =>
    s.serverState.status === 'ready' || s.serverState.status === 'failed';
  if (settled()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined;
    const done = () => {
      clearTimeout(timer);
      unsubscribe?.();
      resolve();
    };
    const timer = setTimeout(done, ms);
    unsubscribe = subscribeServerState(() => {
      if (settled()) {
        done();
      } else if (s.released) {
        // The provider stops and starts again in one go: look once it is done.
        setTimeout(() => {
          if (s.released) {
            done();
          }
        }, 0);
      }
    });
  });
}

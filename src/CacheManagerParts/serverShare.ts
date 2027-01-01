import type { ManagerState } from './state';

// - MARK: One native server per app, however many managers (IOC-08). The
// managers it serves, the one that polls it first; and a start on its way,
// which another manager waits for instead of replacing its server.
const serving = new Set<ManagerState>();
let starting: { by: ManagerState; done: Promise<void> } | undefined;

export const servingManagers = (): ManagerState[] => [...serving];

export const serverOwner = (): ManagerState | undefined => servingManagers()[0];

export function addServing(s: ManagerState): void {
  serving.add(s);
}

export function removeServing(s: ManagerState): boolean {
  return serving.delete(s);
}

// A native start answers at once; one that does not is not waited for.
const START_WAIT_MS = 1000;

const startOfAnother = (s: ManagerState): Promise<void> | undefined =>
  starting && starting.by !== s ? starting.done : undefined;

/** Waits while another manager starts the server. */
export async function othersStarted(s: ManagerState): Promise<void> {
  for (let other = startOfAnother(s); other; other = startOfAnother(s)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = await Promise.race([
      other.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), START_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (late) {
      return;
    }
  }
}

export const startUnderWay = (s: ManagerState): boolean =>
  startOfAnother(s) !== undefined;

/** Says `s` is starting the server; the result says it no longer is. */
export function claimStart(s: ManagerState): () => void {
  let finish = () => {};
  const claim = {
    by: s,
    done: new Promise<void>((resolve) => {
      finish = resolve;
    }),
  };
  starting = claim;
  return () => {
    if (starting === claim) {
      starting = undefined;
    }
    finish();
  };
}

export function resetServing(): void {
  serving.clear();
  starting = undefined;
}

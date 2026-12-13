/** Shared fixtures of the cache-key-policy tests: the URLs and the prefetch fakes. */
import { type VerifiedWriteRepo } from '../Provider/PrefetchWindow';
import type { PrefetchAwareSessionTask } from '../Libs/session';

export const b64 = (text: string) =>
  Buffer.from(text, 'utf8').toString('base64');

export const BASE_URL = 'https://cdn.example.com/videos/big-buck-bunny.mp4';
export const OTHER_HOST_URL =
  'https://other-cdn.example.com/videos/big-buck-bunny.mp4';
// ---------------------------------------------------------------------------
// TASK-003 — a configured module-level default reaches existing, UNEDITED
// call sites in ProxyCacheManager.ts and PrefetchWindow.ts (INV-01/02/03).
// ---------------------------------------------------------------------------
export type FakeRepo = VerifiedWriteRepo & {
  writeTemp: jest.Mock;
  verifyAndPromote: jest.Mock;
};

export function createFakeRepo(): FakeRepo {
  return {
    writeTemp: jest.fn(async (_url: string, key: string) => ({
      tempPath: `/mock/tmp/${key}.part`,
      contentLength: 10,
    })),
    verifyAndPromote: jest.fn(async (tempPath: string) => ({
      promoted: true,
      finalPath: tempPath.replace(/\.part$/, ''),
    })),
  };
}

export function createFakeSession(): PrefetchAwareSessionTask & {
  dataTask: jest.Mock;
} {
  return {
    dataTask: jest.fn(async () => ({
      data: '',
      respInfo: { status: 200, headers: {} },
    })),
    cancelTask: jest.fn(),
    cancelAllTask: jest.fn(),
    isBusy: jest.fn(() => false),
    markPrefetch: jest.fn(),
  } as any;
}

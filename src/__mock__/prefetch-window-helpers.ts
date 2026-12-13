/** Shared fakes and helpers of the prefetch-window tests. */
import { type VerifiedWriteRepo } from '../Provider/PrefetchWindow';
import type { PrefetchAwareSessionTask } from '../Libs/session';

export const b64 = (text: string) =>
  Buffer.from(text, 'utf8').toString('base64');

export function buildPlaylist(segmentCount: number): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
  for (let i = 0; i < segmentCount; i++) {
    lines.push('#EXTINF:10.0,');
    lines.push(`seg${i}.ts`);
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

export type FakeSession = PrefetchAwareSessionTask & {
  dataTask: jest.Mock;
  cancelTask: jest.Mock;
  cancelAllTask: jest.Mock;
  isBusy: jest.Mock;
  markPrefetch: jest.Mock;
};

export function createFakeSession(): FakeSession {
  return {
    dataTask: jest.fn(async () => ({
      data: '',
      respInfo: { status: 200, headers: {} },
    })) as any,
    cancelTask: jest.fn(),
    cancelAllTask: jest.fn(),
    isBusy: jest.fn(() => false),
    markPrefetch: jest.fn(),
  };
}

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

// Pure-microtask wait helper — every code path exercised here (besides the
// explicit isBusy()-poll tests, which use jest fake timers instead) settles
// through plain promise chains, never a real timer.
export async function waitFor(
  predicate: () => boolean,
  maxTicks = 200
): Promise<void> {
  for (let i = 0; i < maxTicks && !predicate(); i++) {
    await Promise.resolve();
  }
}

/** android-streamed-download — byte-range coverage and UC-CancelAndroidDownload. */
import { Platform } from 'react-native';
import { contentLengthOf } from '../Libs/verifiedWrite';
import { resetTestHarness } from '../__mock__/harness';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import {
  makeSession,
  startAndroidDownload,
} from '../__mock__/android-streamed-download-helpers';

const originalPlatformOS = Platform.OS;

beforeAll(() => {
  // Every scenario in this file is Android-only (UC-StreamAndroidDownload /
  // UC-CancelAndroidDownload both gate on Platform.OS === 'android'). Jest's
  // react-native preset defaults to 'ios' (haste.defaultPlatform) — flip it
  // for this file's module registry only (jest sandboxes each test file, so
  // this never leaks to any other suite).
  (Platform as { OS: string }).OS = 'android';
});

afterAll(() => {
  (Platform as { OS: string }).OS = originalPlatformOS;
});

beforeEach(() => {
  resetTestHarness();
});

describe('UC-StreamAndroidDownload — byte-range (ranged) request coverage (R4 regression)', () => {
  it("a Range-headers Android call forwards the Range header and returns the origin's real 206 status + Content-Range", async () => {
    NativeProxyMock.__setDownloadResponse({
      status: 206,
      headers: {
        'content-length': '100',
        'Content-Range': 'bytes 0-99/1000',
      },
      contentLength: 100,
      contentRange: 'bytes 0-99/1000',
    });

    const session = makeSession();
    const res = await startAndroidDownload(
      session,
      'https://example.com/ranged.mp4',
      '/tmp/ranged.mp4.part',
      { Range: 'bytes=0-99' }
    );

    const call = NativeProxyMock.downloadToFile.mock.calls[0] as any[];
    expect(JSON.parse(call[1] as string)).toEqual({ Range: 'bytes=0-99' });

    expect(res.respInfo.status).toBe(206);
    expect(res.respInfo.headers['Content-Range']).toBe('bytes 0-99/1000');
    expect(contentLengthOf(res.respInfo.headers)).toBe(100);
  });
});

describe('UC-CancelAndroidDownload — TS-INV-04: cancellation is scoped to its own requestId', () => {
  it('cancelling one of two concurrent downloads for the SAME url rejects only that one — the other resolves untouched (D1: INV-04)', async () => {
    const session = makeSession();
    const url = 'https://example.com/same-url.mp4';

    const first = session.dataTask(url, {
      fileCache: true,
      path: '/tmp/first.mp4.part',
    });
    const second = session.dataTask(url, {
      fileCache: true,
      path: '/tmp/second.mp4.part',
    });

    first.cancel();

    await expect(first).rejects.toThrow(/cancel/i);
    const res = await second;
    expect(res.respInfo.status).toBe(200);
    expect(res.path()).toBe('/tmp/second.mp4.part');
  });
});

describe('UC-CancelAndroidDownload — TS-INV-06: cancel-after-completion and cancel-never-started are no-ops', () => {
  it('cancelling an already-completed download does not throw (D1: INV-06)', async () => {
    const session = makeSession();
    const task = startAndroidDownload(
      session,
      'https://example.com/done.mp4',
      '/tmp/done.mp4.part'
    );
    await task;

    expect(() => task.cancel()).not.toThrow();
  });

  it('cancelling a url with no in-flight download is a no-op that never reaches the native module (D1: INV-06)', () => {
    const session = makeSession();
    expect(() =>
      session.cancelTask('https://example.com/never-started.mp4')
    ).not.toThrow();
    expect(NativeProxyMock.cancelDownload).not.toHaveBeenCalled();
  });
});

describe('UC-CancelAndroidDownload — TS-ERR-CANCEL_NO_TRACKED_CALL', () => {
  it("cancelling an unknown/already-settled requestId resolves as a no-op — the wrapper's .cancel() callback fires with no error (D2)", async () => {
    const session = makeSession();
    const task = startAndroidDownload(
      session,
      'https://example.com/settled.mp4',
      '/tmp/settled.mp4.part'
    );
    await task;

    const cancelCallback = jest.fn();
    task.cancel(cancelCallback);
    await new Promise((resolve) => setImmediate(resolve));

    expect(cancelCallback).toHaveBeenCalledWith(undefined);
  });
});

describe('UC-CancelAndroidDownload — TS-REQ-requestId-missing', () => {
  it('calling .cancel() synchronously, before any await, never throws — the wrapper assigns requestId before the task is ever returned (D3)', async () => {
    const session = makeSession();
    const task = startAndroidDownload(
      session,
      'https://example.com/immediate.mp4',
      '/tmp/immediate.mp4.part'
    );

    expect(() => task.cancel()).not.toThrow();

    await task.catch(() => {});
  });
});

describe('UC-CancelAndroidDownload — TS-NOGO-03: no cross-download effect (BDD: cancellation aborts and no file is promoted)', () => {
  it('cancelling one in-flight download rejects only it — a different, still-completing download resolves with exactly its own scripted respInfo, untouched (D4)', async () => {
    const session = makeSession();

    const cancelled = session.dataTask('https://example.com/a.mp4', {
      fileCache: true,
      path: '/tmp/a.mp4.part',
    });
    const untouched = session.dataTask('https://example.com/b.mp4', {
      fileCache: true,
      path: '/tmp/b.mp4.part',
    });

    cancelled.cancel();

    await expect(cancelled).rejects.toThrow(/cancel/i);
    const res = await untouched;
    expect(res.respInfo.status).toBe(200);
    expect(res.path()).toBe('/tmp/b.mp4.part');
  });

  it('mid-transfer cancel rejects the StatefulPromise with a cancellation reason before it ever resolves — no promote path is reached (BDD)', async () => {
    const session = makeSession();
    const url = 'https://example.com/mid-transfer.mp4';
    const task = startAndroidDownload(
      session,
      url,
      '/tmp/mid-transfer.mp4.part'
    );

    session.cancelTask(url);

    await expect(task).rejects.toThrow(/cancel/i);
  });
});

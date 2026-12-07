import {
  fetchOnHeaders,
  runTimingCheck,
  type TimingDeps,
} from '../../example/src/timing/timingCheck';

function deps(
  overrides: Partial<TimingDeps> = {},
  status?: string,
  key = 'k'
): TimingDeps {
  let t = 0;
  return {
    cacheKey: 'k',
    fetchFn: async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(1),
    }),
    now: () => (t += 10),
    onCacheStatus: (listener) => {
      if (status) listener({ key, status });
      return () => {};
    },
    ...overrides,
  };
}

describe('runTimingCheck', () => {
  it('returns measured times and a miss without a HIT event', async () => {
    const out = await runTimingCheck('http://127.0.0.1:1/x', deps());
    expect(out).toEqual({
      ok: true,
      result: { firstByteMs: 10, totalMs: 20, cache: 'miss' },
    });
  });

  it('reports hit when the status event says HIT', async () => {
    const out = await runTimingCheck('http://127.0.0.1:1/x', deps({}, 'HIT'));
    expect(out.ok && out.result.cache).toBe('hit');
  });

  it('ignores a HIT for another asset', async () => {
    const out = await runTimingCheck(
      'http://127.0.0.1:1/x',
      deps({}, 'HIT', 'other')
    );
    expect(out.ok && out.result.cache).toBe('miss');
  });

  it('fetchOnHeaders resolves at the headers, before the body', async () => {
    const xhr: any = { open: jest.fn(), send: jest.fn() };
    const pending = fetchOnHeaders('http://127.0.0.1:1/x', () => xhr);
    xhr.readyState = 2;
    xhr.status = 200;
    xhr.onreadystatechange();
    const response = await pending;
    expect(response.ok).toBe(true);

    let done = false;
    const body = response.arrayBuffer().then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    xhr.onload();
    await body;
    expect(done).toBe(true);
  });

  it('TS-INV-01: a failing fetch returns an error and no numbers', async () => {
    const out = await runTimingCheck(
      'http://127.0.0.1:1/x',
      deps({
        fetchFn: async () => {
          throw new Error('boom');
        },
      })
    );
    expect(out).toEqual({ ok: false, error: 'TIMING_FAILED', message: 'boom' });
    expect(out).not.toHaveProperty('result');
  });

  it('a non-ok response is an error with no numbers', async () => {
    const out = await runTimingCheck(
      'http://127.0.0.1:1/x',
      deps({
        fetchFn: async () => ({
          ok: false,
          status: 502,
          arrayBuffer: async () => new ArrayBuffer(0),
        }),
      })
    );
    expect(out.ok).toBe(false);
  });
});

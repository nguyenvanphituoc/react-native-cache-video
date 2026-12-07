import {
  runTimingCheck,
  type TimingDeps,
} from '../../example/src/timing/timingCheck';

function deps(
  overrides: Partial<TimingDeps> = {},
  status?: string
): TimingDeps {
  let t = 0;
  return {
    fetchFn: async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(1),
    }),
    now: () => (t += 10),
    onCacheStatus: (listener) => {
      if (status) listener({ key: 'k', status });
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

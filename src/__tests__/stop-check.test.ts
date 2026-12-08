import {
  describeOutcome,
  runStopCheck,
  type StopCheckDeps,
} from '../../example/src/stopCheck/stopCheck';

// A held request the test settles by hand, and a server that records its calls.
function harness(overrides: Partial<StopCheckDeps> = {}) {
  let answer!: (status: number) => void;
  let drop!: (error: Error) => void;
  const response = new Promise<number>((resolve, reject) => {
    answer = resolve;
    drop = reject;
  });
  const calls: string[] = [];
  const deps: StopCheckDeps = {
    sendRequest: () => response,
    waitUntilAccepted: async () => {},
    stopServer: () => {
      calls.push('stop');
      answer(503);
    },
    startServer: async () => {
      calls.push('start');
    },
    // short delays elapse at once; the 10 second limits only after the others
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms / 1000)),
    ...overrides,
  };
  return { deps, calls, answer, drop };
}

const never = () => new Promise<never>(() => {});

describe('runStopCheck', () => {
  it('passes on 503 for the waiting request and a restarted server', async () => {
    const { deps, calls } = harness();
    const outcome = await runStopCheck(deps);
    expect(outcome).toEqual({ ok: true, status: 503, serverReadyAgain: true });
    expect(calls).toEqual(['stop', 'start']);
    expect(describeOutcome(outcome)).toBe(
      'waiting request answered 503; server ready again'
    );
  });

  it('fails ANSWERED_EARLY, naming the status, even when it is 503', async () => {
    const { deps, calls, answer } = harness({
      waitUntilAccepted: async () => answer(503),
    });
    const outcome = await runStopCheck(deps);
    expect(outcome).toMatchObject({
      ok: false,
      error: 'ANSWERED_EARLY',
      status: 503,
      serverReadyAgain: true,
    });
    expect(calls).toEqual(['start']);
    expect(describeOutcome(outcome)).toBe(
      'stop check failed: answered 503 before the stop'
    );
  });

  it('fails NOT_503 when the stop is followed by another status', async () => {
    const { deps, answer } = harness({ stopServer: () => answer(200) });
    const outcome = await runStopCheck(deps);
    expect(outcome).toMatchObject({
      ok: false,
      error: 'NOT_503',
      status: 200,
      serverReadyAgain: true,
    });
    expect(describeOutcome(outcome)).toContain('200');
  });

  it('fails NOT_503 when the request is never answered', async () => {
    const { deps, calls } = harness({
      sendRequest: never,
      stopServer: () => {},
    });
    const outcome = await runStopCheck(deps);
    expect(outcome).toMatchObject({
      ok: false,
      error: 'NOT_503',
      status: 'no answer',
      serverReadyAgain: true,
    });
    expect(calls).toEqual(['start']);
  });

  it('fails NOT_RESTARTED when the server is never ready again', async () => {
    const { deps } = harness({ startServer: never });
    const outcome = await runStopCheck(deps);
    expect(outcome).toMatchObject({
      ok: false,
      error: 'NOT_RESTARTED',
      status: 503,
      serverReadyAgain: false,
    });
    expect(describeOutcome(outcome)).toContain('not ready again');
  });

  it('fails NOT_RESTARTED when the start rejects', async () => {
    const { deps } = harness({
      startServer: async () => {
        throw new Error('PORT_BIND_FAILED');
      },
    });
    const outcome = await runStopCheck(deps);
    expect(outcome).toMatchObject({ ok: false, error: 'NOT_RESTARTED' });
  });

  it('starts the server again when the stop throws', async () => {
    const { deps, calls } = harness({
      stopServer: () => {
        throw new Error('stop exploded');
      },
    });
    const outcome = await runStopCheck(deps);
    expect(calls).toEqual(['start']);
    expect(outcome).toMatchObject({ ok: false, serverReadyAgain: true });
    expect(describeOutcome(outcome)).toContain('stop exploded');
  });

  it('starts the server again when the request throws', async () => {
    const { deps, calls } = harness({
      sendRequest: () => {
        throw new Error('no address');
      },
    });
    const outcome = await runStopCheck(deps);
    expect(calls).toEqual(['start']);
    expect(outcome).toMatchObject({ ok: false, serverReadyAgain: true });
    expect(describeOutcome(outcome)).toContain('no address');
  });

  it('fails when the request breaks instead of being answered', async () => {
    const { deps, drop } = harness({
      stopServer: () => drop(new Error('connection lost')),
    });
    const outcome = await runStopCheck(deps);
    expect(outcome).toMatchObject({
      ok: false,
      error: 'NOT_503',
      status: 'no answer',
    });
    expect(describeOutcome(outcome)).toContain('connection lost');
  });

  it('does not stop the server for a request the proxy never accepted', async () => {
    const { deps, calls } = harness({ waitUntilAccepted: never });
    const outcome = await runStopCheck(deps);
    expect(calls).toEqual(['start']);
    expect(outcome).toMatchObject({ ok: false, status: 'no answer' });
    expect(describeOutcome(outcome)).toContain('never reached the proxy');
  });
});

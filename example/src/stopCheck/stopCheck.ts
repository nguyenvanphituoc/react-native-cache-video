// Stop check: a request that is still waiting for its origin must be answered
// 503 when the server stops, and the server must come back. A pure helper with
// injected collaborators, so it runs without a device.

export type StopCheckError = 'ANSWERED_EARLY' | 'NOT_503' | 'NOT_RESTARTED';

export type StopCheckOutcome = {
  status: number | 'no answer';
  serverReadyAgain: boolean;
} & ({ ok: true } | { ok: false; error: StopCheckError; seen: string });

export type StopCheckDeps = {
  // sends the request whose origin never answers; resolves with its status
  sendRequest: () => Promise<number>;
  // resolves once the proxy has accepted that request; called before it is sent
  waitUntilAccepted: () => Promise<void>;
  stopServer: () => void;
  // resolves once the server is ready again
  startServer: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
};

const LIMIT_MS = 10000;
// how long an accepted request must stay unanswered before the stop
const STILL_WAITING_MS = 500;

type Answer = { status: number } | { lost: string };

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : `${error}`;

export async function runStopCheck(
  deps: StopCheckDeps
): Promise<StopCheckOutcome> {
  const after = <T>(ms: number, value: T) => deps.sleep(ms).then(() => value);

  let status: number | 'no answer' = 'no answer';
  let failure: { error: StopCheckError; seen: string } | undefined;
  let serverReadyAgain = false;

  const early = (answer: Answer) => {
    if ('status' in answer) {
      status = answer.status;
    }
    failure = {
      error: 'ANSWERED_EARLY',
      seen:
        'status' in answer
          ? `answered ${answer.status} before the stop`
          : `request failed before the stop (${answer.lost})`,
    };
  };
  const not503 = (seen: string) => {
    failure = { error: 'NOT_503', seen };
  };

  const probe = async () => {
    const accepted = deps.waitUntilAccepted().then(() => 'accepted' as const);
    const answer: Promise<Answer> = deps.sendRequest().then(
      (code) => ({ status: code }),
      (error) => ({ lost: messageOf(error) })
    );

    const first = await Promise.race([
      accepted,
      answer,
      after(LIMIT_MS, 'timeout' as const),
    ]);
    if (first === 'timeout') {
      return not503('the request never reached the proxy');
    }
    if (first !== 'accepted') {
      return early(first);
    }
    const settled = await Promise.race([
      answer,
      after(STILL_WAITING_MS, undefined),
    ]);
    if (settled) {
      return early(settled);
    }

    deps.stopServer();

    const final = await Promise.race([answer, after(LIMIT_MS, undefined)]);
    if (!final) {
      return not503(`no answer within ${LIMIT_MS / 1000}s of the stop`);
    }
    if ('lost' in final) {
      return not503(`request failed after the stop (${final.lost})`);
    }
    status = final.status;
    if (final.status !== 503) {
      return not503(`waiting request answered ${final.status}`);
    }
  };

  try {
    await probe();
  } catch (error) {
    not503(`the check threw (${messageOf(error)})`);
  } finally {
    // the check never leaves the server stopped, whatever happened above
    try {
      serverReadyAgain = await Promise.race([
        deps.startServer().then(() => true),
        after(LIMIT_MS, false),
      ]);
    } catch {
      serverReadyAgain = false;
    }
  }

  if (!serverReadyAgain) {
    const seen = 'server not ready again';
    failure = failure
      ? { ...failure, seen: `${failure.seen}; ${seen}` }
      : { error: 'NOT_RESTARTED', seen };
  }

  return failure
    ? { ok: false, status, serverReadyAgain, ...failure }
    : { ok: true, status, serverReadyAgain };
}

export function describeOutcome(outcome: StopCheckOutcome): string {
  return outcome.ok
    ? 'waiting request answered 503; server ready again'
    : `stop check failed: ${outcome.seen}`;
}

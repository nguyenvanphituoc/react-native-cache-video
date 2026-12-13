import type {
  CoreConfig,
  CoreEvictionRequest,
  CoreLogEvent,
  CoreLogLevel,
} from '../../types/type';
import { CacheVideoHttpProxy } from '../nativeProxy';
import { nativeAnswer } from './native';

const LEVEL_RANK: { [level in string]?: number } = {
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

/** Whether an event of `level` is wanted under the configured `setting`. */
export function logWanted(setting: CoreLogLevel, level: string): boolean {
  return (
    setting !== 'off' && (LEVEL_RANK[level] ?? 5) <= (LEVEL_RANK[setting] ?? 0)
  );
}

type PolicyFn = NonNullable<CoreConfig['cache']>['chooseVictims'];

/** An event the JavaScript side makes: the time and module are added. */
export interface CoreLogInput {
  level: CoreLogEvent['level'];
  event: string;
  [field: string]: unknown;
}

/**
 * Gives one eviction request to the developer's policy and sends its answer
 * back with the request id. A policy that throws gets no reply (the core's
 * fallback decides); any other answer is sent as it is and the core accepts or
 * refuses it. What goes wrong becomes a log event through `log`.
 */
export async function answerEviction(
  request: CoreEvictionRequest,
  choose: NonNullable<PolicyFn>,
  log: (event: CoreLogInput) => void
): Promise<void> {
  let victims: unknown;
  try {
    victims = await choose(
      request.candidates.map((candidate) => ({ ...candidate })),
      request
    );
  } catch (error) {
    log({
      level: 'warn',
      event: 'eviction_policy_threw',
      requestId: request.id,
      message: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  if (!Array.isArray(victims) || !victims.every((v) => typeof v === 'string')) {
    log({
      level: 'warn',
      event: 'eviction_policy_invalid',
      requestId: request.id,
      reason: 'the answer is not a list of keys',
    });
  } else {
    const known = new Set(request.candidates.map((candidate) => candidate.key));
    const unknown = victims.filter((key) => !known.has(key));
    if (unknown.length > 0) {
      log({
        level: 'warn',
        event: 'eviction_policy_invalid',
        requestId: request.id,
        reason: 'keys that are not candidates',
        keys: unknown,
      });
    }
  }
  const payload = JSON.stringify(victims === undefined ? null : victims);
  let answer: Record<string, unknown>;
  try {
    answer = await nativeAnswer(() =>
      CacheVideoHttpProxy.rustEvictionReply(request.id, payload ?? 'null')
    );
  } catch (error) {
    log({
      level: 'warn',
      event: 'eviction_reply_failed',
      requestId: request.id,
      message: (error as Error).message,
    });
    return;
  }
  if (answer.code === -8) {
    log({
      level: 'warn',
      event: 'eviction_reply_dropped',
      requestId: request.id,
    });
  } else if (answer.code === -9) {
    log({
      level: 'warn',
      event: 'eviction_reply_rejected',
      requestId: request.id,
    });
  }
}

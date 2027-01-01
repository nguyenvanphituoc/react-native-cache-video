import { CacheVideoHttpProxy } from '../nativeProxy';
import type {
  CoreAccessBatchItem,
  CoreCandidate,
  CoreEvictionRequest,
  CoreLogEvent,
} from '../../types/type';
import { isCacheFileName, isSize, LOG_LEVELS, parseJson } from './guards';

/** Something the core did. `file` and `owner` are file names in the cache
 * folder; `owner` is the playlist file of the video the file belongs to. */
export type RustCoreReport =
  | {
      kind: 'playlist';
      file: string;
      status: 'MISS' | 'STALE-FALLBACK';
      /** Present when the file is there to be listed. */
      bytes?: number;
    }
  | {
      kind: 'file';
      owner: string;
      file: string;
      bytes: number;
      /** For a part of a resource: the length of the whole of it. */
      total?: number;
    }
  // The index evicted a video: its playlist or main file, and every file it
  // deleted. Only while the core's index runs.
  | { kind: 'evicted'; owner: string; files: string[]; bytes: number }
  // Something the index has to tell, once per `id`.
  | { kind: 'notice'; id: number; code: string; detail?: string };

export interface RustCorePoll {
  /** 0 when the core no longer serves. */
  port: number;
  reports: RustCoreReport[];
  /** A request for the developer's policy, once per request. */
  evictionRequest?: CoreEvictionRequest;
  /** The reads of each video since the last poll. */
  accessBatch?: CoreAccessBatchItem[];
  /** The events of the core's ring, and the total pushed out of it. */
  log?: { events: CoreLogEvent[]; lost: number };
}

export function isReport(value: unknown): value is RustCoreReport {
  const report = value as { [key in string]?: unknown } | null;
  if (report?.kind === 'evicted') {
    return (
      isCacheFileName(report.owner) &&
      Array.isArray(report.files) &&
      report.files.every(isCacheFileName) &&
      isSize(report.bytes)
    );
  }
  if (report?.kind === 'notice') {
    return (
      typeof report.code === 'string' &&
      report.code !== '' &&
      isSize(report.id) &&
      (report.detail === undefined || typeof report.detail === 'string')
    );
  }
  if (!report || !isCacheFileName(report.file)) {
    return false;
  }
  if (report.kind === 'playlist') {
    return (
      (report.status === 'MISS' || report.status === 'STALE-FALLBACK') &&
      (report.bytes === undefined || isSize(report.bytes))
    );
  }
  return (
    report.kind === 'file' &&
    isCacheFileName(report.owner) &&
    isSize(report.bytes) &&
    (report.total === undefined || isSize(report.total))
  );
}

/** What the core did since the last call; `undefined` when it cannot say.
 * Never rejects. A report with a missing or wrong field is left out. */
export async function pollRustCore(): Promise<RustCorePoll | undefined> {
  try {
    const answer = parseJson(await CacheVideoHttpProxy.rustPoll());
    if (!answer || !isSize(answer.port)) {
      return undefined;
    }
    const poll: RustCorePoll = {
      port: answer.port,
      reports: Array.isArray(answer.reports)
        ? answer.reports.filter(isReport)
        : [],
    };
    const request = toEvictionRequest(answer.evictionRequest);
    if (request) {
      poll.evictionRequest = request;
    }
    if (Array.isArray(answer.accessBatch)) {
      poll.accessBatch = answer.accessBatch.filter(isAccessItem);
    }
    const log = toLog(answer.log);
    if (log) {
      poll.log = log;
    }
    return poll;
  } catch (error) {
    return undefined;
  }
}

// - MARK: What the poll carries besides reports
function isAccessItem(value: unknown): value is CoreAccessBatchItem {
  const item = value as { [key in string]?: unknown } | null;
  return (
    !!item &&
    typeof item.key === 'string' &&
    item.key !== '' &&
    isSize(item.count)
  );
}

function isCandidate(value: unknown): value is CoreCandidate {
  const item = value as { [key in string]?: unknown } | null;
  return (
    !!item &&
    typeof item.key === 'string' &&
    item.key !== '' &&
    isSize(item.size) &&
    isSize(item.count) &&
    isSize(item.lastAccess)
  );
}

function toEvictionRequest(value: unknown): CoreEvictionRequest | undefined {
  const request = value as { [key in string]?: unknown } | null;
  if (!request || !isSize(request.id) || !Array.isArray(request.candidates)) {
    return undefined;
  }
  return {
    id: request.id,
    policy: typeof request.policy === 'string' ? request.policy : '',
    capacity: isSize(request.capacity) ? request.capacity : 0,
    entries: isSize(request.entries) ? request.entries : 0,
    bytes: isSize(request.bytes) ? request.bytes : 0,
    candidates: request.candidates.filter(isCandidate),
    protected: Array.isArray(request.protected)
      ? request.protected.filter((key) => typeof key === 'string')
      : [],
  };
}

function toLog(
  value: unknown
): { events: CoreLogEvent[]; lost: number } | undefined {
  const log = value as { [key in string]?: unknown } | null;
  if (!log || !Array.isArray(log.events)) {
    return undefined;
  }
  const events: CoreLogEvent[] = [];
  log.events.forEach((raw) => {
    const event = raw as { [key in string]?: unknown } | null;
    if (
      event &&
      typeof event.event === 'string' &&
      typeof event.level === 'string' &&
      LOG_LEVELS.includes(event.level)
    ) {
      events.push({
        ...event,
        ts:
          typeof event.ts === 'number' || typeof event.ts === 'string'
            ? event.ts
            : 0,
        module: typeof event.module === 'string' ? event.module : 'core',
      } as CoreLogEvent);
    }
  });
  return { events, lost: isSize(log.lost) ? log.lost : 0 };
}

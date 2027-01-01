import type {
  CoreConfig,
  CoreCandidate,
  CoreDumpEntry,
  CoreEvictionRequest,
  CoreLogEvent,
} from 'react-native-cache-video';
import { EVICTION_TIMEOUT_MS, MAX_VIDEOS, ORIGIN } from './shared';

// The one configuration of both host apps.
export function coreOnlyConfig(
  onLog: (event: CoreLogEvent) => void,
  onPolicy: (request: CoreEvictionRequest, victims: string[]) => void,
  extra: Record<string, unknown> = {}
): CoreConfig {
  return {
    cache: {
      maxVideos: MAX_VIDEOS,
      // the policy of the app: the largest video goes first (the built-in
      // policy would take the one used longest ago)
      chooseVictims: (candidates: CoreCandidate[], request) => {
        const need = Math.max(1, request.entries - request.capacity);
        const victims = [...candidates]
          .sort((a, b) => b.size - a.size)
          .slice(0, need)
          .map((candidate) => candidate.key);
        onPolicy(request, victims);
        return victims;
      },
    },
    prefetch: { window: 3, concurrency: 1, runInBackground: true },
    // the test origin is on this device
    origin: { allowPrivateHosts: ['127.0.0.1'] },
    keyRules: [{ rule: 'dropParams', params: ['token'] }],
    logging: {
      level: 'info',
      ringSize: 256,
      evictionTimeoutMs: EVICTION_TIMEOUT_MS,
      onLog,
    },
    ...extra,
  };
}

export type Banner = { code: string; message: string };

export const VIDEOS = [
  `${ORIGIN}/ts/index.m3u8`,
  `${ORIGIN}/fmp4/index.m3u8`,
  `${ORIGIN}/byterange/index.m3u8`,
];
export const MP4 = `${ORIGIN}/video.mp4`;

export type Shown = {
  log: CoreLogEvent[];
  dump: CoreDumpEntry[];
  explain: string;
};

// what the policy was asked and what it answered, and the app's own states
export const policyCalls = {
  current: [] as { id: number; victims: string[] }[],
};
export const appStates = { current: [] as string[] };

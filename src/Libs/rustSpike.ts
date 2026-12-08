/**
 * Spike only, not a public API: start the Rust core and drive the playback check
 * the example app shows. The screen supplies the player's seek and the request
 * function; the steps and what is shown live here.
 *
 * Contract: shapeup/rust-core-spike/spec/contracts/rust-core.contract.md
 * States and marks: shapeup/rust-core-spike/spec/ux-behavior.md
 */
import { CacheVideoHttpProxy } from './httpProxy';

export const rustSpikeStart = async (
  certificateUrl: string
): Promise<{ port: number; certificate: string }> =>
  CacheVideoHttpProxy.rustSpikeStart(certificateUrl);

export type RustSpikeState = 'idle' | 'loading' | 'success' | 'error';
export type RustSpikeSource = 'hls' | 'mp4';

export type RustSpikeView = {
  readout: string;
  readoutState: RustSpikeState;
  playerState: RustSpikeState;
  /** Set together with `uri`; both absent until the server has a port. */
  source?: RustSpikeSource;
  uri?: string;
};

export const RUST_SPIKE_IDLE: RustSpikeView = {
  readout: 'rust: not started',
  readoutState: 'idle',
  playerState: 'idle',
};

export const RUST_SPIKE_SEEK_TARGET_SECONDS = 10;
// a seek that only lands on the target is not playback: ask for 1 s beyond it
const PROGRESS_PAST_TARGET_SECONDS = 1;

const FILES: Record<RustSpikeSource, string> = {
  hls: 'sample/index.m3u8',
  mp4: 'sample/video.mp4',
};

export type RustSpikeDeps = {
  onView: (view: RustSpikeView) => void;
  seek: (seconds: number) => void;
  request: (url: string) => void;
};

/** One run: start, then HLS (play, seek, play on), then the same with the MP4. */
export function createRustSpikeRun({ onView, seek, request }: RustSpikeDeps) {
  let view = RUST_SPIKE_IDLE;
  let origin = '';
  let step: 'waiting' | 'seeking' | 'over' = 'waiting';

  const show = (next: Partial<RustSpikeView>) => {
    view = { ...view, ...next };
    onView(view);
  };
  const mark = (event: string) => request(`${origin}/__mark?${event}`);
  const sourceView = (source: RustSpikeSource): Partial<RustSpikeView> => ({
    source,
    uri: `${origin}/${FILES[source]}`,
    playerState: 'loading',
  });

  return {
    async start(certificateUrl: string): Promise<void> {
      show({ readout: 'rust: starting', readoutState: 'loading' });
      try {
        const { port, certificate } = await rustSpikeStart(certificateUrl);
        origin = `http://127.0.0.1:${port}`;
        show({
          readout: `rust: port ${port}\ncertificate: ${certificate}`,
          // the server is up either way, so playback still runs
          readoutState: certificate.startsWith('ok') ? 'success' : 'error',
          ...sourceView('hls'),
        });
      } catch (error) {
        const code = (error as { code?: string }).code ?? 'RUST_START_FAILED';
        show({ readout: `rust: failed ${code}`, readoutState: 'error' });
      }
    },

    progress(source: RustSpikeSource, currentTime: number): void {
      // a late event of the previous player must not count for this one
      if (source !== view.source || step === 'over') {
        return;
      }
      if (step === 'waiting') {
        if (currentTime > 0) {
          step = 'seeking';
          mark(`${source}-playing`);
          show({ playerState: 'success' });
          seek(RUST_SPIKE_SEEK_TARGET_SECONDS);
        }
        return;
      }
      if (
        currentTime <
        RUST_SPIKE_SEEK_TARGET_SECONDS + PROGRESS_PAST_TARGET_SECONDS
      ) {
        return;
      }
      mark(`${source}-seek-ok`);
      if (source === 'hls') {
        step = 'waiting';
        show(sourceView('mp4'));
      } else {
        step = 'over';
      }
    },

    error(source: RustSpikeSource, message: string): void {
      if (source !== view.source || view.playerState === 'error') {
        return;
      }
      step = 'over';
      mark(`error-${source}`);
      show({
        readout: `${view.readout}\nplayer: error-${source} ${message}`,
        readoutState: 'error',
        playerState: 'error',
      });
    },
  };
}

// What the native file system and download transport hand back to JavaScript.
// Before 0.8 these came from react-native-blob-util; the shapes are kept so the
// callers that read `respInfo`, `data` and a stat's `size` did not change.

export type Encoding = 'base64' | 'utf8';

export type FileStat = {
  type: 'file' | 'directory';
  /** bytes */
  size: number;
  path: string;
  filename: string;
  /** milliseconds since the epoch */
  lastModified: number;
};

export type DownloadResponse = {
  taskId: string;
  /** `path`: the body was written to `path()`; `base64`: `data` is the body. */
  type: 'path' | 'base64';
  data: string;
  path: () => string | undefined;
  respInfo: { status: number; headers: Record<string, string> };
  /** Never set by the native transport, which rejects instead; a test double may set it. */
  error?: unknown;
};

export type StatefulPromise<T> = Promise<T> & {
  cancel: (callback?: (reason: any) => void) => StatefulPromise<T>;
};

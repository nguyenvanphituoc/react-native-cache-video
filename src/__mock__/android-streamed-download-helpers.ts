/** Shared helpers of the android-streamed-download tests. */
import { SimpleSessionProvider } from '../Libs/session';

export function makeSession(): SimpleSessionProvider {
  return new SimpleSessionProvider();
}

export function startAndroidDownload(
  session: SimpleSessionProvider,
  url: string,
  path: string,
  headers?: Record<string, string>
) {
  return session.dataTask(url, {
    fileCache: true,
    path,
    ...(headers ? { headers } : {}),
  });
}

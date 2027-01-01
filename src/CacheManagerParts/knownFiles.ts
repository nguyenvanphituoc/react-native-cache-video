// Where the core said each video's file is, for the time no server can be
// asked (the app is in the background). Of the app, not of one manager: the
// files are.
const files = new Map<string, string>();

export const knownFile = (url: string): string | undefined => files.get(url);

export function rememberFile(url: string, path: string | undefined): void {
  if (path) {
    files.set(url, path);
  } else {
    files.delete(url);
  }
}

/** Forgets the files called `names`; with none named, every file. */
export function forgetFiles(names?: string[]): void {
  if (!names) {
    files.clear();
    return;
  }
  files.forEach((path, url) => {
    if (names.includes(path.slice(path.lastIndexOf('/') + 1))) {
      files.delete(url);
    }
  });
}

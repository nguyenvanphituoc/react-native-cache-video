// `scripts/origin/server.mjs` on the development machine.
export const ORIGIN = 'http://127.0.0.1:8899';

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function waitFor(
  done: () => boolean,
  ms = 30000
): Promise<boolean> {
  const limit = Date.now() + ms;
  while (!done() && Date.now() < limit) {
    await sleep(100);
  }
  return done();
}

// A proxy address of the Rust core carries its secret, which no log may hold.
export const withoutSecret = (value: string | number) =>
  String(value).replace(/(__rncv_secret=)[0-9a-f]+/g, '$1hidden');

export async function report(values: Record<string, string | number>) {
  const query = Object.entries(values)
    .map(
      ([name, value]) => `${name}=${encodeURIComponent(withoutSecret(value))}`
    )
    .join('&');
  await fetch(`${ORIGIN}/rncv/report?${query}`).catch(() => {});
}

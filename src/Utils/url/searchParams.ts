import { percentDecode, utf8Bytes } from './encoding';

// application/x-www-form-urlencoded, as the URL standard defines it.
function formDecode(input: string): string {
  return percentDecode(input.replace(/\+/g, ' '));
}

function formEncode(input: string): string {
  let out = '';
  for (const b of utf8Bytes(input)) {
    const ch = String.fromCharCode(b);
    if (b === 0x20) {
      out += '+';
    } else if (/[A-Za-z0-9*\-._]/.test(ch)) {
      out += ch;
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

type Init =
  | string
  | Record<string, string>
  | Iterable<readonly [string, string]>
  | undefined;

export class URLSearchParams {
  private list: Array<[string, string]> = [];
  // Set by `URL` so a change here is written back to `url.search`.
  private onChange: (() => void) | undefined;

  constructor(init?: Init, onChange?: () => void) {
    this.onChange = onChange;
    if (typeof init === 'string') {
      this.parse(init);
    } else if (init && typeof (init as any)[Symbol.iterator] === 'function') {
      for (const pair of init as Iterable<readonly [string, string]>) {
        this.list.push([String(pair[0]), String(pair[1])]);
      }
    } else if (init) {
      for (const key of Object.keys(init)) {
        this.list.push([key, String((init as Record<string, string>)[key])]);
      }
    }
  }

  // Replaces the content from a query string; used by `URL` when `search` is set.
  reset(query: string): void {
    this.list = [];
    this.parse(query);
  }

  private parse(query: string): void {
    const text = query.startsWith('?') ? query.slice(1) : query;
    for (const part of text.split('&')) {
      if (part === '') continue;
      const eq = part.indexOf('=');
      const name = eq < 0 ? part : part.slice(0, eq);
      const value = eq < 0 ? '' : part.slice(eq + 1);
      this.list.push([formDecode(name), formDecode(value)]);
    }
  }

  private changed(): void {
    this.onChange && this.onChange();
  }

  append(name: string, value: string): void {
    this.list.push([String(name), String(value)]);
    this.changed();
  }

  delete(name: string): void {
    this.list = this.list.filter(([key]) => key !== name);
    this.changed();
  }

  get(name: string): string | null {
    const found = this.list.find(([key]) => key === name);
    return found ? found[1] : null;
  }

  getAll(name: string): string[] {
    return this.list.filter(([key]) => key === name).map(([, v]) => v);
  }

  has(name: string): boolean {
    return this.list.some(([key]) => key === name);
  }

  set(name: string, value: string): void {
    const key = String(name);
    const next = String(value);
    const first = this.list.findIndex(([k]) => k === key);
    if (first < 0) {
      this.list.push([key, next]);
    } else {
      this.list[first] = [key, next];
      this.list = this.list.filter(([k], i) => k !== key || i === first);
    }
    this.changed();
  }

  sort(): void {
    // stable, by UTF-16 code units, as the standard says
    this.list = this.list
      .map((pair, index) => ({ pair, index }))
      .sort((a, b) =>
        a.pair[0] < b.pair[0]
          ? -1
          : a.pair[0] > b.pair[0]
          ? 1
          : a.index - b.index
      )
      .map(({ pair }) => pair);
    this.changed();
  }

  forEach(callback: (value: string, key: string, parent: this) => void): void {
    for (const [key, value] of this.list.slice()) {
      callback(value, key, this);
    }
  }

  keys(): string[] {
    return this.list.map(([key]) => key);
  }

  values(): string[] {
    return this.list.map(([, value]) => value);
  }

  entries(): Array<[string, string]> {
    return this.list.map(([k, v]) => [k, v]);
  }

  [Symbol.iterator](): Iterator<[string, string]> {
    return this.entries()[Symbol.iterator]();
  }

  toString(): string {
    return this.list
      .map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`)
      .join('&');
  }
}

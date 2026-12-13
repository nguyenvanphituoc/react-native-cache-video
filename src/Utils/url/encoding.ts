// UTF-8 and percent-encoding helpers for the URL parser. Written by hand
// because Hermes has no guaranteed TextEncoder/TextDecoder across the React
// Native versions this library supports.

function pushUtf8(out: number[], cp: number): void {
  const tail = (shift: number) => 0x80 + (Math.floor(cp / shift) % 64);
  if (cp < 0x80) {
    out.push(cp);
  } else if (cp < 0x800) {
    out.push(0xc0 + Math.floor(cp / 64), tail(1));
  } else if (cp < 0x10000) {
    out.push(0xe0 + Math.floor(cp / 4096), tail(64), tail(1));
  } else {
    out.push(0xf0 + Math.floor(cp / 262144), tail(4096), tail(64), tail(1));
  }
}

// A lone surrogate becomes U+FFFD, as the URL standard's UTF-8 encode does.
export function utf8Bytes(input: string): number[] {
  const out: number[] = [];
  for (const ch of input) {
    let cp = ch.codePointAt(0)!;
    if (cp >= 0xd800 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    pushUtf8(out, cp);
  }
  return out;
}

// Lenient decode: a byte that does not start a valid sequence becomes U+FFFD.
export function utf8Decode(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i]!;
    const need = b >= 0xf0 ? 3 : b >= 0xe0 ? 2 : b >= 0xc2 ? 1 : 0;
    const lead = need === 0 ? b : b % (need === 3 ? 8 : need === 2 ? 16 : 32);
    let cp = lead;
    let ok = b < 0x80 || (b >= 0xc2 && b <= 0xf4);
    for (let k = 1; ok && k <= need; k++) {
      const next = bytes[i + k];
      if (next === undefined || next < 0x80 || next >= 0xc0) {
        ok = false;
      } else {
        cp = cp * 64 + (next % 64);
      }
    }
    const minimum = [0, 0x80, 0x800, 0x10000][need]!;
    const surrogate = cp >= 0xd800 && cp <= 0xdfff;
    if (ok && cp >= minimum && cp <= 0x10ffff && !surrogate) {
      out += String.fromCodePoint(cp);
      i += need + 1;
    } else {
      out += '\ufffd';
      i += 1;
    }
  }
  return out;
}

const HEX = '0123456789ABCDEF';

function hexValue(byte: number | undefined): number {
  if (byte === undefined) return -1;
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10;
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10;
  return -1;
}

// Every set encodes controls, space and everything above `~`; `extra` adds the
// characters one component also encodes. An existing `%XX` is left as it is.
export function percentEncode(input: string, extra: string): string {
  let out = '';
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    if (cp > 0x20 && cp < 0x7f && !extra.includes(ch)) {
      out += ch;
      continue;
    }
    const bytes: number[] = [];
    pushUtf8(bytes, cp >= 0xd800 && cp <= 0xdfff ? 0xfffd : cp);
    for (const b of bytes) {
      out += `%${HEX[Math.floor(b / 16)]}${HEX[b % 16]}`;
    }
  }
  return out;
}

export function percentDecode(input: string): string {
  const bytes = utf8Bytes(input);
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    const hi = hexValue(bytes[i + 1]);
    const lo = hexValue(bytes[i + 2]);
    if (b === 0x25 && hi >= 0 && lo >= 0) {
      out.push(hi * 16 + lo);
      i += 2;
    } else {
      out.push(b);
    }
  }
  return utf8Decode(out);
}

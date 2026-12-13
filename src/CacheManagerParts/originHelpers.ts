import { CLOSED_RANGE } from '../Utils/util';

// HTTP/2 origins deliver lowercase header names; a bare ['Content-Type'] lookup
// sends undefined over the bridge as the respond() type param (INV-08).
export function contentTypeOf(
  headers: { [key: string]: string } | undefined,
  fallback: string
): string {
  if (headers) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-type') {
        return headers[key] ?? fallback;
      }
    }
  }
  return fallback;
}

// TASK-005 (UC-RangedCacheHitContentRange step 1): the total resource length
// observed on an origin MISS — ranged fetch prefers the parsed
// `Content-Range`'s own total (the format's authoritative value, e.g.
// "bytes 0-99/1000" -> 1000; "bytes 0-99/*" has no known total, falls
// through), otherwise `Content-Length` (unranged fetch). `null`/absent
// Content-Length is "not observed" -> `undefined` (not 0, not skipped —
// `Content-Length: 0` itself is a valid, falsy-but-real total, TASK-005
// boundary AC).
export function totalLengthFromWriteTemp(
  contentLength: number | null,
  contentRange?: string
): number | undefined {
  if (contentRange) {
    const match = /\/(\d+)\s*$/.exec(contentRange);
    if (match) {
      return Number(match[1]);
    }
  }
  return contentLength === null ? undefined : contentLength;
}

// TASK-007 (UC-RangedCacheHitContentRange step 3a): parse the CURRENT
// request's own Range header — same `bytes=(\d+)-(\d+)` shape
// `absoluteFilePath` (Utils/util.ts) already derives the lookup path from.
// `absoluteFilePath` itself is not reused for this purpose because it returns
// a rewritten PATH, not the parsed offset/end pair the Content-Range response
// header needs. A malformed/missing Range value returns `undefined` ->
// caller falls back to today's plain `200` (R3, no crash).
export function parseCurrentRangeHeader(
  headers: { [key in string]?: string } | undefined
): { offset: number; end: number } | undefined {
  const range = headers?.Range || headers?.range || headers?.RANGE;
  if (!range) {
    return undefined;
  }
  const result = CLOSED_RANGE.exec(range);
  const offset = result?.[1];
  const end = result?.[2];
  if (offset === undefined || end === undefined) {
    return undefined;
  }
  return { offset: Number(offset), end: Number(end) };
}

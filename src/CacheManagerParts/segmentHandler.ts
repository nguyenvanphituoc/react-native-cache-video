import type { ResponseInterface } from '../types/type';
import { HLS_VIDEO_TYPE } from '../Utils/constants';
import { absoluteFilePath, hasUnnamedRange } from '../Utils/util';
import { getGeneration } from '../Libs/pinGenerationGuard';
import { OriginStatusRejectedError } from '../Libs/verifiedWrite';
import {
  byteLengthOfBase64,
  registerSegmentUnderOwner,
  resolveRecordedTotal,
} from './hlsRegistry';
import {
  parseCurrentRangeHeader,
  totalLengthFromWriteTemp,
} from './originHelpers';
import type { ManagerState } from './state';

// TASK-008 (UC-IngestHlsSegment): owner lookup → verified write (temp →
// verify → atomic promote) → append under the owner's CacheEntry
// .segmentPaths/bytes → respond. Always ends in reverseRes.send (R10) —
// the readStream callback runs its own try/catch since the outer try only
// wraps its synchronous invocation.
//
// Segments need no URL-rewrite transform (unlike the playlist), so this uses
// `writeTemp` literally — a native direct-to-disk download (no JS-side base64
// round-trip), matching `PreCacheProvider.prepareSourceMedia`'s
// already-proven pattern. The temp file is read back as base64
// (`systemStorage.read(path, 'base64')`) BEFORE verifyAndPromote settles —
// TASK-008's own implementation note: on a discard (size mismatch / stale
// generation), the player still gets its bytes for THIS request, only the
// registration is skipped.
export async function addSegmentHandler(
  s: ManagerState,
  forUrl: string,
  filePath: string,
  headers: any,
  reverseRes: ResponseInterface
) {
  const systemStorage = s.storage;
  const absFilePath = absoluteFilePath(filePath, headers);
  const ownerKey = s.lastHlsOwnerKey;

  try {
    systemStorage.readStream(absFilePath, async (streamData, streamError) => {
      try {
        if (!streamError) {
          // BUG-2 fix (r2-a1): already on disk, but not necessarily
          // REGISTERED — a prefetched segment lands on disk without ever
          // going through this handler's registration branch below. If an
          // owner asset exists, register this path under it now (idempotent
          // — registerSegmentUnderOwner no-ops on an already-listed path,
          // so a genuine repeat request still does not double-count).
          if (ownerKey) {
            registerSegmentUnderOwner(
              s,
              ownerKey,
              absFilePath,
              byteLengthOfBase64(streamData)
            );
          }

          // TASK-007 (UC-RangedCacheHitContentRange steps 3-5): a total is
          // looked up the SAME way regardless of ownerKey/kind — undefined
          // whenever there is no owner, no recorded total, or the owner is
          // an `hls` entry with nothing on record for THIS segment's own
          // path (R3 fallback is what "undefined" already means, not a
          // separate branch). Only 206 + Content-Range when the CURRENT
          // request also carries a parseable Range header; a non-ranged
          // request or a malformed one never gets a fabricated 206.
          const recordedTotal = resolveRecordedTotal(s, ownerKey, absFilePath);
          const currentRange = parseCurrentRangeHeader(headers);
          if (recordedTotal !== undefined && currentRange) {
            return reverseRes.sendRaw(206, HLS_VIDEO_TYPE, streamData, {
              'Content-Range': `bytes ${currentRange.offset}-${currentRange.end}/${recordedTotal}`,
            });
          }
          return reverseRes.sendRaw(200, HLS_VIDEO_TYPE, streamData);
        }

        const owner = ownerKey ? s.memoryCache?.get(ownerKey) : undefined;
        if (!ownerKey || !owner) {
          // OWNER_ASSET_MISSING (defensive): a segment requested before
          // its playlist was ever ingested.
          return reverseRes.send(404, 'text/plain', 'OWNER_ASSET_MISSING');
        }

        // TASK-005: generation captured from the OWNER key (segments have
        // no registry entry of their own — a whole-asset eviction bumps
        // the owner's generation) BEFORE the download starts.
        //
        // BUG-1 fix (r2-a1): the promote-time CHECK must also key off
        // `ownerKey`, not a segment-local key — a segment's own generation
        // counter is never bumped anywhere (only owner-level keys are
        // bumped, by removeCachedVideo/eviction), so comparing against it
        // could never detect a removal that happened mid-download. Both
        // `writeTemp`'s downloading-mark and `verifyAndPromote`'s
        // checkPromote guard now use `ownerKey` throughout this
        // temp-write/verify window, so a remove/evict that bumps the
        // owner's generation while this segment is in flight is correctly
        // observed and the promote is discarded (no-resurrection, R4).
        const generation = getGeneration(ownerKey);

        let tempPath: string;
        let contentLength: number | null;
        let rawBody: string;
        let originStatus: number;
        let originContentRange: string | undefined;
        try {
          // TASK-003 (UC-RangedSegmentCacheWrite): forward the request
          // headers (Range in particular) so writeTemp derives the same
          // range-suffixed path the read path already uses (INV-01), and
          // capture the origin's real status for the response below.
          const tempResult = await s.cacheFileRepo.writeTemp(forUrl, ownerKey, {
            headers,
          });
          tempPath = tempResult.tempPath;
          contentLength = tempResult.contentLength;
          originStatus = tempResult.status;
          originContentRange = tempResult.contentRange;
          rawBody = await systemStorage
            .read(tempPath, 'base64')
            .catch((readError: unknown) => {
              // verifyAndPromote will not run to release writeTemp's mark
              s.cacheFileRepo.releaseMark(tempResult.tempPath, ownerKey);
              throw readError;
            });
        } catch (fetchError) {
          return reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
        }

        // A partial answer to a range that names no part file (`bytes=0-`,
        // `bytes=-500`, several ranges, an unreadable one) is passed to the
        // player and nothing of it is kept: under the whole file's name it
        // would be taken for the file. A 200 to such a range is the whole
        // file and goes on as before.
        if (originStatus === 206 && hasUnnamedRange(headers)) {
          s.cacheFileRepo.releaseMark(tempPath, ownerKey);
          await systemStorage.unlinkFile(tempPath).catch(() => {});
          return reverseRes.sendRaw(
            originStatus,
            HLS_VIDEO_TYPE,
            rawBody,
            originContentRange
              ? { 'Content-Range': originContentRange }
              : undefined
          );
        }

        let promoteResult;
        try {
          // TASK-003 (UC-OriginErrorRejection): pass the origin's real
          // status so a non-2xx body (TASK-002's gate) is rejected before
          // it can be mistaken for verified media.
          promoteResult = await s.cacheFileRepo.verifyAndPromote(
            tempPath,
            contentLength,
            ownerKey,
            generation,
            originStatus
          );
        } catch (originError) {
          if (originError instanceof OriginStatusRejectedError) {
            // Non-2xx origin response passed through with its real
            // status, not synthesized as 500 — nothing was promoted.
            return reverseRes.send(
              originError.status,
              'text/plain',
              'ORIGIN_ERROR'
            );
          }
          return reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
        }

        // UC-RangedSegmentCacheWrite Step 7 (0.5.0): thread the origin's
        // Content-Range back to the player alongside its status. Without it
        // a 206 is unusable — a player that asked for a range and gets a 206
        // with no Content-Range cannot place the bytes, so seeking breaks.
        // Only sent when the origin actually supplied one (i.e. a genuine
        // ranged response); a plain 200 keeps exactly its pre-0.5.0 headers.
        const rangeHeaders = originContentRange
          ? { 'Content-Range': originContentRange }
          : undefined;

        if (promoteResult.finalPath === null) {
          // AssetDiscarded — the player still needs its bytes for THIS
          // request now; only the registration under the owner is
          // skipped (per TASK-008's implementation note).
          return reverseRes.sendRaw(
            originStatus,
            HLS_VIDEO_TYPE,
            rawBody,
            rangeHeaders
          );
        }

        registerSegmentUnderOwner(
          s,
          ownerKey,
          promoteResult.finalPath,
          byteLengthOfBase64(rawBody)
        );

        // TASK-005/TASK-006 (UC-RangedCacheHitContentRange steps 1-2): a
        // ranged or unranged origin MISS just promoted successfully — stop
        // discarding the total it observed. `kind: 'media'` persists
        // directly on the owning entry (unambiguous, one entry per URL);
        // `kind: 'hls'` persists in the per-segment side map, keyed by
        // THIS segment's own `absFilePath` — never on the shared owner
        // entry (two segments of one playlist hold two different totals).
        const observedTotal = totalLengthFromWriteTemp(
          contentLength,
          originContentRange
        );
        if (observedTotal !== undefined) {
          if (owner.kind === 'media') {
            s.memoryCache?.put(ownerKey, {
              ...owner,
              totalLength: observedTotal,
            });
          } else {
            s.segmentTotalLengths.set(absFilePath, observedTotal);
          }
        }

        return reverseRes.sendRaw(
          originStatus,
          HLS_VIDEO_TYPE,
          rawBody,
          rangeHeaders
        );
      } catch (innerError) {
        if (reverseRes.closed !== true) {
          reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
        }
      }
    });
  } catch (error) {
    if (reverseRes.closed !== true) {
      reverseRes.send(500, 'text/plain', 'SEGMENT_WRITE_FAILED');
    }
  }
}

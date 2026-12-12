#ifndef RNCV_CORE_H
#define RNCV_CORE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define RNCV_CORE_INVALID_ARGUMENT (-1)
#define RNCV_CORE_NO_SERVER (-2)

/*
 * Starts a loopback server that keeps nothing on `port` (0 takes any free
 * port), replacing one of that kind. While the caching server runs, it stays
 * and its port is returned. Returns the bound port, or one of the negative
 * codes above. The server started here makes a new secret, as
 * rncv_core_serve_guarded does.
 */
int32_t rncv_core_start(int32_t port);

/*
 * Starts the caching server on `port`, replacing any running one. `denylist`
 * names the query parameters that are not part of a cache key, one per line,
 * each line ended. `cache_folder` is an absolute path. Returns as
 * rncv_core_start does. This one asks for no secret and serves the checks on
 * the development machine; an app calls rncv_core_serve_guarded.
 */
int32_t rncv_core_serve(int32_t port, const char *cache_folder,
                        const char *denylist);

/*
 * As rncv_core_serve, and the server makes a new secret: a request whose
 * `__rncv_secret` query parameter is not that secret is answered 403.
 */
int32_t rncv_core_serve_guarded(int32_t port, const char *cache_folder,
                                const char *denylist);

/*
 * The secret of the running guarded server, to free with rncv_core_free. NULL
 * when none runs.
 */
char *rncv_core_secret(void);

/* Stops the running server, if any. */
void rncv_core_stop(void);

/*
 * What the caching server did since the last call, as
 * {"port":N,"busy":[playlist file],"reports":[...]}; the port is 0 when it no
 * longer serves. Free the string with rncv_core_free. NULL on a fault.
 */
char *rncv_core_poll(void);

/*
 * Stops all writing for the video whose playlist file is named `playlist`, with
 * `listed` non-zero also for the playlists it lists; an empty name means every
 * video. Its playlist, asked for again, lets it be written again. Returns the
 * names of its files as a JSON array, to free with rncv_core_free, or NULL.
 */
char *rncv_core_cancel(const char *playlist, int32_t listed);

/*
 * Hands the core the length of the whole resource for parts kept earlier in
 * `cache_folder`: one "<total>\t<file name>\n" per part.
 */
void rncv_core_save_totals(const char *cache_folder, const char *totals);

/*
 * ---- The cache index ------------------------------------------------------
 *
 * The core keeps an index of a cache folder, and evicts by it, only when the
 * app asks (rncv_core_index_start with owned non-zero). With no such call, or
 * with owned zero (the default proxy, a custom policy or delegate, a
 * urlKeyExtractor: the JavaScript registry decides), no index file is made and
 * nothing is evicted. The core never writes or deletes the JavaScript registry
 * file `react-native-cache-video`; the index is the file `rncv-core-index.json`
 * in the cache folder.
 *
 * A video is an "owner": the name of its main file (the playlist, or the MP4)
 * in the cache folder, e.g. "react-native-cache-video-1A2B.m3u8". Files are
 * named relative to the cache folder; only names that start with
 * "react-native-cache-video-" are accepted.
 *
 * Reports reach the app through rncv_core_poll, in its "reports" array:
 *   {"kind":"evicted","owner":"<owner>","files":["<name>",...],"bytes":N}
 *       a video the limit took out; its files are already gone from disk;
 *   {"kind":"notice","id":N,"code":"<code>","detail":"<text>"}
 *       something to tell: index-damaged, index-unknown-version, index-empty,
 *       migration-skipped, index-write-failed. A notice also comes back from
 *       rncv_core_index_start (same id: take it once) and waits in the queue
 *       when nobody polls.
 * While an index runs, the core registers the playlists and files it writes
 * itself and no longer reports them with "kind":"file" reports; the cache
 * status reports ("kind":"playlist", MISS or STALE-FALLBACK) stay.
 *
 * Return codes: 0 or a count when it worked; RNCV_CORE_INVALID_ARGUMENT (-1),
 * RNCV_CORE_NO_INDEX (-3), RNCV_CORE_BAD_LIMIT (-4), RNCV_CORE_UNWRITABLE (-5).
 */
#define RNCV_CORE_NO_INDEX (-3)
#define RNCV_CORE_BAD_LIMIT (-4)
#define RNCV_CORE_UNWRITABLE (-5)

/* Policy kinds of rncv_core_index_start. */
#define RNCV_CORE_POLICY_FREE 0     /* nothing is ever evicted */
#define RNCV_CORE_POLICY_LFU 1      /* capacity is a number of videos */
#define RNCV_CORE_POLICY_LFU_SIZE 2 /* capacity is a number of bytes */

/*
 * Opens the index of `folder` (absolute path) with the policy of the three
 * above; `capacity` is a whole number above zero (a double so that 1.5 can be
 * refused; ignored by the free policy). `owned` zero closes any index and makes
 * none. The folder is read, or the JavaScript registry is carried over once,
 * or, when the index is damaged or of an unknown version, the damaged file is
 * kept under the name rncv-core-index.damaged-<n> and the cached files are
 * adopted by their names. Files the disk no longer has are dropped, parts of
 * stopped downloads (".core.part") are removed, nothing else is deleted.
 * Returns {"code":0,"notices":[...]}, or {"code":-4,"error":"bad-limit"},
 * {"code":-5,"error":"unwritable"} (the folder cannot be written: no index
 * runs, and the app should leave eviction to JavaScript for this start) or
 * {"code":-1,"error":"bad-argument"}. Free with rncv_core_free; NULL on a
 * fault.
 */
char *rncv_core_index_start(const char *folder, int32_t policy, double capacity,
                            int32_t owned);

/*
 * Registers files of the video `owner`, after JavaScript verified them (an MP4
 * or a prefetched segment). `files` is one "<bytes>\t<total>\t<name>\n" per
 * file: bytes above 0 (the size on disk is what counts), total the length of
 * the whole resource for a part kept under its own name or empty, name a file
 * name in the cache folder. A file is refused when it is outside the folder,
 * has "..", is not a cached file's name, does not exist or has 0 bytes. The
 * same file twice is one entry; a file that belonged to another video moves to
 * this one. The limit is applied afterwards, sparing `owner`. Returns how many
 * files are indexed, or a negative code.
 */
int32_t rncv_core_index_register(const char *owner, const char *files);

/*
 * Marks the video as in use (a download JavaScript runs for it): it is not
 * evicted until as many rncv_core_index_release calls were made. The core
 * marks the videos it serves or downloads itself.
 */
void rncv_core_index_mark(const char *owner);

/*
 * Ends one mark. When the video is free again the limit is applied anew, so a
 * total that stayed over because of it comes down now (the report is queued).
 */
void rncv_core_index_release(const char *owner);

/*
 * Stops all writing for the video (as rncv_core_cancel does), takes it out of
 * the index and deletes its files, and the files that were being written for
 * it. Returns the names deleted as a JSON array; NULL without an index. No
 * "evicted" report is made for it.
 */
char *rncv_core_index_remove(const char *owner);

/* As rncv_core_index_remove, for every video. */
char *rncv_core_index_clear(void);

/*
 * Changes the capacity (a count or bytes, as the policy started with) and
 * applies it at once. A value that is not a whole number above zero returns
 * RNCV_CORE_BAD_LIMIT and the old limit stays. RNCV_CORE_NO_INDEX without an
 * index.
 */
int32_t rncv_core_index_set_limit(double capacity);

/*
 * {"policy":"lfu","capacity":N,"entries":N,"files":N,"bytes":N}; NULL without
 * an index.
 */
char *rncv_core_index_status(void);

/* Writes the index once more and closes it. */
void rncv_core_index_stop(void);

/* Frees a string returned by the functions above. NULL is allowed. */
void rncv_core_free(char *text);

#ifdef __cplusplus
}
#endif

#endif

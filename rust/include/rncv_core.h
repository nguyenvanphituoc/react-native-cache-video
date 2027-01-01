#ifndef RNCV_CORE_H
#define RNCV_CORE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define RNCV_CORE_INVALID_ARGUMENT (-1)
#define RNCV_CORE_NO_SERVER (-2)

/*
 * ---- The network ----------------------------------------------------------
 *
 * The core asks no origin itself: the app makes each request, one hop at a time,
 * with its own network stack. It gives the core the three calls below before it
 * starts a server; without them every request is answered 502. The core's
 * threads make the calls, and none may wait for the network.
 *
 * start: one request, following no redirect and keeping no cache. `headers` are
 * `headers_length` bytes, one "name:value\n" per header. With `allow_private`
 * zero the app named no such host, and it must not be reached on a private
 * address the platform can see. The pointers end with the call.
 * resume: go on with a hop that was told to pause.
 * cancel: stop a hop. Nothing more needs to be told about it.
 */
typedef void (*rncv_core_start_hop)(uint64_t id, const char *method,
                                    const char *url, const uint8_t *headers,
                                    size_t headers_length,
                                    int32_t allow_private);
typedef void (*rncv_core_hop_call)(uint64_t id);
void rncv_core_set_transport(rncv_core_start_hop start,
                             rncv_core_hop_call resume,
                             rncv_core_hop_call cancel);

/* The platform decompressed the body: its encoding and length are dropped. */
#define RNCV_CORE_HOP_DECODED 1u
/* A body cut short is told apart from one that ended. */
#define RNCV_CORE_HOP_DELIMITED 2u

/* The status and headers of hop `id`, the headers as given to start. */
void rncv_core_hop_response(uint64_t id, int32_t status, const uint8_t *headers,
                            size_t length, uint32_t flags);

/* What rncv_core_hop_data answers. */
#define RNCV_CORE_HOP_GO 0
#define RNCV_CORE_HOP_PAUSE 1 /* pass on no more until resume */
#define RNCV_CORE_HOP_GONE 2  /* the hop is not in progress: stop it */
int32_t rncv_core_hop_data(uint64_t id, const uint8_t *data, size_t length);

/* How a hop ended. */
#define RNCV_CORE_HOP_DONE 0
#define RNCV_CORE_HOP_UNREACHABLE 1
#define RNCV_CORE_HOP_CERTIFICATE 2
#define RNCV_CORE_HOP_PRIVATE 3
void rncv_core_hop_end(uint64_t id, int32_t error, uint32_t flags);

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

/*
 * ---- Eviction by the developer's policy, access batches, log, dump --------
 *
 * Return codes added: RNCV_CORE_BAD_CONFIG (-6, an eviction timeout that is not
 * a whole number of milliseconds from 1 to 60000; the JSON names the field
 * "evictionTimeoutMs"; also -7 for the log, naming "logLevel" or
 * "logRingSize"), RNCV_CORE_REPLY_DROPPED (-8) and RNCV_CORE_REPLY_REJECTED (-9).
 *
 * The poll answer of rncv_core_poll carries three more members, each only when
 * it has something to say:
 *   "evictionRequest": null, or once per request
 *       {"id":N,"policy":"lfu"|"lfu-size","capacity":N,"entries":N,"bytes":N,
 *        "candidates":[{"key","size","count","lastAccess"}],"protected":[key]}
 *       the oldest by use first, at most 100, never the video just read or
 *       added, one in use or one with a download in progress;
 *   "accessBatch": [{"key":"<owner>","count":N}], the reads of each video since
 *       the last poll; reads not polled add up and none is lost; the ones not
 *       polled when the core stops are kept in the index file;
 *   "log": {"events":[{"ts","level","event","module",...}],"lost":N} with the
 *       events of the ring (a signed query string has its values hidden) and
 *       the total of events pushed out of a full ring.
 * The reports "policy_fallback" ({"requestId":N,"evicted":[key]}) and
 * "file_missing" join "evicted" and "notice".
 */
#define RNCV_CORE_BAD_CONFIG (-6)
#define RNCV_CORE_REPLY_DROPPED (-8)
#define RNCV_CORE_REPLY_REJECTED (-9)

/* What the app passes when it names no eviction timeout. */
#define RNCV_CORE_DEFAULT_EVICTION_TIMEOUT_MS 2000

/*
 * Lets the developer's policy pick the victims of the index started last: when
 * the cache is over its limit a request goes out in the poll, one at a time, and
 * when no valid answer comes within `timeout_ms` the built-in policy decides
 * and a "policy_fallback" event names the request. Returns {"code":0} or
 * {"code":-6,"error":"bad-config","field":"evictionTimeoutMs"} or
 * {"code":-3,...} without an index. The setting ends with the index.
 */
char *rncv_core_eviction_start(double timeout_ms);

/*
 * Puts the protect list in force: `keys` is a JSON array of video keys (the
 * file names `rncv_core_index_dump` lists), at most 10000, each a non-empty
 * string. The list replaces the one before. A protected video is never a
 * candidate and is never deleted by a reply or by the built-in policy; when
 * every cached video is protected nothing is evicted and an
 * "eviction_all_protected" event says so; a key that is not cached is ignored.
 * Returns {"code":0,"protected":N}, {"code":-7,"error":"bad-config",
 * "field":"cache.protect"} or {"code":-3,...} without an index.
 */
char *rncv_core_eviction_protect(const char *keys);

/* Back to the built-in policy alone; a request waiting is settled by it. */
void rncv_core_eviction_stop(void);

/*
 * The developer's answer to request `request_id`: `victims` is a JSON array of
 * keys, each a candidate of the request, none twice. A video in use is kept. A
 * reply for a request that ran out of time or never was is dropped (-8); an
 * invalid one (not a list, an unknown or repeated key) is rejected (-9) and the
 * request goes on waiting. Returns
 * {"code":0,"status":"applied","evicted":N,"skipped":N} or the codes above.
 */
char *rncv_core_eviction_reply(double request_id, const char *victims);

/*
 * {"code":0,"entries":[{"key","size","files","count","lastAccess","loose"}]},
 * the one used longest ago first; {"code":-3,"error":"no-index"} without an
 * index.
 */
char *rncv_core_index_dump(void);

/*
 * Sets the level of the events the poll carries ("off" until called, "error",
 * "warn", "info" or "debug") and the size of the ring (a whole number from 1
 * to 10000). Returns {"code":0} or {"code":-7,"error":"bad-config","field":…}.
 */
char *rncv_core_log_configure(const char *level, double ring_size);

/*
 * Sets the prefetch: the window (a whole number of videos from 0 to 1000), the
 * videos downloading at once (1 to 16) and whether the downloads go on while the
 * app is in the background (non-zero). Returns {"code":0},
 * {"code":-7,"error":"bad-config","field":"prefetchWindow" or
 * "prefetchConcurrency"} or {"code":-2,"error":"no-server"}.
 */
char *rncv_core_prefetch_configure(double window, double concurrency, int background);

/*
 * Takes the first `window` of `addresses` (a JSON array of strings) as the
 * window of videos to download, in order; the core downloads them on its own
 * threads and keeps going when the app does not poll. Of a playlist it fetches
 * the map and the first segments (rncv_core_prefetch_segment_count, 3 until
 * set); of a master, the first variant only. A video that left the window is
 * cancelled unless a player reads it; the same window again changes nothing and
 * an empty one cancels all. No file starts while a player waits for the origin.
 * A failure is a log event ("prefetch_failed"). Returns
 * {"code":0,"accepted":N}, {"code":-1,…} for something that is not an array of
 * strings, {"code":-11,"error":"no-cache"} or {"code":-2,"error":"no-server"}.
 */
char *rncv_core_prefetch(const char *addresses);

/* rncv_core_prefetch under the name of what it does. */
char *rncv_core_prefetch_window(const char *addresses);

/*
 * Downloads `addresses` (a JSON array of strings) as well, the window unchanged;
 * a later window does not cancel them, an empty one does. Returns as
 * rncv_core_prefetch does.
 */
char *rncv_core_prefetch_add(const char *addresses);

/*
 * Sets the segments fetched of each video, as the text of a whole number from 0
 * (0 fetches the playlist and the map). Returns {"code":0},
 * {"code":-1,"error":"bad-argument","field":"prefetch.segmentCount"} and the old
 * value stays, or {"code":-2,"error":"no-server"}.
 */
char *rncv_core_prefetch_segment_count(const char *count);

/*
 * ---- A video by its address -----------------------------------------------
 *
 * RNCV_CORE_NO_KEY (-10): the address has no cache key.
 * RNCV_CORE_UNSUPPORTED (-12): not .m3u8, .mp4, .m4v or .mov, which the answer
 * states as "reason".
 */
#define RNCV_CORE_NO_KEY (-10)
#define RNCV_CORE_UNSUPPORTED (-12)

/*
 * Whether the video at `address` is cached, under the key playback gives it:
 * {"code":0,"key":"…","cached":false}, or with "cached":true also "path" (its
 * main file) and "bytes". A file still downloading, or deleted behind the core,
 * is not cached. {"code":-1,…} for NULL, non-UTF-8 or a longer text than 32 KiB;
 * {"code":-10,…}, {"code":-12,…} or {"code":-2,"error":"no-server"}.
 */
char *rncv_core_lookup(const char *address);

/*
 * Stops every download and write for the video at `address` and deletes its
 * files: {"code":0,"key":"…","removed":["<file>",…]}. A video that is not cached
 * removes nothing. Refusals as rncv_core_lookup.
 */
char *rncv_core_remove_url(const char *address);

/*
 * Tells the prefetch that the app went to the background (non-zero) or came
 * back. With background prefetch off the downloads pause at the end of the file
 * they are on. Returns {"code":0}.
 */
char *rncv_core_prefetch_app_state(int background);

/* {"code":0,"queued":N,"active":N,"done":N,"failed":N,"paused":bool}. */
char *rncv_core_prefetch_status(void);

/*
 * Puts the key rules in force: a JSON array of {"rule":"dropParams"|"keepParams",
 * "params":[…]}, {"rule":"dropHost"|"keepHost","hosts":[…]} and
 * {"rule":"replacePathPart","pattern":"…","with":"…"}, applied in order. "[]"
 * means no rules, which gives the keys of the previous version. A rule that is
 * refused gives {"code":-7,"error":"bad-config","field":"keyRules[<n>].<name>",
 * "rule":"<name>","reason":"…"} and the previous rules stay. Returns
 * {"code":0,"rules":N} otherwise.
 */
char *rncv_core_key_rules(const char *rules);

/*
 * Puts the signing parameters in force: a JSON array of query parameter names
 * left out of every cache key, instead of the server's `denylist`. An empty
 * array gives Expires, Signature, Key-Pair-Id, Policy and token. An empty name
 * or a line break in one gives
 * {"code":-7,"error":"bad-config","field":"signingParams"} and the previous list
 * stays. Returns {"code":0,"params":N} otherwise.
 */
char *rncv_core_signing_params(const char *params);

/*
 * Names the hosts that may be asked even on a private address: a JSON array of
 * exact host names, no wildcard, scheme, port or path. Every other private
 * address stays refused, at every redirect. A refused entry gives
 * {"code":-7,"error":"bad-config","field":"origin.allowPrivateHosts[<n>]"} and
 * the previous list stays. Returns {"code":0,"hosts":N} otherwise.
 */
char *rncv_core_allow_private_hosts(const char *hosts);

/*
 * Puts the origin header rules in force: a JSON array of
 * {"host":"cdn.example.com"|"*.example.com","headers":{"Name":"value",…}}, applied in
 * order, a later rule winning for the same header name. Nothing is sent to a host
 * no rule names. A header the core sets itself (range, host, length, connection…)
 * is refused. "[]" means none. A refused set gives {"code":-7,"error":"bad-config",
 * "field":"origin.headers[<n>].<name>","reason":"…"} and the previous rules stay.
 * Returns {"code":0,"rules":N} otherwise.
 */
char *rncv_core_origin_headers(const char *rules);

/*
 * The cache key of `address` and the rule that shaped it:
 * {"code":0,"key":"…","rule":"…" or null,"applied":[{"index":N,"rule":"…"}]};
 * {"code":-10,"error":"no-key"} for an address that has none;
 * {"code":-2,"error":"no-server"} when no caching server runs.
 */
char *rncv_core_explain_key(const char *address);

/* Frees a string returned by the functions above. NULL is allowed. */
void rncv_core_free(char *text);

#ifdef __cplusplus
}
#endif

#endif

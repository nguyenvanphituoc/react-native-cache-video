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
 * codes above.
 */
int32_t rncv_core_start(int32_t port);

/*
 * Starts the caching server on `port`, replacing any running one. `denylist`
 * names the query parameters that are not part of a cache key, one per line,
 * each line ended. `cache_folder` is an absolute path. Returns as
 * rncv_core_start does.
 */
int32_t rncv_core_serve(int32_t port, const char *cache_folder,
                        const char *denylist);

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

/* Frees a string returned by the functions above. NULL is allowed. */
void rncv_core_free(char *text);

#ifdef __cplusplus
}
#endif

#endif

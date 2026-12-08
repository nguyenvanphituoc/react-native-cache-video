#ifndef RNCV_SPIKE_H
#define RNCV_SPIKE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define RNCV_SPIKE_INVALID_ARGUMENT (-1)
#define RNCV_SPIKE_SAMPLE_NOT_FOUND (-2)
#define RNCV_SPIKE_NO_SERVER (-3)

/*
 * Starts the loopback server once per process and returns its port, or one of
 * the negative codes above. A later call returns the running port.
 * root_dir is the folder that contains sample/. The request log is written to
 * log_dir/rncv-requests.log.
 */
int32_t rncv_spike_start(const char *root_dir, const char *log_dir);

/*
 * One HTTPS request: "ok <status line>" or "failed: <reason>". Blocks for as
 * long as the network takes; do not call it on the main thread.
 */
char *rncv_spike_certificate(const char *url);

/* Frees a string returned by rncv_spike_certificate. */
void rncv_spike_free(char *value);

#ifdef __cplusplus
}
#endif

#endif

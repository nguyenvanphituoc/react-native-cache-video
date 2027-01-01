#import "CacheVideoHttpProxy.h"
#import "RNCVRustBridge.h"

// The Rust core's cache by address: lookup, remove, the prefetch window, and the
// settings a configuration carries. The rncv_core_* calls of the same names,
// each of one string. Part of CacheVideoHttpProxy; see
// CacheVideoHttpProxy+RustServer.mm for the rest.

#ifdef RNCV_HAS_RUST_CORE
// Refuses a null, a missing or a wrong value with RUST_CALL_FAILED (`id` where
// the protocol says a string, see CacheVideoHttpProxy.mm), else settles with
// the core's answer.
static void RNCVCallWithText(char *(*call)(const char *),
                             id value,
                             NSString *name,
                             RCTPromiseResolveBlock resolve,
                             RCTPromiseRejectBlock reject) {
    if (RNCVRejectedForFewArguments(reject, @[value ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
    if (RNCVText(value) == NULL) {
        reject(@"RUST_CALL_FAILED", [NSString stringWithFormat:@"%@ must be a string", name], nil);
        return;
    }
    RNCVSettleCall(call(RNCVText(value)), resolve, reject);
}
#define RNCV_CALL_WITH_TEXT(function, value) \
    RNCVCallWithText(function, value, @#value, resolve, reject)
#else
static void RNCVRejectWithoutCore(id value,
                                  RCTPromiseResolveBlock resolve,
                                  RCTPromiseRejectBlock reject) {
    if (RNCVRejectedForFewArguments(reject, @[value ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
}
// the core's function is not named: there is none to link
#define RNCV_CALL_WITH_TEXT(function, value) \
    RNCVRejectWithoutCore(value, resolve, reject)
#endif

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wobjc-protocol-method-implementation"
#pragma clang diagnostic ignored "-Wmismatched-parameter-types"

@implementation CacheVideoHttpProxy (RustCache)

RCT_EXPORT_METHOD(rustLookup: (id) address
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCV_CALL_WITH_TEXT(rncv_core_lookup, address);
}

RCT_EXPORT_METHOD(rustRemoveUrl: (id) address
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCV_CALL_WITH_TEXT(rncv_core_remove_url, address);
}

RCT_EXPORT_METHOD(rustPrefetchWindow: (id) addresses
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCV_CALL_WITH_TEXT(rncv_core_prefetch_window, addresses);
}

RCT_EXPORT_METHOD(rustPrefetchAdd: (id) addresses
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCV_CALL_WITH_TEXT(rncv_core_prefetch_add, addresses);
}

RCT_EXPORT_METHOD(rustPrefetchSegmentCount: (id) count
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCV_CALL_WITH_TEXT(rncv_core_prefetch_segment_count, count);
}

RCT_EXPORT_METHOD(rustSigningParams: (id) params
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCV_CALL_WITH_TEXT(rncv_core_signing_params, params);
}

RCT_EXPORT_METHOD(rustAllowPrivateHosts: (id) hosts
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCV_CALL_WITH_TEXT(rncv_core_allow_private_hosts, hosts);
}

#pragma clang diagnostic pop

@end

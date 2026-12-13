#import "CacheVideoHttpProxy.h"
#import "RNCVRustBridge.h"

// The Rust core's eviction, log, prefetch and key rules: the rncv_core_* calls
// of the same names. Part of CacheVideoHttpProxy; see
// CacheVideoHttpProxy+RustServer.mm for the rest.
// The methods are those of the protocol of the primary class; the primary class
// itself leaves them to its categories.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wobjc-protocol-method-implementation"

@implementation CacheVideoHttpProxy (RustPolicy)

// `id` where the protocol says `double` or `BOOL` is meant, see
// CacheVideoHttpProxy.mm (methodSignatureForSelector:).
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wmismatched-parameter-types"

// Eviction by the developer's policy, the dump, the log, the prefetch and the key
// rules: the rncv_core_* calls of the same names. Every method checks the class
// of each value here (see above) and refuses a null, a missing or a wrong one
// with RUST_CALL_FAILED; the core refuses a number it does not accept.
RCT_EXPORT_METHOD(rustEvictionStart: (id) timeoutMs
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[timeoutMs ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsNumber(timeoutMs)) {
        reject(@"RUST_CALL_FAILED", @"timeoutMs must be a number", nil);
        return;
    }
    RNCVSettleCall(rncv_core_eviction_start([(NSNumber *)timeoutMs doubleValue]), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustEvictionProtect: (id) keys
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[keys ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(keys) == NULL) {
        reject(@"RUST_CALL_FAILED", @"keys must be a string", nil);
        return;
    }
    RNCVSettleCall(rncv_core_eviction_protect(RNCVText(keys)), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustEvictionStop)
{
#ifdef RNCV_HAS_RUST_CORE
    rncv_core_eviction_stop();
#endif
}

RCT_EXPORT_METHOD(rustEvictionReply: (id) requestId
                  victims: (id) victims
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[requestId ?: NSNull.null, victims ?: NSNull.null,
                                              (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsNumber(requestId) || RNCVText(victims) == NULL) {
        reject(@"RUST_CALL_FAILED", @"requestId must be a number and victims a string", nil);
        return;
    }
    RNCVSettleCall(rncv_core_eviction_reply([(NSNumber *)requestId doubleValue], RNCVText(victims)), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustIndexDump: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
#ifdef RNCV_HAS_RUST_CORE
    RNCVSettleCall(rncv_core_index_dump(), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustLogConfigure: (id) level
                  ringSize: (id) ringSize
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[level ?: NSNull.null, ringSize ?: NSNull.null,
                                              (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(level) == NULL || !RNCVIsNumber(ringSize)) {
        reject(@"RUST_CALL_FAILED", @"level must be a string and ringSize a number", nil);
        return;
    }
    RNCVSettleCall(rncv_core_log_configure(RNCVText(level), [(NSNumber *)ringSize doubleValue]), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustPrefetchConfigure: (id) window
                  concurrency: (id) concurrency
                  background: (id) background
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[window ?: NSNull.null, concurrency ?: NSNull.null,
                                              background ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsNumber(window) || !RNCVIsNumber(concurrency) || !RNCVIsBool(background)) {
        reject(@"RUST_CALL_FAILED", @"window and concurrency must be numbers and background a boolean", nil);
        return;
    }
    RNCVSettleCall(rncv_core_prefetch_configure([(NSNumber *)window doubleValue],
                                                [(NSNumber *)concurrency doubleValue],
                                                [(NSNumber *)background boolValue] ? 1 : 0),
                   resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustPrefetch: (id) addresses
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[addresses ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(addresses) == NULL) {
        reject(@"RUST_CALL_FAILED", @"addresses must be a string", nil);
        return;
    }
    RNCVSettleCall(rncv_core_prefetch(RNCVText(addresses)), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustPrefetchAppState: (id) background
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[background ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsBool(background)) {
        reject(@"RUST_CALL_FAILED", @"background must be a boolean", nil);
        return;
    }
    RNCVSettleCall(rncv_core_prefetch_app_state([(NSNumber *)background boolValue] ? 1 : 0), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustPrefetchStatus: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
#ifdef RNCV_HAS_RUST_CORE
    RNCVSettleCall(rncv_core_prefetch_status(), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustOriginHeaders: (id) rules
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[rules ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(rules) == NULL) {
        reject(@"RUST_CALL_FAILED", @"rules must be a string", nil);
        return;
    }
    RNCVSettleCall(rncv_core_origin_headers(RNCVText(rules)), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustKeyRules: (id) rules
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[rules ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(rules) == NULL) {
        reject(@"RUST_CALL_FAILED", @"rules must be a string", nil);
        return;
    }
    RNCVSettleCall(rncv_core_key_rules(RNCVText(rules)), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustExplainKey: (id) address
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[address ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(address) == NULL) {
        reject(@"RUST_CALL_FAILED", @"address must be a string", nil);
        return;
    }
    RNCVSettleCall(rncv_core_explain_key(RNCVText(address)), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

#pragma clang diagnostic pop

@end

#pragma clang diagnostic pop

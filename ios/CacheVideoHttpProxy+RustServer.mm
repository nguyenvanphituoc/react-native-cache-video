#import "CacheVideoHttpProxy.h"
#import "RNCVRustBridge.h"

// The Rust core's server and cache index: the rncv_core_* calls of rncv_core.h.
// Part of CacheVideoHttpProxy; the other Rust methods are in
// CacheVideoHttpProxy+RustPolicy.mm. Which selectors have their own method
// signature is listed in CacheVideoHttpProxy.mm (methodSignatureForSelector:).
// The methods are those of the protocol of the primary class; the primary class
// itself leaves them to its categories.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wobjc-protocol-method-implementation"

@implementation CacheVideoHttpProxy (RustServer)

// `id` where the protocol says `double` or `BOOL` is meant, see
// CacheVideoHttpProxy.mm (methodSignatureForSelector:).
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wmismatched-parameter-types"

RCT_EXPORT_METHOD(rustStart: (id) port
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[port ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsPort(port)) {
        reject(@"RUST_START_FAILED", @"not a port", nil);
        return;
    }
    RNCVSettleStart(rncv_core_start([(NSNumber *)port intValue]), resolve, reject);
#else
    reject(@"RUST_START_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustServe: (id) port
                  cacheFolder: (id) cacheFolder
                  denylist: (id) denylist
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[port ?: NSNull.null, cacheFolder ?: NSNull.null,
                                              denylist ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsPort(port)) {
        reject(@"RUST_START_FAILED", @"not a port", nil);
        return;
    }
    RNCVSettleStart(rncv_core_serve_guarded([(NSNumber *)port intValue], RNCVText(cacheFolder), RNCVText(denylist)),
                    resolve, reject);
#else
    reject(@"RUST_START_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustSecret: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
#ifdef RNCV_HAS_RUST_CORE
    RNCVSettleCall(rncv_core_secret(), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustStop)
{
#ifdef RNCV_HAS_RUST_CORE
    rncv_core_stop();
#endif
}

RCT_EXPORT_METHOD(rustPoll: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
#ifdef RNCV_HAS_RUST_CORE
    RNCVSettleCall(rncv_core_poll(), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustCancel: (id) playlistFile
                  listed: (id) listed
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[playlistFile ?: NSNull.null, listed ?: NSNull.null,
                                              (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsBool(listed)) {
        reject(@"RUST_CALL_FAILED", @"listed must be a boolean", nil);
        return;
    }
    RNCVSettleCall(rncv_core_cancel(RNCVText(playlistFile), [(NSNumber *)listed boolValue] ? 1 : 0), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustSaveTotals: (id) cacheFolder
                  totals: (id) totals)
{
#ifdef RNCV_HAS_RUST_CORE
    rncv_core_save_totals(RNCVText(cacheFolder), RNCVText(totals));
#endif
}

// The cache index: the rncv_core_index_* calls of rncv_core.h. A call that
// takes a promise rejects for too few arguments before it uses any.
RCT_EXPORT_METHOD(rustIndexStart: (id) folder
                  policy: (id) policy
                  capacity: (id) capacity
                  owned: (id) owned
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[folder ?: NSNull.null, policy ?: NSNull.null,
                                              capacity ?: NSNull.null, owned ?: NSNull.null,
                                              (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsNumber(policy) || !RNCVIsNumber(capacity) || !RNCVIsBool(owned)) {
        reject(@"RUST_CALL_FAILED", @"policy and capacity must be numbers and owned a boolean", nil);
        return;
    }
    double kind = [(NSNumber *)policy doubleValue];
    if (kind < 0 || kind > 2 || kind != (int32_t)kind) {
        reject(@"RUST_CALL_FAILED", @"not a policy", nil);
        return;
    }
    RNCVSettleCall(rncv_core_index_start(RNCVText(folder), (int32_t)kind,
                                         [(NSNumber *)capacity doubleValue],
                                         [(NSNumber *)owned boolValue] ? 1 : 0),
                   resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustIndexRegister: (id) owner
                  files: (id) files
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[owner ?: NSNull.null, files ?: NSNull.null,
                                              (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(owner) == NULL || RNCVText(files) == NULL) {
        reject(@"RUST_CALL_FAILED", @"owner and files must be strings", nil);
        return;
    }
    RNCVSettleCode(rncv_core_index_register(RNCVText(owner), RNCVText(files)), resolve);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustIndexMark: (id) owner)
{
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(owner) != NULL) {
        rncv_core_index_mark(RNCVText(owner));
    }
#endif
}

RCT_EXPORT_METHOD(rustIndexRelease: (id) owner)
{
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(owner) != NULL) {
        rncv_core_index_release(RNCVText(owner));
    }
#endif
}

RCT_EXPORT_METHOD(rustIndexRemove: (id) owner
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[owner ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (RNCVText(owner) == NULL) {
        reject(@"RUST_CALL_FAILED", @"owner must be a string", nil);
        return;
    }
    RNCVSettleCall(rncv_core_index_remove(RNCVText(owner)), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustIndexClear: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
#ifdef RNCV_HAS_RUST_CORE
    RNCVSettleCall(rncv_core_index_clear(), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustIndexSetLimit: (id) capacity
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    if (RNCVRejectedForFewArguments(reject, @[capacity ?: NSNull.null, (id)resolve ?: NSNull.null])) {
        return;
    }
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsNumber(capacity)) {
        reject(@"RUST_CALL_FAILED", @"capacity must be a number", nil);
        return;
    }
    RNCVSettleCode(rncv_core_index_set_limit([(NSNumber *)capacity doubleValue]), resolve);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustIndexStatus: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
#ifdef RNCV_HAS_RUST_CORE
    RNCVSettleCall(rncv_core_index_status(), resolve, reject);
#else
    reject(@"RUST_CALL_FAILED", @"the Rust core is not in this build", nil);
#endif
}

RCT_EXPORT_METHOD(rustIndexStop)
{
#ifdef RNCV_HAS_RUST_CORE
    rncv_core_index_stop();
#endif
}

// Loads the core: CORE_MISSING for a build without it. The library is linked, so
// there is nothing more to start on iOS.
RCT_EXPORT_METHOD(rustInit: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
#ifdef RNCV_HAS_RUST_CORE
    resolve(@YES);
#else
    reject(@"CORE_MISSING", @"the Rust core is not in this build", nil);
#endif
}

#pragma clang diagnostic pop

@end

#pragma clang diagnostic pop

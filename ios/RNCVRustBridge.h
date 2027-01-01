// What the Rust-core methods of CacheVideoHttpProxy share: the optional core
// header and the checks that run before a value reaches it. Android
// counterpart: RustCalls.kt (how a call settles its promise).
#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>

// The header comes with the linked framework, so it is absent when the pod was
// installed without a built Rust core.
#if __has_include("rncv_core.h")
#import "rncv_core.h"
#define RNCV_HAS_RUST_CORE 1
#endif

// A call with fewer arguments than the method takes puts the promise's two
// blocks into the first free argument slots, so `reject` is nil and calling it
// ends the app. `slots` holds every argument of the method in order, a nil as
// NSNull; when `reject` is nil the promise is rejected through the last block
// among them, the real `reject`, and YES is returned: the method does no more.
static inline BOOL RNCVRejectedForFewArguments(RCTPromiseRejectBlock reject, NSArray *slots) {
    if (reject != nil) {
        return NO;
    }
    Class block = NSClassFromString(@"NSBlock");
    id last = nil;
    for (id slot in slots) {
        if ([slot isKindOfClass:block]) {
            last = slot;
        }
    }
    if (last != nil) {
        ((RCTPromiseRejectBlock)last)(@"RUST_CALL_FAILED", @"too few arguments", nil);
    }
    return YES;
}

#ifdef RNCV_HAS_RUST_CORE
// Gives the core the app's network stack (RNCVOriginSession.mm). Before a
// server starts; calling again does nothing.
#ifdef __cplusplus
extern "C" {
#endif
void RNCVAttachTransport(void);
#ifdef __cplusplus
}
#endif

static inline BOOL RNCVIsBool(id value) {
    return value != nil && CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID();
}

// NULL for anything but a string; the core refuses it.
static inline const char *RNCVText(id value) {
    return [value isKindOfClass:[NSString class]] ? [(NSString *)value UTF8String] : NULL;
}

// A number that is not a boolean; NaN passes, the core refuses it.
static inline BOOL RNCVIsNumber(id value) {
    return [value isKindOfClass:[NSNumber class]] && !RNCVIsBool(value);
}

// Settles with the number of a call that returns a code, negative or not.
static inline void RNCVSettleCode(int32_t code, RCTPromiseResolveBlock resolve) {
    resolve(@(code));
}

// Written so that NaN is refused as well.
static inline BOOL RNCVIsPort(id value) {
    if (![value isKindOfClass:[NSNumber class]] || RNCVIsBool(value)) {
        return NO;
    }
    double port = [(NSNumber *)value doubleValue];
    return port >= 0 && port <= 65535 && port == (int32_t)port;
}

static inline void RNCVSettleStart(int32_t bound,
                            RCTPromiseResolveBlock resolve,
                            RCTPromiseRejectBlock reject) {
    if (bound < 0) {
        reject(@"RUST_START_FAILED", [NSString stringWithFormat:@"the Rust server did not start (code %d)", bound], nil);
    } else {
        resolve(@(bound));
    }
}

// Settles with a string of the core, and frees it.
static inline void RNCVSettleCall(char *answer,
                           RCTPromiseResolveBlock resolve,
                           RCTPromiseRejectBlock reject) {
    NSString *text = answer != NULL ? [NSString stringWithUTF8String:answer] : nil;
    rncv_core_free(answer);
    if (text == nil) {
        reject(@"RUST_CALL_FAILED", @"the Rust core did not answer", nil);
    } else {
        resolve(text);
    }
}
#endif

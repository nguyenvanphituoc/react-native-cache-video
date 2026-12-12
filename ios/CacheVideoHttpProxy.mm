#import "CacheVideoHttpProxy.h"
#import "React/RCTLog.h"

#import "GCDWebServer.h"
#import "GCDWebServerDataResponse.h"
#import "GCDWebServerDataRequest.h"
#import "GCDWebServerPrivate.h"

#import <objc/runtime.h>

// The header comes with the linked framework, so it is absent when the pod was
// installed without a built Rust core.
#if __has_include("rncv_core.h")
#import "rncv_core.h"
#define RNCV_HAS_RUST_CORE 1
#endif

@implementation CacheVideoHttpProxy

@synthesize callableJSModules = _callableJSModules;

GCDWebServer* _webServer;

RCT_EXPORT_MODULE(CacheVideoHttpProxy)

// Bridgeless-safe device event emission: same JS surface as DeviceEventEmitter,
// without touching the (removed) bridge. See contracts/http-server-event.contract.md.
- (void)sendServerEvent:(NSDictionary *)body {
    [_callableJSModules invokeModule:@"RCTDeviceEventEmitter"
                              method:@"emit"
                            withArgs:@[@"httpServerResponseReceived", body]];
}

- (GCDWebServerDataResponse *)serverStoppedResponse {
    GCDWebServerDataResponse* response = [GCDWebServerDataResponse responseWithText:@"SERVER_STOPPED"];
    response.statusCode = 503;
    return response;
}

// Answer every waiting request (503) before dropping the blocks. Requests that
// arrive after this see `_stopped` and are answered at once.
- (void)answerPendingAsStopped {
    NSArray<GCDWebServerCompletionBlock>* pending = nil;
    @synchronized (self) {
        _stopped = YES;
        pending = [_completionBlocks allValues];
        [_completionBlocks removeAllObjects];
    }
    for (GCDWebServerCompletionBlock block in pending) {
        block([self serverStoppedResponse]);
    }
}

- (void)initResponseReceivedFor:(GCDWebServer *)server forType:(NSString*)type {
    [server addDefaultHandlerForMethod:type
                          requestClass:[GCDWebServerDataRequest class]
                     asyncProcessBlock:^(GCDWebServerRequest* request, GCDWebServerCompletionBlock completionBlock) {

        long long milliseconds = (long long)([[NSDate date] timeIntervalSince1970] * 1000.0);
        int r = arc4random_uniform(1000000);
        NSString *requestId = [NSString stringWithFormat:@"%lld:%d", milliseconds, r];

        BOOL stopped = NO;
        @synchronized (self) {
            stopped = self->_stopped;
            if (!stopped) {
                [self->_completionBlocks setObject:completionBlock forKey:requestId];
            }
        }
        if (stopped) {
            completionBlock([self serverStoppedResponse]);
            return;
        }

        NSMutableDictionary *combinedDict = [request.headers mutableCopy];

        @try {
            if ([GCDWebServerTruncateHeaderValue(request.contentType) isEqualToString:@"application/json"]) {
                GCDWebServerDataRequest* dataRequest = (GCDWebServerDataRequest*)request;

              [combinedDict addEntriesFromDictionary:@{@"requestId": requestId,
                                                       @"postData": dataRequest.jsonObject,
                                                       @"type": type,
                                                       @"url": request.URL.relativeString}];
                [self sendServerEvent:combinedDict];
            } else {
              [combinedDict addEntriesFromDictionary:@{@"requestId": requestId,
                                                       @"type": type,
                                                       @"url": request.URL.relativeString}];

                [self sendServerEvent:combinedDict];
            }
        } @catch (NSException *exception) {
            [combinedDict addEntriesFromDictionary:@{@"requestId": requestId,
                                                     @"type": type,
                                                     @"url": request.URL.relativeString}];

            [self sendServerEvent:combinedDict];
        }
    }];
}

RCT_EXPORT_METHOD(start:(double) port
                  serviceName:(NSString *) serviceName
                  resolve:(RCTPromiseResolveBlock) resolve
                  reject:(RCTPromiseRejectBlock) reject)
{
    RCTLogInfo(@"Running HTTP bridge server: %ld", (long)port);

    @synchronized (self) {
        // Init-once: re-creating the map on a repeat start would orphan
        // completion blocks of requests still in flight (INV-01).
        if (_completionBlocks == nil) {
            _completionBlocks = [[NSMutableDictionary alloc] init];
        }
    }

    // Async dispatch only: TurboModule methods may already run on the main
    // thread, where a synchronous hop onto main deadlocks (INV-04). The
    // promise settles exactly once, from inside this block — RCT promise
    // blocks are safe to invoke from any thread.
    dispatch_async(dispatch_get_main_queue(), ^{
        // Retry-safe repeat start: stop and release any previous instance
        // before creating a new one — reassigning without stopping leaks a
        // running server (contract: native-start.contract.md).
        if (_webServer != nil) {
            [self answerPendingAsStopped];
            if (_webServer.isRunning) {
                [_webServer stop];
            }
            [_webServer removeAllHandlers];
            _webServer = nil;
        }

        _webServer = [[GCDWebServer alloc] init];
        @synchronized (self) {
            self->_stopped = NO;
        }

        [self initResponseReceivedFor:_webServer forType:@"POST"];
        [self initResponseReceivedFor:_webServer forType:@"PUT"];
        [self initResponseReceivedFor:_webServer forType:@"GET"];
        [self initResponseReceivedFor:_webServer forType:@"DELETE"];

        // startWithOptions:error: — same bind as startWithPort:bonjourName:,
        // but surfaces a reasoned NSError instead of a discarded BOOL.
        NSMutableDictionary* options = [NSMutableDictionary dictionary];
        options[GCDWebServerOption_Port] = @((NSUInteger)port);
        // Loopback only, no Bonjour advertisement; serviceName is accepted and ignored.
        options[GCDWebServerOption_BindToLocalhost] = @YES;
        options[GCDWebServerOption_DisableBackgroundTask] = @YES;


        NSError* error = nil;
        if ([_webServer startWithOptions:options error:&error]) {
            // Resolve with the actually-bound port (native truth).
            resolve(@(_webServer.port));
        } else {
            // Failed bind: release the dead instance so a later stop/start
            // never touches a server that was never running.
            [_webServer removeAllHandlers];
            _webServer = nil;
            NSString* message = error != nil
                ? error.localizedDescription
                : [NSString stringWithFormat:@"Failed to bind HTTP bridge server on port %ld", (long)port];
            reject(@"PORT_BIND_FAILED", message, error);
        }
    });
}

RCT_EXPORT_METHOD(stop)
{
    RCTLogInfo(@"Stopping HTTP bridge server");
    if (_webServer != nil) {
        [self answerPendingAsStopped];
        [_webServer stop];
        [_webServer removeAllHandlers];
        _webServer = nil;
    }
}

RCT_EXPORT_METHOD(respond: (NSString *) requestId
                  code: (double) code
                  type: (NSString *) type
                  body: (NSString *) body
                  headersJson: (NSString *) headersJson)
{
    NSData* data = [[NSData alloc] initWithBase64EncodedString:body options:NSDataBase64DecodingIgnoreUnknownCharacters];
    GCDWebServerDataResponse* requestResponse = [[GCDWebServerDataResponse alloc] initWithData:data contentType:type];
    requestResponse.statusCode = (NSInteger)code;

    // Additional response headers (0.5.0) — Content-Range/Content-Length for a
    // 206, and anything else a handler needs to pass through. Parsed
    // defensively: a malformed or non-object payload is IGNORED rather than
    // thrown, because the completion block below MUST still run. Dropping a
    // header degrades the response; failing to complete hangs the request.
    if (headersJson != nil && headersJson.length > 0) {
        NSError* jsonError = nil;
        id parsed = [NSJSONSerialization JSONObjectWithData:[headersJson dataUsingEncoding:NSUTF8StringEncoding]
                                                    options:0
                                                      error:&jsonError];
        if (jsonError == nil && [parsed isKindOfClass:[NSDictionary class]]) {
            [(NSDictionary*)parsed enumerateKeysAndObjectsUsingBlock:^(id key, id value, BOOL* stop) {
                if ([key isKindOfClass:[NSString class]] && [value isKindOfClass:[NSString class]]) {
                    [requestResponse setValue:(NSString*)value forAdditionalHeader:(NSString*)key];
                }
            }];
        } else {
            RCTLogWarn(@"respond: ignoring malformed headersJson for request %@", requestId);
        }
    }

    GCDWebServerCompletionBlock completionBlock = nil;
    @synchronized (self) {
        completionBlock = [_completionBlocks objectForKey:requestId];
        [_completionBlocks removeObjectForKey:requestId];
    }

    if (completionBlock) {

      completionBlock(requestResponse);
    }
}

// iOS Conformance (A5) — reject-"not implemented" stubs satisfying
// <NativeCacheVideoHttpProxySpec> protocol conformance (RH1) after codegen adds
// downloadToFile/cancelDownload to the shared Spec for the Android streaming-download
// transport. JS never calls either on iOS (A3's `Platform.OS === 'android'` gate) — no
// functional iOS download behavior change (R5). See
// shapeup/android-streamed-downloads/spec/contracts/android-download-transport.contract.md#iOS-Conformance-A5.
RCT_EXPORT_METHOD(downloadToFile: (NSString *) url
                  headersJson: (NSString *) headersJson
                  destPath: (NSString *) destPath
                  requestId: (NSString *) requestId
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    reject(@"NOT_IMPLEMENTED", @"downloadToFile is not implemented on iOS — the Android-only transport fix does not apply here", nil);
}

RCT_EXPORT_METHOD(cancelDownload: (NSString *) requestId
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    reject(@"NOT_IMPLEMENTED", @"cancelDownload is not implemented on iOS — the Android-only transport fix does not apply here", nil);
}

// The Rust methods take their values as `id` and check the class here. React
// Native does not: declared as `double`, `BOOL` or `NSString *`, a null arrives
// as 0 or NO, and a value of another type arrives as it is, which ends the app
// at the first string message sent to it.
//
// React Native builds each call from `methodSignatureForSelector:`, and NSObject
// answers that from the generated protocol, with `double` and `BOOL`. So the
// methods whose types differ from it answer with their own.
- (NSMethodSignature *)methodSignatureForSelector:(SEL)selector {
    if (selector == @selector(rustStart:resolve:reject:) ||
        selector == @selector(rustServe:cacheFolder:denylist:resolve:reject:) ||
        selector == @selector(rustCancel:listed:resolve:reject:) ||
        selector == @selector(rustIndexStart:policy:capacity:owned:resolve:reject:) ||
        selector == @selector(rustIndexSetLimit:resolve:reject:) ||
        selector == @selector(rustEvictionStart:resolve:reject:) ||
        selector == @selector(rustEvictionProtect:resolve:reject:) ||
        selector == @selector(rustEvictionReply:victims:resolve:reject:) ||
        selector == @selector(rustLogConfigure:ringSize:resolve:reject:) ||
        selector == @selector(rustPrefetchConfigure:concurrency:background:resolve:reject:) ||
        selector == @selector(rustPrefetchAppState:resolve:reject:)) {
        Method method = class_getInstanceMethod([self class], selector);
        return [NSMethodSignature signatureWithObjCTypes:method_getTypeEncoding(method)];
    }
    return [super methodSignatureForSelector:selector];
}

// A call with fewer arguments than the method takes puts the promise's two
// blocks into the first free argument slots, so `reject` is nil and calling it
// ends the app. `slots` holds every argument of the method in order, a nil as
// NSNull; when `reject` is nil the promise is rejected through the last block
// among them, the real `reject`, and YES is returned: the method does no more.
static BOOL RNCVRejectedForFewArguments(RCTPromiseRejectBlock reject, NSArray *slots) {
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
static BOOL RNCVIsBool(id value) {
    return value != nil && CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID();
}

// NULL for anything but a string; the core refuses it.
static const char *RNCVText(id value) {
    return [value isKindOfClass:[NSString class]] ? [(NSString *)value UTF8String] : NULL;
}

// A number that is not a boolean; NaN passes, the core refuses it.
static BOOL RNCVIsNumber(id value) {
    return [value isKindOfClass:[NSNumber class]] && !RNCVIsBool(value);
}

// Settles with the number of a call that returns a code, negative or not.
static void RNCVSettleCode(int32_t code, RCTPromiseResolveBlock resolve) {
    resolve(@(code));
}

// Written so that NaN is refused as well.
static BOOL RNCVIsPort(id value) {
    if (![value isKindOfClass:[NSNumber class]] || RNCVIsBool(value)) {
        return NO;
    }
    double port = [(NSNumber *)value doubleValue];
    return port >= 0 && port <= 65535 && port == (int32_t)port;
}

static void RNCVSettleStart(int32_t bound,
                            RCTPromiseResolveBlock resolve,
                            RCTPromiseRejectBlock reject) {
    if (bound < 0) {
        reject(@"RUST_START_FAILED", [NSString stringWithFormat:@"the Rust server did not start (code %d)", bound], nil);
    } else {
        resolve(@(bound));
    }
}

// Settles with a string of the core, and frees it.
static void RNCVSettleCall(char *answer,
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

// `id` where the protocol says `double` or `BOOL` is meant, see above.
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

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
    return std::make_shared<facebook::react::NativeCacheVideoHttpProxySpecJSI>(params);
}

@end

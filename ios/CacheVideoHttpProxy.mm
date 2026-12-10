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
        selector == @selector(rustCancel:listed:resolve:reject:)) {
        Method method = class_getInstanceMethod([self class], selector);
        return [NSMethodSignature signatureWithObjCTypes:method_getTypeEncoding(method)];
    }
    return [super methodSignatureForSelector:selector];
}

#ifdef RNCV_HAS_RUST_CORE
static BOOL RNCVIsBool(id value) {
    return value != nil && CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID();
}

// NULL for anything but a string; the core refuses it.
static const char *RNCVText(id value) {
    return [value isKindOfClass:[NSString class]] ? [(NSString *)value UTF8String] : NULL;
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
#ifdef RNCV_HAS_RUST_CORE
    if (!RNCVIsPort(port)) {
        reject(@"RUST_START_FAILED", @"not a port", nil);
        return;
    }
    RNCVSettleStart(rncv_core_serve([(NSNumber *)port intValue], RNCVText(cacheFolder), RNCVText(denylist)),
                    resolve, reject);
#else
    reject(@"RUST_START_FAILED", @"the Rust core is not in this build", nil);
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

#pragma clang diagnostic pop

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
    return std::make_shared<facebook::react::NativeCacheVideoHttpProxySpecJSI>(params);
}

@end

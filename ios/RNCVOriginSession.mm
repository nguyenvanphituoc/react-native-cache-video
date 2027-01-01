// The iOS side of the core's transport (see rncv_core.h): one NSURLSession data
// task per hop. The sessions follow no redirect and keep no cache; what may be
// asked, and with which headers, is decided by the core before the hop.
// Android counterpart: OriginTransport.kt.
//
// A session carries one hop at a time, and its delegate queue waits while the
// core says the hop is paused: nothing more is read from the connection, and no
// other hop waits. (`suspend` on a task is not used for this: a suspend made
// soon after a resume can be lost, and the whole body then arrives.)
#import "RNCVOriginSession.h"
#import "RNCVRustBridge.h"

#include <atomic>

static RNCVURLSessionConfigurationProvider RNCVProvider;
// Which provider the sessions were made with.
static NSUInteger RNCVGeneration;
// Sessions that carry no hop. Their connections are used again.
static NSMutableArray<NSURLSession *> *RNCVIdle;

static NSObject *RNCVLock(void) {
    static NSObject *lock;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        lock = [NSObject new];
        RNCVIdle = [NSMutableArray array];
    });
    return lock;
}

void RNCVSetURLSessionConfigurationProvider(RNCVURLSessionConfigurationProvider provider) {
    @synchronized (RNCVLock()) {
        RNCVProvider = [provider copy];
        RNCVGeneration++;
        for (NSURLSession *session in RNCVIdle) {
            [session finishTasksAndInvalidate];
        }
        [RNCVIdle removeAllObjects];
    }
}

#ifdef RNCV_HAS_RUST_CORE

// Idle sessions kept; and hops that may wait at once, each on a thread.
static const NSUInteger RNCVMostIdle = 6;
static const int RNCVMostPaused = 16;
static std::atomic<int> RNCVPaused{0};

// What a call of the core needs of a hop in progress.
@interface RNCVHop : NSObject
@property (nonatomic, strong) NSURLSessionDataTask *task;
// Signalled by a resume and by a cancel.
@property (nonatomic, strong) dispatch_semaphore_t resumed;
@end

@implementation RNCVHop
@end

// The delegate of one session, and the hop it carries.
@interface RNCVLane : NSObject <NSURLSessionDataDelegate>
@property (nonatomic) uint64_t hop;
@property (nonatomic) NSUInteger generation;
// The semaphore of the hop carried.
@property (nonatomic, strong) dispatch_semaphore_t resumed;
// The protocol marks the end of a body itself (HTTP/2, HTTP/3).
@property (nonatomic) BOOL framed;
@end

// The hops in progress.
static NSMutableDictionary<NSNumber *, RNCVHop *> *RNCVHops(void) {
    static NSMutableDictionary *hops;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ hops = [NSMutableDictionary dictionary]; });
    return hops;
}

static NSURLSession *RNCVNewSession(void) {
    NSURLSessionConfiguration *configuration = RNCVProvider != nil ? [RNCVProvider() copy] : nil;
    if (configuration == nil) {
        configuration = NSURLSessionConfiguration.defaultSessionConfiguration;
        // no cookie is kept or sent but the ones a request names
        configuration.HTTPShouldSetCookies = NO;
        configuration.HTTPCookieStorage = nil;
    }
    // the library keeps its own files
    configuration.URLCache = nil;
    configuration.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    // This timer also runs while a hop is paused, so the core judges the silence
    // of an origin (30 s), only while it waits for bytes.
    configuration.timeoutIntervalForRequest = 24 * 60 * 60;
    configuration.waitsForConnectivity = NO;
    RNCVLane *lane = [RNCVLane new];
    lane.generation = RNCVGeneration;
    NSOperationQueue *queue = [NSOperationQueue new];
    queue.maxConcurrentOperationCount = 1;
    queue.name = @"rncv-origin";
    return [NSURLSession sessionWithConfiguration:configuration delegate:lane delegateQueue:queue];
}

static RNCVHop *RNCVFind(uint64_t hop) {
    @synchronized (RNCVHops()) {
        return RNCVHops()[@(hop)];
    }
}

static RNCVHop *RNCVTake(uint64_t hop) {
    @synchronized (RNCVHops()) {
        RNCVHop *found = RNCVHops()[@(hop)];
        [RNCVHops() removeObjectForKey:@(hop)];
        return found;
    }
}

static NSURL *RNCVURL(NSString *address) {
    NSURL *url = [NSURL URLWithString:address];
    if (url != nil) {
        return url;
    }
    // Before iOS 17 the few characters the core leaves as they are are refused.
    NSCharacterSet *kept = [NSCharacterSet characterSetWithCharactersInString:@" \"<>\\^`{|}"].invertedSet;
    return [NSURL URLWithString:[address stringByAddingPercentEncodingWithAllowedCharacters:kept]];
}

static void RNCVStartHop(uint64_t hop, const char *method, const char *address,
                         const uint8_t *headers, size_t length, int32_t allowPrivate) {
    @autoreleasepool {
        // iOS tells no address before the request is written, so there is
        // nothing to check here against `allowPrivate`; see docs/security.md.
        NSURL *url = RNCVURL(@(address));
        if (url == nil) {
            rncv_core_hop_end(hop, RNCV_CORE_HOP_UNREACHABLE, 0);
            return;
        }
        NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
        request.HTTPMethod = @(method);
        // Latin-1 takes every byte of a header as it is.
        NSString *lines = [[NSString alloc] initWithBytes:headers length:length
                                                 encoding:NSISOLatin1StringEncoding];
        for (NSString *line in [lines componentsSeparatedByString:@"\n"]) {
            NSRange colon = [line rangeOfString:@":"];
            if (colon.location != NSNotFound) {
                [request addValue:[line substringFromIndex:NSMaxRange(colon)]
               forHTTPHeaderField:[line substringToIndex:colon.location]];
            }
        }
        RNCVHop *started = [RNCVHop new];
        started.resumed = dispatch_semaphore_create(0);
        @synchronized (RNCVLock()) {
            NSURLSession *session = RNCVIdle.lastObject;
            if (session != nil) {
                [RNCVIdle removeLastObject];
            } else {
                session = RNCVNewSession();
            }
            RNCVLane *lane = (RNCVLane *)session.delegate;
            lane.hop = hop;
            lane.framed = NO;
            lane.resumed = started.resumed;
            started.task = [session dataTaskWithRequest:request];
        }
        @synchronized (RNCVHops()) {
            RNCVHops()[@(hop)] = started;
        }
        [started.task resume];
    }
}

static void RNCVResumeHop(uint64_t hop) {
    @autoreleasepool {
        dispatch_semaphore_t resumed = RNCVFind(hop).resumed;
        if (resumed != nil) {
            dispatch_semaphore_signal(resumed);
        }
    }
}

static void RNCVCancelHop(uint64_t hop) {
    @autoreleasepool {
        RNCVHop *cancelled = RNCVTake(hop);
        // The task first: a hop that waits must find it cancelled when it wakes.
        [cancelled.task cancel];
        if (cancelled != nil) {
            dispatch_semaphore_signal(cancelled.resumed);
        }
    }
}

static int32_t RNCVFailure(NSError *error) {
    if (error == nil) {
        return RNCV_CORE_HOP_DONE;
    }
    // A cancel the core did not ask for is a refused authentication challenge,
    // as pinning code makes it; the other codes are TLS failures.
    BOOL refused = error.code == NSURLErrorCancelled ||
        (error.code <= NSURLErrorSecureConnectionFailed && error.code >= NSURLErrorClientCertificateRequired);
    return refused ? RNCV_CORE_HOP_CERTIFICATE : RNCV_CORE_HOP_UNREACHABLE;
}

@implementation RNCVLane

// The 3xx answer is the answer of the hop: the core decides what follows it.
// No challenge method: the system and the app judge the server's certificate.
- (void)URLSession:(NSURLSession *)session
                          task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response
                    newRequest:(NSURLRequest *)request
             completionHandler:(void (^)(NSURLRequest *))completionHandler
{
    completionHandler(nil);
}

- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)task
didReceiveResponse:(NSURLResponse *)response
 completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler
{
    if (![response isKindOfClass:NSHTTPURLResponse.class]) {
        completionHandler(NSURLSessionResponseCancel);
        return;
    }
    NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
    NSMutableString *lines = [NSMutableString string];
    __block BOOL measured = NO;
    __block BOOL decoded = NO;
    [http.allHeaderFields enumerateKeysAndObjectsUsingBlock:^(id key, id value, BOOL *stop) {
        NSString *name = [[key description] lowercaseString];
        NSString *text = [[value description] stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
        [lines appendFormat:@"%@:%@\n", name, text];
        if ([name isEqualToString:@"content-length"]) {
            measured = YES;
        } else if ([name isEqualToString:@"content-encoding"]) {
            // the encodings NSURLSession undoes itself
            decoded = [@[@"gzip", @"x-gzip", @"deflate", @"br"] containsObject:text.lowercaseString];
        }
    }];
    // The length of a decoded body is gone with its encoding; the transfer was
    // still measured by it. A chunked body is not trusted: NSURLSession takes a
    // connection closed between two chunks for the end.
    uint32_t flags = !decoded ? 0 : RNCV_CORE_HOP_DECODED | (measured ? RNCV_CORE_HOP_DELIMITED : 0);
    NSData *data = [lines dataUsingEncoding:NSUTF8StringEncoding];
    rncv_core_hop_response(self.hop, (int32_t)http.statusCode,
                           (const uint8_t *)data.bytes, data.length, flags);
    completionHandler(NSURLSessionResponseAllow);
}

// Waits for the core to read on. NO when the hop is to stop.
- (BOOL)waitToResume:(NSURLSessionTask *)task
{
    if (++RNCVPaused > RNCVMostPaused) {
        --RNCVPaused;
        // Too many hops that nothing reads: this one fails, and can be asked again.
        if (RNCVTake(self.hop) != nil) {
            rncv_core_hop_end(self.hop, RNCV_CORE_HOP_UNREACHABLE, 0);
        }
        return NO;
    }
    dispatch_semaphore_wait(self.resumed, DISPATCH_TIME_FOREVER);
    --RNCVPaused;
    return task.state == NSURLSessionTaskStateRunning;
}

- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)task
    didReceiveData:(NSData *)data
{
    [data enumerateByteRangesUsingBlock:^(const void *bytes, NSRange range, BOOL *stop) {
        int32_t answer = rncv_core_hop_data(self.hop, (const uint8_t *)bytes, range.length);
        if (answer == RNCV_CORE_HOP_GONE ||
            (answer == RNCV_CORE_HOP_PAUSE && ![self waitToResume:task])) {
            [task cancel];
            *stop = YES;
        }
    }];
}

- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)task
 willCacheResponse:(NSCachedURLResponse *)proposedResponse
 completionHandler:(void (^)(NSCachedURLResponse *))completionHandler
{
    completionHandler(nil);
}

- (void)URLSession:(NSURLSession *)session
                          task:(NSURLSessionTask *)task
    didFinishCollectingMetrics:(NSURLSessionTaskMetrics *)metrics
{
    NSString *protocol = metrics.transactionMetrics.lastObject.networkProtocolName;
    self.framed = [protocol hasPrefix:@"h2"] || [protocol hasPrefix:@"h3"];
}

- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
didCompleteWithError:(NSError *)error
{
    // A hop the core cancelled is no longer listed.
    if (RNCVTake(self.hop) != nil) {
        rncv_core_hop_end(self.hop, RNCVFailure(error), self.framed ? RNCV_CORE_HOP_DELIMITED : 0);
    }
    @synchronized (RNCVLock()) {
        if (self.generation == RNCVGeneration && RNCVIdle.count < RNCVMostIdle) {
            [RNCVIdle addObject:session];
        } else {
            [session finishTasksAndInvalidate];
        }
    }
}

@end

void RNCVAttachTransport(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        rncv_core_set_transport(RNCVStartHop, RNCVResumeHop, RNCVCancelHop);
    });
}

#endif

#import "CacheVideoHttpProxy.h"

// Streams a download straight to a file and tracks the in-flight tasks (spec:
// `downloadToFile`, `cancelDownload`). Replaces react-native-blob-util's fetch.
// Android counterpart: DownloadTransport.kt — the two answer the same.
//
// The methods are those of the protocol of the primary class; the primary class
// itself leaves them to its categories.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wobjc-protocol-method-implementation"

// In-flight tasks by requestId. Written from the calling thread and removed from
// the session's callback queue, so every access is under the lock.
static NSMutableDictionary<NSString *, NSURLSessionTask *> *RNCVDownloads(void) {
    static NSMutableDictionary *downloads;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ downloads = [NSMutableDictionary dictionary]; });
    return downloads;
}

static void RNCVDownloadTrack(NSString *requestId, NSURLSessionTask *task) {
    @synchronized (RNCVDownloads()) { RNCVDownloads()[requestId] = task; }
}

static NSURLSessionTask *RNCVDownloadTake(NSString *requestId) {
    @synchronized (RNCVDownloads()) {
        NSURLSessionTask *task = RNCVDownloads()[requestId];
        [RNCVDownloads() removeObjectForKey:requestId];
        return task;
    }
}

// One session for all downloads: a connection pool of its own, no cache (the
// library keeps its own), cookies off.
static NSURLSession *RNCVDownloadSession(void) {
    static NSURLSession *session;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSURLSessionConfiguration *configuration = NSURLSessionConfiguration.defaultSessionConfiguration;
        configuration.URLCache = nil;
        configuration.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        configuration.HTTPShouldSetCookies = NO;
        session = [NSURLSession sessionWithConfiguration:configuration];
    });
    return session;
}

// {status, headers, contentLength, contentRange}, the headers as the origin sent
// them (contentLengthOf/contentRangeOf scan them case-insensitively).
static NSString *RNCVDownloadResult(NSHTTPURLResponse *response) {
    NSMutableDictionary *headers = [NSMutableDictionary dictionary];
    NSNumber *contentLength = nil;
    NSString *contentRange = nil;
    for (id key in response.allHeaderFields) {
        NSString *name = [key description];
        NSString *value = [response.allHeaderFields[key] description];
        headers[name] = value;
        if ([name caseInsensitiveCompare:@"Content-Length"] == NSOrderedSame) {
            contentLength = @(value.longLongValue);
        } else if ([name caseInsensitiveCompare:@"Content-Range"] == NSOrderedSame) {
            contentRange = value;
        }
    }
    NSDictionary *result = @{
        @"status": @(response.statusCode),
        @"headers": headers,
        @"contentLength": contentLength ?: NSNull.null,
        @"contentRange": contentRange ?: NSNull.null,
    };
    NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

@implementation CacheVideoHttpProxy (Download)

// Non-2xx origin status still RESOLVES; a transport or write failure, or a
// cancelDownload for the same requestId, rejects.
RCT_EXPORT_METHOD(downloadToFile: (NSString *) url
                  headersJson: (NSString *) headersJson
                  destPath: (NSString *) destPath
                  requestId: (NSString *) requestId
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    NSURL *address = [NSURL URLWithString:url];
    if (!address || !address.scheme) {
        reject(@"DOWNLOAD_FAILED", [NSString stringWithFormat:@"not a url: %@", url], nil);
        return;
    }
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:address];
    // a malformed headersJson is ignored, as on Android
    NSData *json = [headersJson dataUsingEncoding:NSUTF8StringEncoding];
    id headers = json.length ? [NSJSONSerialization JSONObjectWithData:json options:0 error:nil] : nil;
    if ([headers isKindOfClass:NSDictionary.class]) {
        [(NSDictionary *)headers enumerateKeysAndObjectsUsingBlock:^(id key, id value, BOOL *stop) {
            if (value != NSNull.null) {
                [request setValue:[value description] forHTTPHeaderField:[key description]];
            }
        }];
    }

    NSURLSessionDownloadTask *task = [RNCVDownloadSession() downloadTaskWithRequest:request
        completionHandler:^(NSURL *location, NSURLResponse *response, NSError *error) {
            RNCVDownloadTake(requestId);
            NSHTTPURLResponse *http = [response isKindOfClass:NSHTTPURLResponse.class] ? (NSHTTPURLResponse *)response : nil;
            if (error || !http || !location) {
                BOOL cancelled = error.code == NSURLErrorCancelled;
                reject(cancelled ? @"DOWNLOAD_CANCELLED" : @"DOWNLOAD_FAILED",
                       cancelled ? [NSString stringWithFormat:@"downloadToFile cancelled for %@", requestId]
                                 : (error.localizedDescription ?: @"downloadToFile failed"),
                       error);
                return;
            }
            // `location` is deleted when this block returns: move it now. A
            // rename within the volume; the destination is replaced.
            NSError *moveError = nil;
            NSFileManager *files = NSFileManager.defaultManager;
            [files createDirectoryAtPath:destPath.stringByDeletingLastPathComponent
             withIntermediateDirectories:YES attributes:nil error:nil];
            [files removeItemAtPath:destPath error:nil];
            if (![files moveItemAtURL:location toURL:[NSURL fileURLWithPath:destPath] error:&moveError]) {
                reject(@"DOWNLOAD_FAILED", moveError.localizedDescription ?: @"cannot write the file", moveError);
                return;
            }
            resolve(RNCVDownloadResult(http));
        }];
    RNCVDownloadTrack(requestId, task);
    [task resume];
}

// No tracked task (finished, cancelled, never started) resolves as a no-op.
RCT_EXPORT_METHOD(cancelDownload: (NSString *) requestId
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    [RNCVDownloadTake(requestId) cancel];
    resolve(nil);
}

@end

#pragma clang diagnostic pop

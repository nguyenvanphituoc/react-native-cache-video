#import "CacheVideoHttpProxy.h"

// The file system methods of the module (spec: NativeCacheVideoHttpProxy.ts,
// `fs*`). Replaces react-native-blob-util's `fs`. Android counterpart:
// FileSystemOps.kt — the two answer the same.
//
// The methods are those of the protocol of the primary class; the primary class
// itself leaves them to its categories.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wobjc-protocol-method-implementation"

static NSString *RNCVFsPath(NSString *path) {
    return [path hasPrefix:@"file://"] ? [path substringFromIndex:7] : path;
}

static NSString *RNCVFsJSON(id object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
    return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"{}";
}

static NSDictionary *RNCVFsStat(NSString *path, NSError **error) {
    NSDictionary *attributes = [NSFileManager.defaultManager attributesOfItemAtPath:path error:error];
    if (!attributes) {
        return nil;
    }
    BOOL directory = [attributes[NSFileType] isEqualToString:NSFileTypeDirectory];
    NSDate *modified = attributes[NSFileModificationDate];
    return @{
        @"type": directory ? @"directory" : @"file",
        @"size": directory ? @0 : (attributes[NSFileSize] ?: @0),
        @"path": path,
        @"filename": path.lastPathComponent,
        @"lastModified": @((long long)(modified.timeIntervalSince1970 * 1000.0)),
    };
}

static void RNCVFsReject(RCTPromiseRejectBlock reject, NSError *error, NSString *path) {
    BOOL missing = [error.domain isEqualToString:NSCocoaErrorDomain] &&
        (error.code == NSFileNoSuchFileError || error.code == NSFileReadNoSuchFileError);
    reject(missing ? @"FS_NOT_FOUND" : @"FS_FAILED",
           error.localizedDescription ?: [NSString stringWithFormat:@"file system call failed: %@", path],
           error);
}

// Off the module's own queue: reading a video segment must not hold up the proxy
// server's `respond` calls behind it.
static void RNCVFsRun(dispatch_block_t block) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), block);
}

static BOOL RNCVFsEnsureParent(NSString *path, NSError **error) {
    return [NSFileManager.defaultManager createDirectoryAtPath:path.stringByDeletingLastPathComponent
                                   withIntermediateDirectories:YES
                                                    attributes:nil
                                                         error:error];
}

@implementation CacheVideoHttpProxy (FileSystem)

// The two folders blob-util called CacheDir and DocumentDir, so a cache written
// by an earlier version is found where it was left.
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(fsDirs)
{
    NSString *cache = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES).firstObject ?: @"";
    NSString *document = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES).firstObject ?: @"";
    return RNCVFsJSON(@{@"cache": cache, @"document": document});
}

RCT_EXPORT_METHOD(fsStat: (NSString *) path
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *target = RNCVFsPath(path);
        NSError *error = nil;
        NSDictionary *stat = RNCVFsStat(target, &error);
        stat ? resolve(RNCVFsJSON(stat)) : RNCVFsReject(reject, error, target);
    });
}

RCT_EXPORT_METHOD(fsList: (NSString *) path
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *folder = RNCVFsPath(path);
        NSError *error = nil;
        NSArray<NSString *> *names = [NSFileManager.defaultManager contentsOfDirectoryAtPath:folder error:&error];
        if (!names) {
            RNCVFsReject(reject, error, folder);
            return;
        }
        NSMutableArray *stats = [NSMutableArray array];
        for (NSString *name in names) {
            NSDictionary *stat = RNCVFsStat([folder stringByAppendingPathComponent:name], nil);
            if (stat) {
                [stats addObject:stat];
            }
        }
        resolve(RNCVFsJSON(stats));
    });
}

RCT_EXPORT_METHOD(fsMkdir: (NSString *) path
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *folder = RNCVFsPath(path);
        NSError *error = nil;
        if ([NSFileManager.defaultManager createDirectoryAtPath:folder
                                    withIntermediateDirectories:YES
                                                     attributes:nil
                                                          error:&error]) {
            resolve(nil);
        } else {
            RNCVFsReject(reject, error, folder);
        }
    });
}

// Nothing there is not an error: the call is for making sure it is gone.
RCT_EXPORT_METHOD(fsRemove: (NSString *) path
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *target = RNCVFsPath(path);
        NSError *error = nil;
        if (![NSFileManager.defaultManager fileExistsAtPath:target] ||
            [NSFileManager.defaultManager removeItemAtPath:target error:&error]) {
            resolve(nil);
        } else {
            RNCVFsReject(reject, error, target);
        }
    });
}

// A rename within a volume, replacing what is at `to`: `rename(2)` is atomic, and
// unlike NSFileManager's moveItemAtPath it does not fail on an existing file.
RCT_EXPORT_METHOD(fsMove: (NSString *) from
                  to: (NSString *) to
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *source = RNCVFsPath(from);
        NSString *dest = RNCVFsPath(to);
        NSError *error = nil;
        if (![NSFileManager.defaultManager fileExistsAtPath:source]) {
            reject(@"FS_NOT_FOUND", [NSString stringWithFormat:@"nothing at %@", source], nil);
            return;
        }
        if (!RNCVFsEnsureParent(dest, &error)) {
            RNCVFsReject(reject, error, dest);
            return;
        }
        if (rename(source.fileSystemRepresentation, dest.fileSystemRepresentation) == 0) {
            resolve(nil);
            return;
        }
        // another volume: copy, then delete
        [NSFileManager.defaultManager removeItemAtPath:dest error:nil];
        if ([NSFileManager.defaultManager copyItemAtPath:source toPath:dest error:&error]) {
            [NSFileManager.defaultManager removeItemAtPath:source error:nil];
            resolve(nil);
        } else {
            RNCVFsReject(reject, error, dest);
        }
    });
}

RCT_EXPORT_METHOD(fsCopy: (NSString *) from
                  to: (NSString *) to
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *source = RNCVFsPath(from);
        NSString *dest = RNCVFsPath(to);
        NSError *error = nil;
        if (![NSFileManager.defaultManager fileExistsAtPath:source]) {
            reject(@"FS_NOT_FOUND", [NSString stringWithFormat:@"nothing at %@", source], nil);
            return;
        }
        if (!RNCVFsEnsureParent(dest, &error)) {
            RNCVFsReject(reject, error, dest);
            return;
        }
        [NSFileManager.defaultManager removeItemAtPath:dest error:nil];
        if ([NSFileManager.defaultManager copyItemAtPath:source toPath:dest error:&error]) {
            resolve(nil);
        } else {
            RNCVFsReject(reject, error, dest);
        }
    });
}

RCT_EXPORT_METHOD(fsRead: (NSString *) path
                  encoding: (NSString *) encoding
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *source = RNCVFsPath(path);
        NSError *error = nil;
        NSData *data = [NSData dataWithContentsOfFile:source options:0 error:&error];
        if (!data) {
            RNCVFsReject(reject, error, source);
            return;
        }
        if ([encoding isEqualToString:@"base64"]) {
            resolve([data base64EncodedStringWithOptions:0]);
            return;
        }
        NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        if (!text) {
            // Android refuses the same file: neither answers with a made-up text.
            reject(@"FS_FAILED", @"the file is not valid UTF-8", nil);
            return;
        }
        resolve(text);
    });
}

RCT_EXPORT_METHOD(fsWrite: (NSString *) path
                  content: (NSString *) content
                  encoding: (NSString *) encoding
                  resolve: (RCTPromiseResolveBlock) resolve
                  reject: (RCTPromiseRejectBlock) reject)
{
    RNCVFsRun(^{
        NSString *target = RNCVFsPath(path);
        NSError *error = nil;
        NSData *data = [encoding isEqualToString:@"base64"]
            ? [[NSData alloc] initWithBase64EncodedString:content options:NSDataBase64DecodingIgnoreUnknownCharacters]
            : [content dataUsingEncoding:NSUTF8StringEncoding];
        if (!data) {
            reject(@"FS_FAILED", @"content is not valid for its encoding", nil);
            return;
        }
        if (!RNCVFsEnsureParent(target, &error) || ![data writeToFile:target options:0 error:&error]) {
            RNCVFsReject(reject, error, target);
            return;
        }
        resolve(nil);
    });
}

@end

#pragma clang diagnostic pop

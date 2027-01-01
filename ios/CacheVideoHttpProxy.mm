#import "CacheVideoHttpProxy.h"
#import <React/RCTBridgeModule.h>

#import <objc/runtime.h>


// The Rust-core methods of the protocol are implemented in the categories
// CacheVideoHttpProxy+RustServer.mm, +RustPolicy.mm and +RustCache.mm, which
// the compiler cannot see from here.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wprotocol"

@implementation CacheVideoHttpProxy

RCT_EXPORT_MODULE(CacheVideoHttpProxy)

// The two folders the library keeps files in, as JSON {"cache","document"}. A
// cache written by an earlier version is found where it was left. Android
// counterpart: `fsDirs` in CacheVideoHttpProxyModule.kt.
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(fsDirs)
{
    NSString *cache = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES).firstObject ?: @"";
    NSString *document = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES).firstObject ?: @"";
    NSData *json = [NSJSONSerialization dataWithJSONObject:@{@"cache": cache, @"document": document}
                                                   options:0
                                                     error:nil];
    return [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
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
    if (selector == @selector(rustServe:cacheFolder:denylist:resolve:reject:) ||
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

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
    return std::make_shared<facebook::react::NativeCacheVideoHttpProxySpecJSI>(params);
}

@end

#pragma clang diagnostic pop

#import "RNCacheVideoHttpProxySpec.h"

@interface CacheVideoHttpProxy : NSObject <NativeCacheVideoHttpProxySpec> {
    NSMutableDictionary* _completionBlocks;
    BOOL _stopped; // guarded by @synchronized (self)
}
@end

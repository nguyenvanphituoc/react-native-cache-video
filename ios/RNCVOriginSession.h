// The network stack the video cache asks origins with: NSURLSession, so the
// system proxy and PAC, App Transport Security and `NSPinnedDomains` of the
// app apply to playback and prefetch. Import this header to give the sessions
// your own configuration.
#import <Foundation/Foundation.h>

typedef NSURLSessionConfiguration *_Nonnull (^RNCVURLSessionConfigurationProvider)(void);

// `provider` is asked for a configuration for each session the library makes
// (a few: one per request in progress); nil goes back to the default one. Call
// it early, such as in `application:didFinishLaunchingWithOptions:`. The
// library copies the configuration and sets on the copy: no URL cache, its own
// request timeout and no waiting for connectivity. A background configuration
// cannot be used.
//
// React Native's `RCTSetCustomNSURLSessionConfigurationProvider` has no getter,
// so an app that uses it gives the same block here.
FOUNDATION_EXPORT void RNCVSetURLSessionConfigurationProvider(
    RNCVURLSessionConfigurationProvider _Nullable provider);

# The core's JNI functions are found by the name of this class and its native
# methods, which a shrinker would otherwise rename or remove.
-keep class com.cachevideo.RustCore { *; }
# The core calls the transport's start, resume and cancel by name.
-keep class com.cachevideo.OriginTransport { *; }

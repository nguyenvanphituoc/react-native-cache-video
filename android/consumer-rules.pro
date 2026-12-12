# The Rust core reaches the certificate verifier's Kotlin component by name, so
# a shrinker sees no use of it.
-keep, includedescriptorclasses class org.rustls.platformverifier.** { *; }
# The core's JNI functions are found by the name of this class and its native
# methods, which a shrinker would otherwise rename or remove.
-keep class com.cachevideo.RustCore { *; }

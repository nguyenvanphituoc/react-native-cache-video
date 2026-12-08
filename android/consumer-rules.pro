# Rust core spike: the Rust code reaches the certificate verifier's Kotlin
# component by name, so a shrinker sees no use of it.
-keep, includedescriptorclasses class org.rustls.platformverifier.** { *; }

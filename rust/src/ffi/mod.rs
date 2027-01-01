//! The entry points the apps call: C for iOS, JNI for Android. What only a
//! foreign call can reach, the platform log and the Android collator, is handed
//! to the model from here.

#[cfg(target_os = "android")]
mod android;
#[cfg(not(target_os = "android"))]
pub mod ios;

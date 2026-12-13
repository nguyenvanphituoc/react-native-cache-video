//! The Android side of the parameter order.

use jni::objects::JValue;
use jni::JavaVM;

use super::JAVA;

/// Orders parameters by name as `localeCompare` does on Android: with the
/// collator of the current locale. Without a Java machine the order stays.
pub(crate) fn sort_by_name(pairs: &mut [(String, String)]) {
    if pairs.len() < 2 {
        return;
    }
    let Some(Ok(mut env)) = JAVA.get().map(JavaVM::attach_current_thread) else {
        return;
    };
    let capacity = i32::try_from(pairs.len()).map_or(i32::MAX, |n| n.saturating_add(8));
    let sorted: jni::errors::Result<()> = env.with_local_frame(capacity, |env| {
        let collator = env
            .call_static_method(
                "java/text/Collator",
                "getInstance",
                "()Ljava/text/Collator;",
                &[],
            )?
            .l()?;
        let mut named = Vec::with_capacity(pairs.len());
        for pair in pairs.iter() {
            named.push((env.new_string(&pair.0)?, pair.clone()));
        }
        named.sort_by(|(a, _), (b, _)| {
            env.call_method(
                &collator,
                "compare",
                "(Ljava/lang/String;Ljava/lang/String;)I",
                &[JValue::Object(a), JValue::Object(b)],
            )
            .and_then(|order| order.i())
            .map_or(std::cmp::Ordering::Equal, |order| order.cmp(&0))
        });
        for (slot, (_, pair)) in pairs.iter_mut().zip(named) {
            *slot = pair;
        }
        Ok(())
    });
    if sorted.is_err() {
        let _ = env.exception_clear();
    }
}

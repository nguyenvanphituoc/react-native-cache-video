//! What the app is told about one video of the cache.

use std::path::Path;

use crate::model::registry::{array, quoted};

/// The key of an address and, when its video is cached, the file and its size.
pub(crate) fn lookup(key: &str, file: Option<(&Path, u64)>) -> String {
    let found = file.map_or_else(
        || "\"cached\":false".to_string(),
        |(path, bytes)| {
            let path = quoted(&path.to_string_lossy());
            format!("\"cached\":true,\"path\":{path},\"bytes\":{bytes}")
        },
    );
    format!("{{\"code\":0,\"key\":{},{found}}}", quoted(key))
}

/// The key of a removed video and the files that were deleted.
pub(crate) fn removed(key: &str, files: &[String]) -> String {
    let files = array(files.iter().map(|file| quoted(file)));
    format!("{{\"code\":0,\"key\":{},\"removed\":{files}}}", quoted(key))
}

//! Spike of a shared native core: a loopback file server with byte ranges, one
//! HTTPS request checked by the platform certificate verifier, and the entry
//! points the iOS and Android modules call.
//!
//! The release profile aborts on panic, so nothing on a request path or behind
//! an entry point may panic: it would take the host app down.

pub mod certificate;
pub mod server;

#[cfg(target_os = "android")]
mod android;
#[cfg(not(target_os = "android"))]
pub mod ios;

use std::path::Path;
use std::sync::Mutex;

/// What the C and JNI bridges return instead of a port.
pub const INVALID_ARGUMENT: i32 = -1;
pub const SAMPLE_NOT_FOUND: i32 = -2;
pub const NO_SERVER: i32 = -3;

static RUNNING: Mutex<Option<u16>> = Mutex::new(None);

#[derive(Debug, PartialEq, Eq)]
pub enum StartError {
    /// The folder does not hold `sample/index.m3u8` and `sample/video.mp4`.
    SampleNotFound,
    /// No port could be bound, or the request log could not be opened.
    NoServer(String),
}

/// Starts the server once per process. A later call returns the running port and
/// ignores its arguments.
///
/// `root` is the folder that contains `sample/`: players ask for
/// `/sample/index.m3u8` and `/sample/video.mp4`.
pub fn start(root: &Path, log_dir: &Path) -> Result<u16, StartError> {
    let mut running = RUNNING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(port) = *running {
        return Ok(port);
    }
    let sample = root.join("sample");
    if !sample.join("index.m3u8").is_file() || !sample.join("video.mp4").is_file() {
        return Err(StartError::SampleNotFound);
    }
    let address =
        server::spawn(root, log_dir).map_err(|error| StartError::NoServer(error.to_string()))?;
    *running = Some(address.port());
    Ok(address.port())
}

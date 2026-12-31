//! The length of the whole resource, by the file that keeps a part of it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// The length of the whole resource, by the file that keeps a part of it. Of
/// the process, not of one server: a restart on a new port keeps them.
static TOTALS: Mutex<BTreeMap<PathBuf, u64>> = Mutex::new(BTreeMap::new());

pub(super) fn totals() -> MutexGuard<'static, BTreeMap<PathBuf, u64>> {
    TOTALS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Tells the core how long the resource is that `part_file` keeps a part of.
/// A part whose total is not known is served as 200.
pub fn save_total(part_file: PathBuf, total: u64) {
    totals().insert(part_file, total);
}

/// Forgets the length of the whole resource that `part_file` kept a part of.
pub(crate) fn forget_total(part_file: &Path) {
    totals().remove(part_file);
}

//! A 600 MiB MP4 passes through the core without being held in memory. Slow:
//! run with `-- --ignored`.

mod common;

use common::videos::{patterned, read_checked};
use common::{caching, eventually, proxied, Folder, Player};

const MIB: usize = 1024 * 1024;
const LENGTH: usize = 600 * MIB;
const BOUND: usize = 64 * MIB;

/// The most this process has held resident, in bytes.
fn peak_resident() -> usize {
    // SAFETY: `getrusage` fills the struct it is given.
    let usage = unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, &mut usage), 0);
        usage
    };
    let peak = usize::try_from(usage.ru_maxrss).unwrap();
    // Apple counts bytes, Linux counts kibibytes.
    if cfg!(target_vendor = "apple") {
        peak
    } else {
        peak * 1024
    }
}

#[test]
#[ignore = "downloads 600 MiB twice"]
fn a_600_mib_mp4_raises_memory_by_at_most_64_mib() {
    let upstream = patterned(LENGTH);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let before = peak_resident();

    for (path, range, status) in [
        ("/plain.mp4", "", 200),
        ("/ranged.mp4", "Range: bytes=0-\r\n", 206),
    ] {
        let address = upstream.url(path);
        let target = proxied(&address);
        let player = Player::ask(server.port(), "GET", &target, range);
        read_checked(player, status, LENGTH, 0);
        let file = folder.file(&address);
        eventually("the file to be kept", || {
            std::fs::metadata(&file).is_ok_and(|about| about.len() == LENGTH as u64)
        });
        let rise = peak_resident() - before;
        println!("{path}: peak resident memory rose by {} KiB", rise / 1024);
        assert!(rise <= BOUND, "{path}: rose by {rise} bytes");
    }
    assert_eq!(upstream.requests(), 2);
}

//! A cache of thousands of files starts and clears in seconds, and a run of
//! writes does not rewrite the whole index each time.

mod common;

use std::path::Path;
use std::time::{Duration, Instant};

use common::Folder;
use rncv_core::index::{Index, NewFile, PolicyKind, INDEX_FILE};

const JOURNAL: &str = "rncv-core-index.journal";

fn file_of(key: &str) -> String {
    format!("react-native-cache-video-{key}.ts")
}

fn fill(folder: &Folder, count: usize) {
    for number in 0..count {
        folder.write(&file_of(&format!("v{number}")), 8);
    }
}

fn cache_files(folder: &Path) -> usize {
    std::fs::read_dir(folder)
        .unwrap()
        .filter(|entry| {
            let name = entry.as_ref().unwrap().file_name();
            name.to_string_lossy()
                .starts_with("react-native-cache-video-")
        })
        .count()
}

/// The time to start and the time to clear a folder of `count` files.
fn timed(count: usize) -> (Duration, Duration, usize) {
    let folder = Folder::new();
    fill(&folder, count);
    let begun = Instant::now();
    let index = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;
    let started = begun.elapsed();
    assert_eq!(index.keys().len(), count);
    let begun = Instant::now();
    let removed = index.clear(&[]);
    let cleared = begun.elapsed();
    assert_eq!(removed.len(), count);
    assert_eq!(cache_files(&folder.0), 0, "no cache file is left");
    (started, cleared, count)
}

#[test]
fn ten_thousand_files_start_and_clear_in_under_five_seconds_each() {
    let (started, cleared, _) = timed(10_000);

    assert!(started < Duration::from_secs(5), "start {started:?}");
    assert!(cleared < Duration::from_secs(5), "clear {cleared:?}");
    println!("10,000 files: start {started:?}, clear {cleared:?}");
}

#[test]
fn the_time_grows_in_line_with_the_count() {
    // The best of three, so one slow moment on the machine decides nothing.
    let best = |count: usize| {
        (0..3).map(|_| timed(count)).fold(
            (Duration::MAX, Duration::MAX),
            |(start, clear), (s, c, _)| (start.min(s), clear.min(c)),
        )
    };
    let small = best(4_000);
    let ten = best(10_000);
    let twenty = best(20_000);

    println!("4,000 {small:?}; 10,000 {ten:?}; 20,000 {twenty:?}");
    let slack = Duration::from_millis(50);
    assert!(
        twenty.0 < ten.0.mul_f64(2.5) + slack,
        "start {twenty:?} against {ten:?}"
    );
    assert!(
        twenty.1 < ten.1.mul_f64(2.5) + slack,
        "clear {twenty:?} against {ten:?}"
    );
    assert!(small.0 <= ten.0 + slack && small.1 <= ten.1 + slack);
}

#[test]
fn a_thousand_writes_rewrite_the_index_in_part_and_it_stays_small() {
    let folder = Folder::new();
    let index = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;
    let before = index.written_bytes();
    for number in 0..1_000 {
        let name = file_of(&format!("w{number}"));
        folder.write(&name, 8);
        let files = [NewFile {
            name: &name,
            bytes: 8,
            total: None,
        }];
        assert_eq!(index.register(&format!("w{number}"), &files), 1);
    }
    let written = index.written_bytes() - before;
    let on_disk = |name: &str| std::fs::metadata(folder.0.join(name)).map_or(0, |m| m.len());
    let in_use = on_disk(INDEX_FILE) + on_disk(JOURNAL);

    // what the index is, written whole
    index.flush();
    let whole = on_disk(INDEX_FILE);
    println!("1,000 writes: {written} bytes written, {in_use} on disk, {whole} whole");

    assert!(in_use < 2 * whole, "on disk {in_use}, the entries {whole}");
    // Whole each time it would be about 500 times the final size.
    assert!(
        written < 10 * whole,
        "written {written}, the entries {whole}"
    );
    assert!(!folder.exists(JOURNAL), "a whole write ends the journal");

    // the changes in the journal are there after a stop, too
    for number in 1_000..1_100 {
        let name = file_of(&format!("w{number}"));
        folder.write(&name, 8);
        let files = [NewFile {
            name: &name,
            bytes: 8,
            total: None,
        }];
        index.register(&format!("w{number}"), &files);
    }
    index.remove("w5", &[]);
    std::mem::forget(index);
    assert!(
        folder.exists(JOURNAL),
        "the last changes are in the journal"
    );

    let again = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;
    let keys = again.keys();
    assert_eq!(keys.len(), 1_099);
    assert!(!keys.contains(&"w5".to_string()));
    assert_eq!(keys.last().map(String::as_str), Some("w1099"));
    assert!(!folder.exists(&file_of("w5")));
}

#[test]
fn a_clear_cut_short_leaves_an_index_that_lists_no_deleted_file() {
    let folder = Folder::new();
    let index = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;
    for number in 0..120 {
        let name = file_of(&format!("c{number}"));
        folder.write(&name, 8);
        let files = [NewFile {
            name: &name,
            bytes: 8,
            total: None,
        }];
        index.register(&format!("c{number}"), &files);
    }
    // The process is killed after half the files were deleted, before the
    // index was told: nothing runs, nothing is written.
    std::mem::forget(index);
    for number in (0..120).step_by(2) {
        std::fs::remove_file(folder.0.join(file_of(&format!("c{number}")))).unwrap();
    }
    // and the last write of the journal is cut in the middle
    let journal = folder.0.join(JOURNAL);
    let mut text = std::fs::read_to_string(&journal).unwrap();
    text.push_str("{\"o\":\"p\",\"k\":\"zz");
    std::fs::write(&journal, text).unwrap();

    let again = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;

    let keys = again.keys();
    assert_eq!(keys.len(), 60);
    for key in &keys {
        assert!(folder.exists(&file_of(key)), "{key} is listed but gone");
    }
    assert!(
        !folder.exists(JOURNAL),
        "the journal is folded into the index file"
    );
}

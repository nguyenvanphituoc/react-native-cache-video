//! Reads of a video are counted and handed out in batches; counts that are not
//! polled add up, and none is lost.

mod common;

use std::sync::Arc;

use common::Folder;
use rncv_core::index::{Index, NewFile, PolicyKind};
use rncv_core::Journal;
use serde_json::Value;

fn file_of(key: &str) -> String {
    format!("react-native-cache-video-{key}.ts")
}

fn add(folder: &Folder, index: &Index, key: &str) {
    let name = file_of(key);
    folder.write(&name, 4);
    let file = NewFile {
        name: &name,
        bytes: 4,
        total: None,
    };
    assert_eq!(index.register(key, &[file]), 1);
}

fn start(folder: &Folder) -> Arc<Index> {
    Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index
}

fn batch(index: &Index) -> Vec<(String, u64)> {
    index.take_access_batch()
}

#[test]
fn five_reads_of_two_videos_come_out_as_one_batch_of_two_counts() {
    let folder = Folder::new();
    let index = start(&folder);
    add(&folder, &index, "x");
    add(&folder, &index, "y");

    for key in ["x", "y", "x", "x", "y"] {
        assert!(index.access(key));
    }

    assert_eq!(batch(&index), [("x".to_string(), 3), ("y".to_string(), 2)]);
    assert!(batch(&index).is_empty(), "handed out once");
}

#[test]
fn no_read_gives_no_batch_and_a_hundred_thousand_reads_give_one_count() {
    let folder = Folder::new();
    let index = start(&folder);
    add(&folder, &index, "x");
    assert!(batch(&index).is_empty());

    for _ in 0..100_000 {
        index.access("x");
    }

    assert_eq!(batch(&index), [("x".to_string(), 100_000)]);
    assert!(batch(&index).is_empty());
}

#[test]
fn a_video_the_index_does_not_list_is_not_counted_and_is_no_error() {
    let folder = Folder::new();
    let index = start(&folder);
    add(&folder, &index, "x");

    assert!(!index.access("nobody"));
    assert!(!index.access(""));
    index.access("x");

    assert_eq!(batch(&index), [("x".to_string(), 1)]);
}

#[test]
fn counts_gathered_between_polls_are_their_sum() {
    let folder = Folder::new();
    let index = start(&folder);
    add(&folder, &index, "x");
    add(&folder, &index, "y");

    for _ in 0..4 {
        index.access("x");
    }
    index.access("y");
    for _ in 0..3 {
        index.access("x");
    }

    assert_eq!(batch(&index), [("x".to_string(), 7), ("y".to_string(), 1)]);
}

#[test]
fn counts_not_polled_when_the_core_stops_are_there_at_the_next_start() {
    let folder = Folder::new();
    let index = start(&folder);
    add(&folder, &index, "x");
    for _ in 0..7 {
        index.access("x");
    }
    drop(index);

    let again = start(&folder);

    assert_eq!(batch(&again), [("x".to_string(), 7)]);
    drop(again);
    assert!(batch(&start(&folder)).is_empty(), "taken counts are gone");
}

#[test]
fn the_same_holds_for_a_big_index_that_keeps_a_journal() {
    let folder = Folder::new();
    let index = start(&folder);
    for number in 0..200 {
        add(&folder, &index, &format!("k{number:03}"));
    }
    for _ in 0..5 {
        index.access("k007");
    }
    index.access("k150");
    drop(index);

    let again = start(&folder);

    assert_eq!(
        batch(&again),
        [("k007".to_string(), 5), ("k150".to_string(), 1)]
    );
}

#[test]
fn the_poll_answer_carries_the_batch_and_leaves_it_out_when_there_is_none() {
    let folder = Folder::new();
    let index = start(&folder);
    let journal = Journal::default();
    journal.attach(Some(Arc::clone(&index)));
    add(&folder, &index, "x");
    // `register` is not a read; the poll answer has no batch yet
    let first: Value = serde_json::from_str(&journal.take(1)).unwrap();
    assert!(first.get("accessBatch").is_none());

    index.access("x");
    index.access("x");
    let second: Value = serde_json::from_str(&journal.take(1)).unwrap();
    assert_eq!(
        second["accessBatch"],
        serde_json::json!([{ "key": "x", "count": 2 }])
    );
    let third: Value = serde_json::from_str(&journal.take(1)).unwrap();
    assert!(third.get("accessBatch").is_none());
}

//! One request that fetches, and may write, something of a video.

use super::Writing;

impl Writing {
    /// Runs `write`, which puts `file` in place, unless the video was cancelled
    /// since the start, and reports the file. `false` when nothing was written.
    pub fn keep(
        &self,
        file: &str,
        bytes: u64,
        total: Option<u64>,
        write: impl FnOnce() -> bool,
    ) -> bool {
        let mut state = self.journal.lock();
        let kept = state.allows(self) && write();
        if kept {
            state.file_report(&self.video, file, bytes, total);
        }
        kept
    }

    /// The origin's playlist is served; `store` writes it.
    pub fn fresh(&self, bytes: u64, store: impl FnOnce() -> bool) {
        let mut state = self.journal.lock();
        state.current.clone_from(&self.video);
        if !state.allows(self) {
            return;
        }
        let stored = store();
        if stored {
            let video = state.videos.entry(self.video.clone()).or_default();
            video.files.insert(self.video.clone());
        }
        state.playlist_report(&self.video, "MISS", stored.then_some(bytes));
    }

    /// The stored copy of the playlist is served.
    pub fn stale(&self, bytes: u64) {
        let mut state = self.journal.lock();
        state.current.clone_from(&self.video);
        if !state.allows(self) {
            return;
        }
        let video = state.videos.entry(self.video.clone()).or_default();
        video.files.insert(self.video.clone());
        state.playlist_report(&self.video, "STALE-FALLBACK", Some(bytes));
    }

    /// No playlist could be served.
    pub fn failed(&self) {
        let mut state = self.journal.lock();
        if state.allows(self) {
            state.playlist_report(&self.video, "MISS", None);
        }
    }

    /// The files that this playlist lists, each with whether it is a playlist:
    /// they belong to this video.
    pub fn lists(&self, files: Vec<(bool, String)>) {
        let mut state = self.journal.lock();
        // What the folder held without anyone listing it is this video's.
        if let Some(index) = state.index.as_ref().filter(|_| state.allows(self)) {
            let names = files.iter().map(|(_, file)| file.clone()).collect();
            index.adopt(&self.video, &names);
        }
        for (playlist, file) in files {
            if playlist {
                let video = state.videos.entry(self.video.clone()).or_default();
                video.listed.insert(file.clone());
            }
            state.owners.insert(file, self.video.clone());
        }
    }
}

impl Drop for Writing {
    fn drop(&mut self) {
        if let Some(video) = self.journal.lock().videos.get_mut(&self.video) {
            video.running = video.running.saturating_sub(1);
        }
        // After the journal is let go: the release may evict, which takes time.
        if let Some((index, owner)) = self.held.take() {
            index.release(&owner);
        }
    }
}

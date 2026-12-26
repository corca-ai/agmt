//! How far the making of a past has come. The process that makes it writes
//! this as lines on its standard error, a few times a second, and the
//! server that started it (`open.rs`) reads them there.

use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
};
use std::time::{Duration, Instant};

/// Whether anyone reads the progress. Nothing is written otherwise.
static WANTED: AtomicBool = AtomicBool::new(false);
static DONE: AtomicUsize = AtomicUsize::new(0);
static ALL: AtomicUsize = AtomicUsize::new(0);
/// What is being done, and when a line about it was last written.
static LAST: Mutex<Option<(&str, Instant)>> = Mutex::new(None);

/// What every line about progress begins with, to be told from the others.
const MARK: &str = "progress ";

/// Has the progress written from now on.
pub fn enable() {
    WANTED.store(true, Relaxed);
}

/// Begins the work called `what`, which goes through `all` commits.
pub fn begin(what: &'static str, all: usize) {
    if WANTED.load(Relaxed) {
        DONE.store(0, Relaxed);
        ALL.store(all, Relaxed);
        *LAST.lock().unwrap() = Some((what, Instant::now()));
        eprintln!("{MARK}{what} 0 {all}");
    }
}

/// Notes that `count` more commits are done.
pub fn more(count: usize) {
    if !WANTED.load(Relaxed) {
        return;
    }
    let done = DONE.fetch_add(count, Relaxed) + count;
    // If another thread is writing a line now, this one is not needed.
    if let Ok(mut last) = LAST.try_lock()
        && let Some((what, at)) = &mut *last
        && at.elapsed() >= Duration::from_millis(100)
    {
        *at = Instant::now();
        let all = ALL.load(Relaxed);
        eprintln!("{MARK}{what} {} {all}", done.min(all));
    }
}

/// Reads a line about progress: what is being done, how many commits are
/// done, and how many there are. Nothing for any other line.
pub fn read(line: &str) -> Option<(&str, usize, usize)> {
    let mut parts = line.strip_prefix(MARK)?.split(' ');
    let what = parts.next()?;
    Some((
        what,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    ))
}

#[test]
fn only_lines_about_progress_are_read() {
    assert_eq!(read("progress lay 12 340"), Some(("lay", 12, 340)));
    assert_eq!(read("3 files, 4 functions, 5 call pairs"), None);
}

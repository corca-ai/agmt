//! Work divided over the cores of this computer.

use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

/// How many threads are of use: one for each core, up to a limit.
pub fn threads() -> usize {
    static THREADS: std::sync::LazyLock<usize> = std::sync::LazyLock::new(|| {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(24))
    });
    *THREADS
}

/// The places to work at, as many as threads are of use. Several calls of
/// `each` may run at once, and each of them starts its own threads. A thread
/// works only while it has a place and gives it back after a short turn, so
/// that no core is idle while any of the calls has work left.
struct Places {
    free: std::sync::Mutex<usize>,
    given: std::sync::Condvar,
}
static PLACES: std::sync::LazyLock<Places> = std::sync::LazyLock::new(|| Places {
    free: std::sync::Mutex::new(threads()),
    given: Default::default(),
});
thread_local! {
    /// Whether this thread has a place now.
    static PLACED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
impl Places {
    /// Waits for a place, and says whether another is free.
    fn take(&self) -> bool {
        let free = self.free.lock().unwrap();
        let mut free = self.given.wait_while(free, |free| *free == 0).unwrap();
        *free -= 1;
        PLACED.set(true);
        *free > 0
    }
    fn give(&self) {
        PLACED.set(false);
        *self.free.lock().unwrap() += 1;
        self.given.notify_one();
    }
}

/// The work of one call of `each`, which its threads share.
struct Job<T, W> {
    count: usize,
    work: W,
    /// The next number that is not taken yet.
    next: AtomicUsize,
    /// How many threads were started.
    started: AtomicUsize,
    done: std::sync::Mutex<Vec<(usize, T)>>,
}
impl<T: Send, W: Fn(usize) -> T + Sync> Job<T, W> {
    /// Starts a thread that works until no number is left. It starts others
    /// only when it sees a free place. Threads that find none would just wait,
    /// and starting and ending them takes long, since the system does that for
    /// one thread of a program at a time.
    fn start<'scope>(&'scope self, scope: &'scope std::thread::Scope<'scope, '_>) {
        /// How long a thread keeps its place when the pieces of work are small:
        /// passing it on after each of them would cost more than the work.
        const TURN: std::time::Duration = std::time::Duration::from_millis(1);
        self.started.fetch_add(1, Relaxed);
        let run = move || {
            let mut done = Vec::new();
            while self.next.load(Relaxed) < self.count {
                let another = PLACES.take();
                if another
                    && self.next.load(Relaxed) + 1 < self.count
                    && self.started.load(Relaxed) < threads()
                {
                    self.start(scope);
                }
                let since = std::time::Instant::now();
                loop {
                    let i = self.next.fetch_add(1, Relaxed);
                    if i >= self.count {
                        break;
                    }
                    done.push((i, (self.work)(i)));
                    if since.elapsed() > TURN {
                        break;
                    }
                }
                PLACES.give();
            }
            self.done.lock().unwrap().extend(done);
        };
        scope.spawn(run);
    }
}

/// Calls `work` with every number below `count`, on as many threads as are
/// of use, and returns the results in order.
///
/// `work` may call `each` again. A thread that waits for such an inner call
/// gives up its place until the call returns.
pub fn each<T: Send>(count: usize, work: impl Fn(usize) -> T + Sync) -> Vec<T> {
    if count < 2 {
        return (0..count).map(work).collect();
    }
    let placed = PLACED.get();
    if placed {
        PLACES.give();
    }
    let job = Job {
        count,
        work,
        next: AtomicUsize::new(0),
        started: AtomicUsize::new(0),
        done: Default::default(),
    };
    std::thread::scope(|scope| job.start(scope));
    if placed {
        PLACES.take();
    }
    in_order(job.done.into_inner().unwrap())
}

/// The same for work that is mostly tiny. The calling thread begins alone,
/// without asking for a place, and starts other threads only if the work
/// turns out to be long.
pub fn first<T: Send>(count: usize, work: impl Fn(usize) -> T + Sync) -> Vec<T> {
    /// How much work is worth starting a thread for.
    const LONG: std::time::Duration = std::time::Duration::from_micros(500);
    let mut begun = Vec::with_capacity(count);
    let since = std::time::Instant::now();
    while begun.len() < count && since.elapsed() < LONG {
        begun.push((begun.len(), work(begun.len())));
    }
    let left = count - begun.len();
    // Each new thread gets about as much work as was done until here, if
    // the rest is like it. Where others work already on every core, more
    // threads would only take their time.
    let free = *PLACES.free.lock().unwrap();
    let others = (left / begun.len().max(1)).min(left).min(free);
    let next = AtomicUsize::new(begun.len());
    let take = || take(&next, count, &work);
    std::thread::scope(|scope| {
        let others: Vec<_> = (0..others).map(|_| scope.spawn(take)).collect();
        begun.extend(take());
        for other in others {
            begun.extend(other.join().unwrap());
        }
    });
    in_order(begun)
}

/// The same with at most `most` threads and without asking for places: for
/// work that spends most of its time waiting for a call of `each` inside it.
pub fn some<T: Send>(count: usize, most: usize, work: impl Fn(usize) -> T + Sync) -> Vec<T> {
    let next = AtomicUsize::new(0);
    let take = || take(&next, count, &work);
    in_order(std::thread::scope(|scope| {
        let workers: Vec<_> = (0..count.min(most)).map(|_| scope.spawn(take)).collect();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap())
            .collect()
    }))
}

/// The work of one of several threads that share `next`: each takes the next
/// number that is not taken yet, until none below `count` is left.
fn take<T>(next: &AtomicUsize, count: usize, work: impl Fn(usize) -> T) -> Vec<(usize, T)> {
    let taken = || Some(next.fetch_add(1, Relaxed)).filter(|&i| i < count);
    std::iter::from_fn(taken).map(|i| (i, work(i))).collect()
}

fn in_order<T>(mut done: Vec<(usize, T)>) -> Vec<T> {
    done.sort_by_key(|(i, _)| *i);
    done.into_iter().map(|(_, value)| value).collect()
}

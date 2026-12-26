//! The part of the page that is written in Rust and runs as WebAssembly. It
//! does the work of making a city that takes numbers and gives numbers:
//! finding the streets (`streets.rs`, with the grid they lie on in `grid.rs`,
//! the search for ways in `router.rs` and what lies on them in `lights.rs`) and
//! making the triangles of the buildings (`buildings.rs`).
//!
//! The page hands over two rows of numbers, whole ones and fractions, and
//! reads rows back. No objects cross the border, so the page can make the
//! same call on its own thread or in a worker. `ui/cityCore.ts` is the other
//! side of every function here. What the numbers mean is told at the top of
//! `streets.rs` and `buildings.rs`.

mod buildings;
mod grid;
mod lights;
mod read;
mod router;
mod streets;

use read::Lost;
use std::cell::RefCell;

/// The few functions whose last bit differs from one library to the next,
/// taken from the page so that what is found here is what the page would
/// have found itself.
#[cfg(target_arch = "wasm32")]
mod math {
    #[link(wasm_import_module = "env")]
    unsafe extern "C" {
        #[link_name = "hypot"]
        fn js_hypot(x: f64, y: f64) -> f64;
        #[link_name = "log2"]
        fn js_log2(x: f64) -> f64;
        #[link_name = "sin"]
        fn js_sin(x: f64) -> f64;
    }
    pub fn hypot(x: f64, y: f64) -> f64 {
        unsafe { js_hypot(x, y) }
    }
    pub fn log2(x: f64) -> f64 {
        unsafe { js_log2(x) }
    }
    pub fn sin(x: f64) -> f64 {
        unsafe { js_sin(x) }
    }

    #[link(wasm_import_module = "env")]
    unsafe extern "C" {
        /// Hands a batch of searches to other workers, as the two rows
        /// `router::search` reads. Returns zero where they were taken.
        #[link_name = "share"]
        fn js_share(
            whole: *const i32,
            whole_count: usize,
            parts: *const f64,
            parts_count: usize,
        ) -> i32;
        /// Waits for the answer to the batch handed over last, and returns
        /// zero where there is one. The page puts the answer into memory it
        /// asks `room` for, and writes two numbers to `answer`: where that
        /// memory begins and how many whole numbers the answer has.
        #[link_name = "gather"]
        fn js_gather(answer: *mut usize) -> i32;
    }
    /// Hands a batch of searches to other workers, which do them by
    /// `router::search`, and says whether they took it.
    pub fn share(whole: &[i32], parts: &[f64]) -> bool {
        unsafe { js_share(whole.as_ptr(), whole.len(), parts.as_ptr(), parts.len()) == 0 }
    }
    /// Waits for the ways the other workers found for the batch they took
    /// last; nothing where they could not find them.
    pub fn gather() -> Option<Vec<i32>> {
        let mut answer = [0usize; 2];
        if unsafe { js_gather(answer.as_mut_ptr()) } != 0 {
            return None;
        }
        let [at, count] = answer;
        let ways = unsafe { std::slice::from_raw_parts(at as *const i32, count) }.to_vec();
        unsafe { crate::leave(at as *mut f64, count.div_ceil(2)) };
        Some(ways)
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod math {
    pub fn hypot(x: f64, y: f64) -> f64 {
        x.hypot(y)
    }
    pub fn log2(x: f64) -> f64 {
        x.log2()
    }
    pub fn sin(x: f64) -> f64 {
        x.sin()
    }

    thread_local! {
        static SHARED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        static ANSWER: std::cell::RefCell<Option<Vec<i32>>> = const { std::cell::RefCell::new(None) };
    }
    /// How many batches of searches were shared out on this thread.
    #[cfg(test)]
    pub fn shared() -> usize {
        SHARED.get()
    }
    /// Tests are built for the machine itself, where there are no other
    /// workers. The searches are done here at once, and `gather` returns
    /// them as the workers would.
    pub fn share(whole: &[i32], parts: &[f64]) -> bool {
        SHARED.set(SHARED.get() + 1);
        let answer = crate::router::search(whole, parts).ok().map(|found| {
            // First how many searches there were.
            let mut answer = vec![whole[2]];
            answer.extend(found);
            answer
        });
        ANSWER.set(answer);
        true
    }
    pub fn gather() -> Option<Vec<i32>> {
        ANSWER.take()
    }
}

/// As JavaScript rounds: to the nearest whole number, and up from a half.
pub(crate) fn round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 { floor + 1.0 } else { floor }
}

/// What the last call found: the page copies it out. It is let go of before the
/// next call finds anything, so that there is never memory for two.
#[derive(Default)]
pub struct Found {
    pub whole: Vec<Vec<i32>>,
    pub parts: Vec<Vec<f64>>,
    /// Fractions of 32 bits, as the GPU takes them.
    pub small: Vec<Vec<f32>>,
}

thread_local! {
    static FOUND: RefCell<Found> = RefCell::new(Found::default());
    static PLANS: RefCell<streets::Plans> = RefCell::new(streets::Plans::default());
}

/// Room for `count` numbers of eight bytes, for the page to write into.
#[unsafe(no_mangle)]
pub extern "C" fn room(count: usize) -> *mut f64 {
    let mut space = Vec::<f64>::with_capacity(count.max(1));
    let at = space.as_mut_ptr();
    std::mem::forget(space);
    at
}

/// Gives the room back.
///
/// # Safety
/// `at` is what `room(count)` returned, and is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn leave(at: *mut f64, count: usize) {
    drop(unsafe { Vec::from_raw_parts(at, 0, count.max(1)) });
}

/// Finds the streets of a city. Returns zero where they were found, one
/// where no street leads to some place, and two where the numbers handed
/// over are not a city.
///
/// `plan` names what is kept from one city to the next, and zero keeps
/// nothing. `hands` is how many other workers there are to share searches
/// with, and `heavy` how large a batch, counted as searches times streets,
/// is worth sharing.
///
/// # Safety
/// `whole` and `parts` are rooms of at least that many numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn streets(
    whole: *const i32,
    whole_count: usize,
    parts: *const f64,
    parts_count: usize,
    plan: u32,
    hands: u32,
    heavy: u32,
) -> i32 {
    let whole = unsafe { std::slice::from_raw_parts(whole, whole_count) };
    let parts = unsafe { std::slice::from_raw_parts(parts, parts_count) };
    let farm = router::Farm {
        hands: hands as usize,
        heavy: heavy as usize,
    };
    // The plans are taken out while the streets are found, so that nothing
    // is borrowed when the page calls back in for room in the middle of it.
    let mut plans = PLANS.take();
    FOUND.take();
    let found = streets::find(whole, parts, plan, &mut plans, farm);
    PLANS.set(plans);
    match found {
        Ok(found) => {
            FOUND.set(found);
            0
        }
        Err(Lost::Apart) => 1,
        Err(Lost::Unread) => 2,
    }
}

/// Does the searches another worker shared out while it found streets.
/// Returns zero where they were done, one where no street leads to some
/// place, and two where the numbers handed over are not searches.
///
/// # Safety
/// `whole` and `parts` are rooms of at least that many numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn search(
    whole: *const i32,
    whole_count: usize,
    parts: *const f64,
    parts_count: usize,
) -> i32 {
    let whole = unsafe { std::slice::from_raw_parts(whole, whole_count) };
    let parts = unsafe { std::slice::from_raw_parts(parts, parts_count) };
    match router::search(whole, parts) {
        Ok(found) => {
            FOUND.set(Found {
                whole: vec![found],
                ..Found::default()
            });
            0
        }
        Err(Lost::Apart) => 1,
        Err(_) => 2,
    }
}

/// Makes the triangles of every building. Returns zero where they were
/// made, and two where the numbers handed over are not buildings.
///
/// # Safety
/// `whole` and `parts` are rooms of at least that many numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn buildings(
    whole: *const i32,
    whole_count: usize,
    parts: *const f64,
    parts_count: usize,
) -> i32 {
    let whole = unsafe { std::slice::from_raw_parts(whole, whole_count) };
    let parts = unsafe { std::slice::from_raw_parts(parts, parts_count) };
    FOUND.take();
    match buildings::build(whole, parts) {
        Ok(found) => {
            FOUND.set(found);
            0
        }
        Err(_) => 2,
    }
}

/// Lets go of what is kept under a plan.
#[unsafe(no_mangle)]
pub extern "C" fn forget(plan: u32) {
    PLANS.with(|plans| {
        plans.borrow_mut().remove(&plan);
    });
}

/// Where a row of whole numbers of the last answer lies, and how long it is.
#[unsafe(no_mangle)]
pub extern "C" fn whole_at(row: usize) -> *const i32 {
    FOUND.with(|found| found.borrow().whole[row].as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn whole_count(row: usize) -> usize {
    FOUND.with(|found| found.borrow().whole[row].len())
}
/// The same for a row of fractions.
#[unsafe(no_mangle)]
pub extern "C" fn parts_at(row: usize) -> *const f64 {
    FOUND.with(|found| found.borrow().parts[row].as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn parts_count(row: usize) -> usize {
    FOUND.with(|found| found.borrow().parts[row].len())
}
/// And for a row of fractions of 32 bits.
#[unsafe(no_mangle)]
pub extern "C" fn small_at(row: usize) -> *const f32 {
    FOUND.with(|found| found.borrow().small[row].as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn small_count(row: usize) -> usize {
    FOUND.with(|found| found.borrow().small[row].len())
}

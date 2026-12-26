//! Finds the parent of a node in a syntax tree quickly.
//!
//! Tree-sitter finds a parent by walking down to the node from the top of the
//! tree, past everything beside each node on the way. In a long file that would
//! be most of the work of reading it. But a file is read from the top down, so
//! the way to the node at hand was just walked. It is remembered here, and the
//! parent of a node on it is the one before.

use std::cell::{Cell, RefCell};
use tree_sitter::{Node, ffi::TSNode};

thread_local! {
    /// The nodes from the top of the tree to the one that is being read, and
    /// whether each stands directly in the one before it.
    static WAY: RefCell<Vec<(TSNode, bool)>> = const { RefCell::new(Vec::new()) };
    /// How long the way may become, and whether that was too short for the file.
    static MOST: Cell<(usize, bool)> = const { Cell::new((FAR, false)) };
    /// Where on the way the node is that `up` returned last. The next question
    /// mostly is for the parent of that one.
    static LAST: Cell<usize> = const { Cell::new(0) };
}

/// How deep a file is read on the thread it is met on: deeper than people nest
/// code, and not so deep that a small stack overflows.
const NEAR: usize = 128;
/// How deep a file is read at all, on a thread with a stack of `ROOM` bytes.
const FAR: usize = 20_000;
const ROOM: usize = 256 << 20;

/// Calls `read`, which reads a file by going down into its syntax tree. A few
/// files, most of them written by a tool, are nested too deeply for a common
/// stack. Such a file is read again from the beginning, on a thread with a
/// larger one.
pub fn roomy<T: Send>(mut read: impl FnMut() -> T + Send) -> T {
    let mut within = |most| {
        MOST.set((most, false));
        let found = read();
        (found, MOST.get().1)
    };
    let (found, short) = within(NEAR);
    if !short {
        return found;
    }
    std::thread::scope(|scope| {
        let thread = std::thread::Builder::new().stack_size(ROOM);
        let deep = thread.spawn_scoped(scope, || within(FAR).0);
        deep.unwrap().join().unwrap()
    })
}

/// Keeps a node on the way until it is dropped.
pub struct Step;

/// Goes down to `n`, which stands directly in `above`. Returns nothing where
/// that is too deep, and then `n` is not to be read. The steps have to be
/// dropped in the reverse order they were made in, and before the tree is.
pub fn down(n: Node, above: Option<Node>) -> Option<Step> {
    WAY.with_borrow_mut(|way| {
        let (most, _) = MOST.get();
        if way.len() >= most {
            MOST.set((most, true));
            return None;
        }
        let direct = match (way.last(), above) {
            (Some((last, _)), Some(above)) => last.id as usize == above.id(),
            _ => false,
        };
        way.push((n.into_raw(), direct));
        Some(Step)
    })
}
impl Drop for Step {
    fn drop(&mut self) {
        WAY.with_borrow_mut(|way| way.pop());
    }
}

/// The parent of `n`.
pub fn up<'t>(n: Node<'t>) -> Option<Node<'t>> {
    let from = WAY.with_borrow(|way| {
        let last = LAST.get();
        if last > 0
            && let Some((node, true)) = way.get(last)
            && node.id as usize == n.id()
        {
            LAST.set(last - 1);
            return Some((way[last - 1].0, true));
        }
        for (at, (node, direct)) in way.iter().enumerate().rev() {
            if node.id as usize == n.id() {
                let above = at.checked_sub(1)?;
                LAST.set(above);
                return Some((way[above].0, *direct));
            }
        }
        // The node is not on the way. It is somewhere below the last node on the
        // way that spans it.
        let around = way.iter().rev().find(|(node, _)| {
            // SAFETY: see below.
            let node = unsafe { Node::<'t>::from_raw(*node) };
            node.start_byte() <= n.start_byte() && n.end_byte() <= node.end_byte()
        })?;
        Some((around.0, false))
    });
    let Some((from, direct)) = from else {
        return n.parent();
    };
    // SAFETY: the nodes on the way are of the tree that is being read, on
    // this thread, and are taken off it before the tree goes. `n` is of
    // that tree too, so they live as long as it does.
    let mut from = unsafe { Node::<'t>::from_raw(from) };
    if direct {
        return Some(from);
    }
    while let Some(next) = from.child_with_descendant(n) {
        if next == n {
            return Some(from);
        }
        from = next;
    }
    n.parent()
}

//! Faster ways to ask a node of a syntax tree for its kind and its fields.
//!
//! Both are asked many times of every node. Tree-sitter measures and checks the
//! name of a kind as text each time, and finds a field by going through the names
//! of all fields. Here these names are looked up once for each grammar, and
//! afterwards found by their numbers.
//!
//! `sort` and `part` stand for `kind` and `child_by_field_name` of a node.

use crate::quick::HashMap;
use std::cell::Cell;
use std::sync::Mutex;
use tree_sitter::{Language, Node};

/// The names in a grammar.
struct Words {
    /// The kinds of nodes, by their numbers.
    kinds: Vec<&'static str>,
    /// Whether nodes of a kind are plain, by the same numbers.
    plain: Vec<bool>,
    /// The number of each field.
    parts: HashMap<&'static str, u16>,
}
thread_local! {
    /// The names in the grammar of the file that is read on this thread.
    static WORDS: Cell<Option<&'static Words>> = const { Cell::new(None) };
}

/// Sets the grammar of the file that is read next on this thread. All kinds of
/// nodes that are not in `telling` count as plain.
pub fn read(grammar: &Language, telling: &[&str]) {
    static KNOWN: Mutex<Vec<(Language, &'static Words)>> = Mutex::new(Vec::new());
    let mut known = KNOWN.lock().unwrap();
    let words = match known.iter().find(|(of, _)| of == grammar) {
        Some((_, words)) => words,
        None => {
            let kinds: Vec<&'static str> = (0..grammar.node_kind_count() as u16)
                .map(|id| grammar.node_kind_for_id(id).unwrap_or(""))
                .collect();
            let parts = (1..=grammar.field_count() as u16)
                .filter_map(|id| Some((grammar.field_name_for_id(id)?, id)))
                .collect();
            // This is never freed, but there is only one for each grammar.
            let words: &'static Words = Box::leak(Box::new(Words {
                plain: kinds.iter().map(|kind| !telling.contains(kind)).collect(),
                kinds,
                parts,
            }));
            known.push((grammar.clone(), words));
            words
        }
    };
    WORDS.set(Some(words));
}

pub trait Terms: Sized {
    /// The kind of the node.
    fn sort(&self) -> &'static str;
    /// The child in the field with this name.
    fn part(&self, name: &str) -> Option<Self>;
    /// Whether nothing is to be done for the node itself, only for its children.
    fn plain(&self) -> bool;
}
impl Terms for Node<'_> {
    fn sort(&self) -> &'static str {
        // Nodes for errors have a number that is not in the list.
        WORDS
            .get()
            .and_then(|words| words.kinds.get(self.kind_id() as usize))
            .copied()
            .unwrap_or_else(|| self.kind())
    }
    fn part(&self, name: &str) -> Option<Self> {
        match WORDS.get() {
            Some(words) => self.child_by_field_id(*words.parts.get(name)?),
            None => self.child_by_field_name(name),
        }
    }
    fn plain(&self) -> bool {
        let plain = WORDS
            .get()
            .and_then(|words| words.plain.get(self.kind_id() as usize));
        plain.copied().unwrap_or(false)
    }
}

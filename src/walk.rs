//! The walk through the syntax tree of a file, for all languages but
//! TypeScript, JavaScript and Rust, which `parse` reads itself.
//!
//! `Walk` holds what the languages share: adding a function, a declaration, a
//! call or the use of a name to what is known of the file. What each kind of
//! node means is told by a method per language, in `python`, `go`, `c`, `zig`
//! and `named`. Each of them looks at one node and sends the walk on to what
//! is in it.

use crate::climb;
use crate::languages::{Tongue, tongue};
use crate::members::{self, Head, Receiver, Said};
use crate::parse::{self, FileStructure, Functions, text};
use crate::quick::HashSet;
use crate::references::{self, Use};
use crate::terms::Terms;
use serde_json::json;
use std::ops::Range;
use tree_sitter::Node;

/// Where in the file the walk is.
#[derive(Clone, Copy)]
pub(crate) struct At<'k> {
    /// The key of the function that the calls here belong to.
    pub(crate) owner: Option<&'k str>,
    /// The declaration around this place, by its index in the outline.
    pub(crate) parent: Option<usize>,
    /// The nearest declaration around this place that has a key, so that a
    /// link can start from it. The names used here are recorded under it.
    pub(crate) keyed: Option<usize>,
    /// At the top level of the file, where a name is known to all of it.
    pub(crate) top: bool,
    /// Directly in the body of a type, where declarations are its members.
    pub(crate) class: bool,
}

impl<'k> At<'k> {
    /// Inside the function with this key and this index in the outline.
    pub(crate) fn in_function(key: &'k str, index: usize) -> Self {
        At {
            owner: Some(key),
            parent: Some(index),
            keyed: Some(index),
            top: false,
            class: false,
        }
    }

    /// In the same declaration, where nothing more is declared for others.
    pub(crate) fn inside(self) -> Self {
        At {
            top: false,
            class: false,
            ..self
        }
    }

    /// Inside the declaration at `index` of the outline. `keyed` says whether
    /// it has a key, and `class` whether it is a type with members.
    pub(crate) fn in_declaration(self, index: usize, keyed: bool, class: bool) -> Self {
        At {
            owner: self.owner,
            parent: Some(index),
            keyed: if keyed { Some(index) } else { self.keyed },
            top: false,
            class,
        }
    }
}

pub(crate) struct Walk<'a> {
    /// The text of the file.
    pub(crate) s: &'a str,
    pub(crate) path: &'a str,
    pub(crate) tongue: Tongue,
    /// The functions found so far, by their keys.
    pub(crate) functions: &'a mut Functions,
    /// Everything else that is known of the file so far.
    pub(crate) file: &'a mut FileStructure,
    /// The name of the struct that a Zig file is as a whole, where it is one:
    /// the functions at its top level are members of that struct.
    pub(crate) whole: Option<&'a str>,
    /// The names that a function of Python says are those of the file, each after
    /// the byte at which the function begins.
    pub(crate) global: HashSet<(usize, &'a str)>,
}

/// Reads the syntax tree `root` of the file at `path`. What stands outside
/// every declaration belongs to the file itself: `top` is the key of the
/// function that stands for the file, which is already first in the outline.
pub fn read(
    path: &str,
    s: &str,
    root: Node,
    top: &str,
    functions: &mut Functions,
    file: &mut FileStructure,
) {
    let Some(tongue) = tongue(path) else { return };
    let at = At {
        owner: Some(top),
        parent: None,
        keyed: Some(0),
        top: true,
        class: false,
    };
    let whole = (tongue == Tongue::Zig)
        .then(|| crate::zig::file_struct(path, root, s))
        .flatten();
    let _step = climb::down(root, None);
    Walk {
        s,
        path,
        tongue,
        functions,
        file,
        whole,
        global: Default::default(),
    }
    .each(root, at);
}

/// The nearest node around `n` that is of one of these kinds.
pub(crate) fn around<'t>(n: Node<'t>, kinds: &[&str]) -> Option<Node<'t>> {
    let mut at = climb::up(n);
    while let Some(outer) = at {
        if kinds.contains(&outer.sort()) {
            return Some(outer);
        }
        at = climb::up(outer);
    }
    None
}

/// Whether an expression is nothing but names with dots between them.
pub(crate) fn dotted(expression: &str) -> bool {
    expression
        .bytes()
        .all(|b| b == b'.' || b == b'_' || b.is_ascii_alphanumeric())
}

impl Walk<'_> {
    /// Goes on to `n`, which stands directly in `above`.
    pub(crate) fn walk(&mut self, n: Node, above: Node, at: At) {
        let Some(_step) = climb::down(n, Some(above)) else {
            return;
        };
        match self.tongue {
            Tongue::Python => self.python(n, above, at),
            Tongue::Go => self.go(n, above, at),
            Tongue::C => self.c(n, above, at),
            Tongue::Zig => self.zig(n, above, at),
            Tongue::Rust | Tongue::Script => (),
            Tongue::Jvm | Tongue::CSharp | Tongue::Php | Tongue::Ruby | Tongue::Swift => {
                self.named(n, above, at)
            }
        }
    }

    /// Goes on to everything in `n`.
    pub(crate) fn each(&mut self, n: Node, at: At) {
        for child in n.named_children(&mut n.walk()) {
            self.walk(child, n, at)
        }
    }

    /// Goes on to everything in `n` except its parts called `field`. Mostly
    /// that is the name of a declaration, which is not a use of that name.
    pub(crate) fn rest(&mut self, n: Node, field: &str, at: At) {
        let mut cursor = n.walk();
        if !cursor.goto_first_child() {
            return;
        }
        loop {
            let child = cursor.node();
            if child.is_named() && cursor.field_name() != Some(field) {
                self.walk(child, n, at);
            }
            if !cursor.goto_next_sibling() {
                break;
            }
        }
    }

    /// Goes on to everything in `n` except `skip`, for grammars that have no
    /// name for that part.
    pub(crate) fn skipping(&mut self, n: Node, skip: Node, at: At) {
        for child in n.named_children(&mut n.walk()) {
            if child != skip {
                self.walk(child, n, at)
            }
        }
    }

    /// Adds a function, and returns its key and its index in the outline. `of`
    /// is the type it is a member of, where the function says so itself. If it
    /// does not, that is the type it is written in.
    pub(crate) fn function(
        &mut self,
        n: Node,
        name: Node,
        body: Option<Node>,
        kind: &str,
        of: Option<&str>,
        at: At,
    ) -> (String, usize) {
        let label = text(name, self.s);
        let (key, declaration) = parse::add_function(self.functions, self.path, n, name, self.s);
        let index = self.file.outline.len();
        let mut item = json!({"name": label, "kind": kind, "line": declaration[0], "column": declaration[2], "end": n.end_position().row + 1, "key": key});
        if let Some(body) = body {
            item["signature"] = parse::signature(n, body, self.s);
        }
        if let Some(parent) = at.parent {
            item["parent"] = json!(parent);
        }
        let around = self.type_around(at).filter(|_| at.class);
        if let Some(of) = of
            .or(around.as_deref())
            .or((kind == "method").then_some("."))
        {
            let of = if of.is_empty() { "." } else { of };
            self.functions.get_mut(&key).unwrap().of = of.to_owned();
        }
        self.file.outline.push(item);
        self.enclose(n, label, &key, kind, at);
        if at.top && kind == "function" && label != "_" {
            self.file.refs.declare(label, index);
        }
        (key, index)
    }

    /// Notes where a function can be called by its name alone, if that is only in
    /// a part of the file.
    fn enclose(&mut self, n: Node, label: &str, key: &str, kind: &str, at: At) {
        let scope = match self.tongue {
            // Within the struct it is a member of, whatever others are called.
            Tongue::Zig if at.class => around(
                n,
                &[
                    "struct_declaration",
                    "union_declaration",
                    "enum_declaration",
                    "opaque_declaration",
                ],
            ),
            Tongue::Python if !at.top && !at.class => around(n, &["function_definition"]),
            Tongue::Jvm | Tongue::CSharp | Tongue::Swift if !at.top && !at.class => {
                around(n, &crate::named::SCOPES)
            }
            _ => None,
        };
        if let Some(scope) = scope {
            self.file.refs.enclose(label, scope.byte_range(), key);
            if kind == "function" {
                self.functions.get_mut(key).unwrap().of = members::INNER.to_owned();
            }
        }
    }

    /// Adds any other declaration. `span` is the part of the file to show for
    /// it. Returns its index in the outline, and whether it has a key, so that
    /// links can reach it.
    pub(crate) fn declare(
        &mut self,
        n: Node,
        name: Node,
        kind: &'static str,
        body: Option<Node>,
        span: Node,
        at: At,
    ) -> (usize, bool) {
        let s = self.s;
        let label = text(name, s);
        let line = name.start_position().row + 1;
        let column = parse::column(s, name.start_byte()) + 1;
        let index = self.file.outline.len();
        let mut item = json!({"name": label, "kind": kind, "line": line, "column": column, "end": n.end_position().row + 1});
        if let Some(parent) = at.parent {
            item["parent"] = json!(parent);
        }
        let keyed = kind == "class"
            || (at.top
                // `_` is written where a name is required and none is wanted.
                && label != "_"
                && references::for_others(kind));
        if keyed {
            self.file.refs.declare(label, index);
            let key = format!("{}::{kind} {label}:{line}:{column}", self.path);
            if kind == "class" {
                // An object of Kotlin or Scala cannot be extended. What extends its
                // name means the class or the trait beside it.
                if !matches!(n.sort(), "object_definition" | "object_declaration") {
                    self.file.heritage.declare(label, &key);
                }
                item["classKey"] = json!(key);
            } else {
                item["symbolKey"] = json!(key);
            }
            item["span"] = parse::span(span, s);
            if let Some(body) = body {
                item["signature"] = parse::signature(n, body, s);
            }
        } else if matches!(kind, "struct" | "interface" | "trait" | "enum" | "type") {
            self.file.refs.nest(label);
        }
        self.file.outline.push(item);
        (index, keyed)
    }

    /// Notes that the class at `class` in the outline extends `base`.
    pub(crate) fn extends(&mut self, class: usize, base: Node) {
        let Some(key) = self.file.outline[class]["classKey"].as_str() else {
            return;
        };
        let key = key.to_owned();
        self.file.heritage.extend(key, base, self.s);
    }

    /// Notes that `label` is used at `n`, as a type or as a value.
    pub(crate) fn used(&mut self, n: Node, label: &str, ty: bool, at: At) {
        let Some(index) = at.keyed else { return };
        // Longer than this it is an expression and not a name.
        if label.len() > 160 {
            return;
        }
        self.file.refs.used(Use::new(index, label, n, ty, self.s));
    }

    /// Notes that a name means something local in all of `scope`.
    pub(crate) fn hide(&mut self, name: Node, scope: Option<Node>) {
        self.hide_as(name, scope, None)
    }

    /// As `hide`, for something of the type written as `written`.
    pub(crate) fn hide_as(&mut self, name: Node, scope: Option<Node>, written: Option<&str>) {
        self.hide_over(name, scope.map(|scope| scope.byte_range()), written);
    }

    /// As `hide_as`, over a range of bytes.
    pub(crate) fn hide_over(
        &mut self,
        name: Node,
        range: Option<Range<usize>>,
        written: Option<&str>,
    ) {
        let label = text(name, self.s);
        if let Some(range) = range
            && label != "_"
        {
            self.file.refs.hide(label, range.clone());
            if let Some(written) = written {
                self.file.typing.local(label, range, written);
            }
        }
    }

    /// The type whose member the function around this place is.
    pub(crate) fn own(&self, at: At) -> Option<String> {
        self.functions[at.owner?].own().map(str::to_owned)
    }

    /// The name of the declaration around this place, as a type is called by
    /// its members.
    pub(crate) fn type_around(&self, at: At) -> Option<String> {
        let name = self.file.outline[at.parent?]["name"].as_str()?;
        Some(members::bare(name).to_owned())
    }

    /// What `super` means here.
    pub(crate) fn base(&self, at: At) -> Receiver {
        self.file.base(at.parent, self.own(at).as_deref())
    }

    /// Notes the type of the member `name` of the type around this place.
    pub(crate) fn field_type(&mut self, name: Node, written: &str, at: At) {
        if let Some(of) = self.type_around(at) {
            self.file.typing.field(&of, text(name, self.s), written);
        }
    }

    /// Reads the call `run()` or `x.run()` and everything in it. The grammar calls
    /// what is before the dot `on`, and what is after it `name`.
    ///
    /// A call through a module, `util.run()`, is found by way of the imports, as
    /// a use of the name `util.run`.
    pub(crate) fn any_function(&mut self, n: Node, on: &'static str, name: &'static str, at: At) {
        if let Some(f) = n.part("function") {
            if f.sort() == "identifier" {
                self.call(n, f, at);
            } else if let (Some(on), Some(token)) = (f.part(on), f.part(name)) {
                self.call_on(n, on, token, at);
            }
        }
        self.each(n, at);
    }

    /// Adds a call on something, `on.token()`.
    pub(crate) fn call_on(&mut self, call: Node, on: Node, token: Node, at: At) {
        let Some(key) = at.owner else { return };
        let own = self.own(at);
        let (mut head, mut field) = members::head(on, self.s, self.tongue);
        // In a member function of C++, `store_->save()` is short for
        // `this->store_->save()` unless `store_` is something local.
        if self.tongue == Tongue::C
            && field.is_none()
            && own.is_some()
            && let Head::Name(name, offset) = head
            && !self.file.refs.hidden(name, offset)
        {
            head = Head::Own;
            field = Some(name);
        }
        // `super().run()` of Python means what the class extends.
        let base = self.tongue == Tongue::Python
            && on.sort() == "call"
            && on
                .part("function")
                .is_some_and(|f| text(f, self.s) == "super");
        let on = if base {
            self.base(at).into()
        } else {
            members::receiver(self.file, own.as_deref(), head, field)
        };
        let label = text(token, self.s);
        parse::add_call(self.functions, key, call, token, label, on, self.s);
    }

    /// Adds a call by a name alone, unless the name means an argument or a
    /// local variable there.
    pub(crate) fn call(&mut self, call: Node, token: Node, at: At) {
        let Some(key) = at.owner else { return };
        let label = text(token, self.s);
        if token.sort() == "identifier" && self.file.refs.hidden(label, token.start_byte()) {
            return;
        }
        // Within a member function of C++ the name may mean another member.
        let own = self.own(at).filter(|_| self.tongue == Tongue::C);
        let on = match members::provided(self.path, label) {
            true => Said::Provided(own),
            false => own.map_or(Receiver::Nothing, Receiver::Within).into(),
        };
        parse::add_call(self.functions, key, call, token, label, on, self.s);
    }
}

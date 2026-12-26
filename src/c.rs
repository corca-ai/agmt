//! How C and C++ are read.
//!
//! Their grammars tell what is declared by a declarator, which is built as
//! the name is used: in `int *(*run)(int)` the name is four nodes deep. The
//! functions at the top find the name in one.

use crate::members::{self, Receiver};
use crate::parse::{self, text};
use crate::terms::Terms;
use crate::walk::{At, Walk, around};
use std::ops::Range;
use tree_sitter::Node;

/// The declarator inside this one, one step closer to the name.
fn inner(declarator: Node) -> Option<Node> {
    declarator
        .part("declarator")
        .or_else(|| declarator.named_child(declarator.named_child_count().checked_sub(1)?))
}

/// The name that a declarator declares, and whether it is a function.
fn declared(mut declarator: Node) -> Option<(Node, bool)> {
    let mut function = false;
    loop {
        match declarator.sort() {
            "identifier" | "field_identifier" | "type_identifier" => {
                return Some((declarator, function));
            }
            "function_declarator" => function = true,
            // `(*run)(int)` is a pointer to a function and not a function.
            "pointer_declarator" => function = false,
            "init_declarator"
            | "array_declarator"
            | "parenthesized_declarator"
            | "attributed_declarator"
            | "reference_declarator" => (),
            _ => return None,
        }
        declarator = match declarator.sort() {
            "reference_declarator" | "parenthesized_declarator" => inner(declarator)?,
            _ => declarator.part("declarator")?,
        };
    }
}

/// The name of the function that a declarator defines, and whether it is
/// defined by way of what it is a member of, as in `Circle::area`.
fn defined(mut declarator: Node) -> Option<(Node, bool)> {
    while declarator.sort() != "function_declarator" {
        if !matches!(
            declarator.sort(),
            "pointer_declarator" | "reference_declarator" | "parenthesized_declarator"
        ) {
            return None;
        }
        declarator = inner(declarator)?;
    }
    let mut name = declarator.part("declarator")?;
    let mut member = false;
    loop {
        match name.sort() {
            "qualified_identifier" => {
                member = true;
                name = name.part("name")?;
            }
            "template_function" => name = name.part("name")?,
            "identifier" | "field_identifier" | "destructor_name" | "operator_name"
            | "type_identifier" => return Some((name, member)),
            _ => return None,
        }
    }
}

/// What a function is defined as a member of: the `Circle` of `Circle::area`. A
/// type within a template is told by both names, `List::Iterator`, since many
/// files have an `Iterator` and mean another. Without a template the outer name
/// may be one of a namespace.
fn scope(mut declarator: Node, s: &str) -> Option<String> {
    while declarator.sort() != "function_declarator" {
        declarator = inner(declarator)?;
    }
    let mut name = declarator.part("declarator")?;
    let mut found: Option<Node> = None;
    let mut around = None;
    while name.sort() == "qualified_identifier" {
        around = found.filter(|outer| outer.sort() == "template_type");
        found = name.part("scope");
        name = name.part("name")?;
    }
    let bare = |of: Node| members::bare(text(of, s));
    let found = bare(found?);
    Some(around.map_or(found.to_owned(), |outer| {
        format!("{}::{found}", bare(outer))
    }))
}

/// The class whose members a test of GoogleTest can use by name alone: the
/// `StoreTest` of `TEST_F(StoreTest, Opens) { ... }`, which the grammar takes for
/// a function called `TEST_F`.
fn fixture<'a>(name: Node, definition: Node, s: &'a str) -> Option<&'a str> {
    if !matches!(text(name, s), "TEST_F" | "TEST_P") {
        return None;
    }
    let given = definition.part("declarator")?.part("parameters")?;
    Some(text(given.named_child(0)?.part("type")?, s))
}

/// The type of what an expression makes, where it says so: `new Store(...)`
/// and `std::make_unique<Store>(...)`.
fn made<'a>(value: Node, s: &'a str) -> Option<&'a str> {
    match value.sort() {
        "new_expression" => value.part("type").map(|ty| text(ty, s)),
        "call_expression" => {
            let mut f = value.part("function")?;
            while f.sort() == "qualified_identifier" {
                f = f.part("name")?;
            }
            if f.sort() != "template_function"
                || !matches!(text(f.part("name")?, s), "make_unique" | "make_shared")
            {
                return None;
            }
            let made = f.part("arguments")?.named_child(0)?;
            Some(text(made, s))
        }
        _ => None,
    }
}

/// The text without the macros in `class EXPORT Name { ... }` and
/// `class Name FINAL { ... }`, which the grammar cannot know. With one there it
/// takes the class for a function, and a class within that for a value, after which
/// it loses its place. Each is replaced by spaces, so that everything else keeps its
/// place. Macros are in capitals: `struct rlimit limit{}` declares a variable.
pub fn unmarked(s: &str) -> Vec<u8> {
    let mut result = s.as_bytes().to_vec();
    let word = |from: usize| {
        let rest = s[from..].trim_start();
        let start = s.len() - rest.len();
        let long = rest
            .find(|c: char| !(c.is_alphanumeric() || c == '_'))
            .unwrap_or(rest.len());
        start..start + long
    };
    for keyword in ["class ", "struct "] {
        for (at, _) in s.match_indices(keyword) {
            let mark = word(at + keyword.len());
            let name = word(mark.end);
            let rest = s[name.end..].trim_start();
            let rest = rest.strip_prefix("final").map_or(rest, str::trim_start);
            let opens = rest.starts_with('{') || (rest.starts_with(':') && !rest.starts_with("::"));
            if !opens || name.is_empty() || &s[name.clone()] == "final" {
                continue;
            }
            let capitals = |word: &Range<usize>| !s[word.clone()].contains(char::is_lowercase);
            if let Some(mark) = [mark, name].into_iter().find(capitals) {
                result[mark].fill(b' ');
            }
        }
    }
    result
}

/// The nodes that a local name may hold over.
const SCOPES: [&str; 5] = [
    "compound_statement",
    "function_definition",
    "for_statement",
    "for_range_loop",
    "lambda_expression",
];

/// The last of the names in a path, `Inner` in `shapes::Box::Inner`.
fn last_name(mut name: Node) -> Node {
    while let Some(inner) = name.part("name") {
        name = inner;
    }
    name
}

impl Walk<'_> {
    pub(crate) fn c(&mut self, n: Node, above: Node, at: At) {
        let s = self.s;
        match n.sort() {
            "preproc_include" => {
                let Some(path) = n.part("path") else {
                    return;
                };
                // A header in angle brackets is the system's, unless its path
                // has a folder in it, as the project's own often have.
                let name = match path.sort() {
                    "string_literal" => text(path, s).trim_matches('"'),
                    "system_lib_string" => {
                        let name = text(path, s).trim_matches(['<', '>']);
                        if !name.contains('/') {
                            return;
                        }
                        name
                    }
                    _ => return,
                };
                self.file.heritage.bring(name, path, s);
                // All names of a header are known without saying where from.
                // `#` keeps its own name apart from those.
                self.file.heritage.import_as(&format!("#{name}"), name, "*");
            }
            "preproc_def" | "preproc_function_def" => {
                if let Some(name) = n.part("name")
                    && at.top
                {
                    self.declare(n, name, "macro", None, n, at);
                }
            }
            "function_definition" => {
                let Some((name, member)) = n.part("declarator").and_then(defined) else {
                    return self.not_a_function(n, at);
                };
                // Where `#ifdef` cuts a statement in two, the rest of it may look like
                // a function called `if`.
                if matches!(text(name, s), "if" | "for" | "while" | "switch") {
                    return self.each(n, At { top: false, ..at });
                }
                let kind = if at.class || member {
                    "method"
                } else {
                    "function"
                };
                let of = n.part("declarator").and_then(|named| scope(named, s));
                // A header is part of the files that include it.
                let hidden = kind == "function"
                    && !matches!(
                        self.path.rsplit('.').next(),
                        Some("h" | "hh" | "hpp" | "hxx" | "inl")
                    )
                    && n.named_children(&mut n.walk()).any(|part| {
                        part.sort() == "storage_class_specifier" && text(part, s) == "static"
                    });
                let of = of
                    .as_deref()
                    .or(fixture(name, n, s))
                    .or(hidden.then_some(members::STATIC));
                let (key, index) = self.function(n, name, n.part("body"), kind, of, at);
                let inner = At::in_function(&key, index);
                self.each(n, inner);
            }
            // `__attribute__((unused))` has words of the compiler. Only `cleanup(run)`
            // names something of the program, a function that is called.
            "attribute_specifier" | "ms_declspec_modifier" | "attribute" => self.attribute(n, at),
            // The name that is declared is not a use of that name.
            "function_declarator" => self.rest(n, "declarator", at),
            "declaration" | "field_declaration" | "type_definition" | "alias_declaration" => {
                self.declaration(n, at)
            }
            "struct_specifier" | "union_specifier" | "class_specifier" | "enum_specifier" => {
                self.structure(n, above, at)
            }
            "enumerator" => self.rest(n, "name", at),
            "namespace_definition" => {
                let mut inner = at;
                if let Some(name) = n.part("name") {
                    inner.parent = Some(self.declare(n, name, "module", None, n, at).0);
                }
                self.rest(n, "name", inner);
            }
            "parameter_declaration" | "optional_parameter_declaration" => {
                if let Some((name, _)) = n.part("declarator").and_then(declared) {
                    let ty = n.part("type").map(|ty| text(ty, s));
                    self.hide_as(
                        name,
                        around(n, &["function_definition", "lambda_expression"]),
                        ty,
                    );
                }
                self.each(n, at);
            }
            "call_expression" => self.c_call(n, at),
            "type_identifier" => {
                if above.part("declarator") != Some(n) {
                    self.used(n, text(n, s), true, at);
                }
            }
            "identifier" => {
                // Places where a name is declared or is none of the code's own.
                let no_use = above.part("declarator") == Some(n)
                    || (above.sort() != "qualified_identifier" && above.part("name") == Some(n))
                    || matches!(
                        above.sort(),
                        "preproc_params" | "preproc_ifdef" | "preproc_defined" | "field_designator"
                    );
                if !no_use {
                    self.used(n, text(n, s), false, at);
                }
            }
            _ => self.each(n, at),
        }
    }

    /// Reads the functions that the attributes in `n` have called.
    fn attribute(&mut self, n: Node, at: At) {
        for part in n.named_children(&mut n.walk()) {
            let given = part.part("arguments").filter(|_| {
                let name = part.part("function").map(|name| text(name, self.s));
                matches!(name, Some("cleanup" | "__cleanup__"))
            });
            match given {
                Some(given) => self.each(given, at),
                None => self.attribute(part, at),
            }
        }
    }

    /// Reads what the grammar took for a function and is none. In
    /// `NAMESPACE template <> struct Box<int> { ... }` the first word is a macro
    /// that the grammar cannot know, so it reads a function `Box<int>`. That is
    /// added as the struct it is, and of anything else only the body is read.
    fn not_a_function(&mut self, n: Node, at: At) {
        let Some(body) = n.part("body") else { return };
        if let Some(name) = n
            .part("declarator")
            .filter(|name| name.sort() == "template_function")
            .and_then(|name| name.part("name"))
        {
            let place = At { top: false, ..at };
            let (index, keyed) = self.declare(n, name, "struct", Some(body), n, place);
            return self.walk(body, n, at.in_declaration(index, keyed, true));
        }
        self.walk(body, n, At { top: false, ..at });
    }

    /// Reads what declares variables, members, types or functions without a body.
    fn declaration(&mut self, n: Node, at: At) {
        let s = self.s;
        let mut inner = at;
        let names: Vec<Node> = if n.sort() == "alias_declaration" {
            n.part("name").into_iter().collect()
        } else {
            n.children_by_field_name("declarator", &mut n.walk())
                .collect()
        };
        // The type of what is declared, as it is written.
        let ty = n
            .part("type")
            .filter(|_| matches!(n.sort(), "declaration" | "field_declaration"));
        for declarator in names {
            let Some((name, function)) = declared(declarator) else {
                continue;
            };
            let ty = ty.filter(|_| !function).and_then(|ty| {
                // For `auto`, the type that the value is made as.
                if ty.sort() == "placeholder_type_specifier" {
                    made(declarator.part("value")?, s)
                } else {
                    Some(text(ty, s))
                }
            });
            let kind = match n.sort() {
                "type_definition" | "alias_declaration" => "type",
                // Functions that are declared here and defined
                // elsewhere. Uses of their names are linked to the
                // declaration.
                _ if function && at.class => "method",
                _ if function => "function",
                _ if at.class => "field",
                _ => "value",
            };
            if at.top || at.class {
                if at.class
                    && let Some(ty) = ty
                {
                    self.field_type(name, ty, at);
                }
                let (index, keyed) = self.declare(n, name, kind, None, n, at);
                if keyed && inner.keyed == at.keyed {
                    inner.keyed = Some(index);
                }
            } else {
                self.hide_as(name, around(n, &SCOPES), ty);
            }
        }
        self.rest(n, "name", inner);
    }

    /// Reads a struct, a class or an enum, which may be only named and not declared here.
    fn structure(&mut self, n: Node, above: Node, at: At) {
        // `struct Box<int> { ... }` gives a template other members for
        // some type. It is no declaration of its own to be linked to.
        // Neither is `struct shapes::Box { ... }` for what was declared
        // within `shapes`.
        if let (Some(name), Some(body)) = (n.part("name"), n.part("body"))
            && name.sort() != "type_identifier"
            && n.sort() != "enum_specifier"
        {
            let name = last_name(name);
            let place = At { top: false, ..at };
            let (index, keyed) = self.declare(n, name, "struct", Some(body), n, place);
            return self.each(n, at.in_declaration(index, keyed, true));
        }
        let (Some(name), Some(body)) = (
            n.part("name")
                .filter(|name| name.sort() == "type_identifier"),
            n.part("body"),
        ) else {
            return self.each(n, at);
        };
        let kind = match n.sort() {
            "enum_specifier" => "enum",
            "class_specifier" => "class",
            _ => "struct",
        };
        let span = if matches!(above.sort(), "type_definition" | "template_declaration") {
            above
        } else {
            n
        };
        let (index, keyed) = self.declare(n, name, kind, Some(body), span, at);
        if kind == "class" {
            for clause in n.named_children(&mut n.walk()) {
                if clause.sort() != "base_class_clause" {
                    continue;
                }
                for base in clause.named_children(&mut clause.walk()) {
                    let named = last_name(base);
                    if named.sort() == "type_identifier" {
                        self.extends(index, named);
                    }
                }
            }
        }
        self.rest(n, "name", at.in_declaration(index, keyed, kind != "enum"));
    }

    /// Reads a call and everything in it.
    fn c_call(&mut self, n: Node, at: At) {
        let s = self.s;
        let mut token = n.part("function");
        // The class or the namespace before the name.
        let mut scope = None;
        while let Some(f) = token
            && matches!(f.sort(), "qualified_identifier" | "template_function")
        {
            scope = f.part("scope").or(scope);
            token = f.part("name");
        }
        if let Some(token) = token.filter(|token| token.sort() == "identifier") {
            match (scope, at.owner) {
                (Some(scope), Some(owner)) => {
                    let whole = n.part("function").map_or("", |f| text(f, s));
                    let on = match members::bare(whole) {
                        members::LIBRARY => Receiver::Foreign,
                        _ => Receiver::Within(members::bare(text(scope, s)).to_owned()),
                    };
                    let label = text(token, s);
                    parse::add_call(self.functions, owner, n, token, label, on, s);
                }
                // `::open()` within an `open` says that it means
                // another one, mostly that of the system.
                _ if n.part("function") != Some(token)
                    && text(n.part("function").unwrap(), s).starts_with("::") => {}
                _ => self.call(n, token, at),
            }
        } else if let Some(f) = token.filter(|f| f.sort() == "field_expression")
            && let (Some(on), Some(mut token)) = (f.part("argument"), f.part("field"))
        {
            // In `x.get<T>()` the name is a part of the field.
            if let Some(name) = token.part("name") {
                token = name;
            }
            if token.sort() == "field_identifier" {
                self.call_on(n, on, token, at);
            }
        }
        self.each(n, at);
    }
}

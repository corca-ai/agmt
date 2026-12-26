//! The languages whose files know each other's types by name: Java, Kotlin
//! and Scala, C#, PHP, Ruby and Swift.
//!
//! Such a file imports a type out of a package and not a file at a path, and
//! uses many types without importing them at all. So the types of all files are
//! known by their names (`crate::link::Files`), and of several with one name the
//! one that the file can see is meant.
//!
//! These languages consist of much the same things, and differ in what their
//! grammars call them. So they are read here together. A kind of node that only
//! one of the grammars has needs no check of the language.

use crate::climb;
use crate::languages::Tongue;
use crate::members::{self, Head, LIBRARY, Receiver, Said};
use crate::parse::{self, text};
use crate::terms::Terms;
use crate::walk::{At, Walk, around, dotted};
use tree_sitter::Node;

/// The classes and modules of Ruby itself that a project may well have another one
/// of, within a module of its own.
#[rustfmt::skip]
const RUBY: [&str; 37] = [
    "ArgumentError", "Array", "BasicObject", "Class", "Comparable", "Data", "Date", "DateTime",
    "Dir", "ERB", "Encoding", "Enumerable", "Exception", "File", "FileUtils", "Float", "Hash",
    "IO", "Integer", "JSON", "Kernel", "Logger", "Module", "Mutex", "Object", "Proc", "Process",
    "Random", "Range", "Regexp", "Set", "StandardError", "String", "Struct", "Symbol", "Thread",
    "Time",
];

/// Whether the files of a language know each other's types by name.
pub fn by_name(tongue: Option<Tongue>) -> bool {
    matches!(
        tongue,
        Some(Tongue::Jvm | Tongue::CSharp | Tongue::Php | Tongue::Ruby | Tongue::Swift)
    )
}

/// Whether a name is written as types are in all of them.
pub fn typelike(name: &str) -> bool {
    name.trim_start_matches('_')
        .starts_with(|c: char| c.is_uppercase())
}

/// Whether a name is written as constants are, like `RED` or `INSTANCE`.
fn constant(name: &str) -> bool {
    name.len() > 1 && !name.contains(|c: char| c.is_lowercase())
}

/// The path of a package with dots between its parts, however the language
/// writes it.
fn path(written: &str) -> String {
    let mut path = String::with_capacity(written.len());
    for part in written.split(['.', '\\', ':']) {
        let part = part.trim().trim_matches('`');
        if !part.is_empty() {
            if !path.is_empty() {
                path.push('.');
            }
            path.push_str(part);
        }
    }
    path
}

/// The last name in such a path.
pub fn end(path: &str) -> &str {
    path.rsplit_once('.').map_or(path, |(_, end)| end)
}

/// Whether a package belongs to a language or to a library that very many
/// projects use, and so to no project itself.
fn public_library(package: &str) -> bool {
    [
        "android",
        "androidx",
        "groovy",
        "io.mockk",
        "jakarta",
        "java",
        "javax",
        "junit",
        "kotlin",
        "kotlinx",
        "org.assertj",
        "org.hamcrest",
        "org.junit",
        "org.mockito",
        "scala",
    ]
    .iter()
    .any(|known| {
        package
            .strip_prefix(known)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
    })
}

/// Whether a name is written with the whole path of a public library before it:
/// `java.util.function.Predicate` is not a `Predicate` of the project.
fn from_outside(written: &str, tongue: Tongue) -> bool {
    // The class of Java and the namespace of C#.
    let system = matches!(tongue, Tongue::Jvm | Tongue::CSharp) && written.starts_with("System.");
    // Nearly everything ends here. The rest may be a chain of thousands of calls.
    if !system && !public_library(written) {
        return false;
    }
    let end = written.find(['<', '[', '?']).unwrap_or(written.len());
    written[..end].contains('.') && dotted(&written[..end])
}

/// A written type in the form that `members::bare` understands: without the words
/// before it that only these languages have, and without its namespace in PHP. It
/// is `LIBRARY` for a type of a public library.
fn ty(written: &str, tongue: Tongue) -> &str {
    let mut written = written.trim().trim_start_matches([':', '?', '\\']).trim();
    for word in ["any ", "some ", "final ", "ref ", "out ", "in "] {
        written = written.strip_prefix(word).unwrap_or(written);
    }
    if from_outside(written, tongue) {
        return LIBRARY;
    }
    let end = written.find(['<', '[', '|', '&', '(']);
    let head = &written[..end.unwrap_or(written.len())];
    match head.rfind('\\') {
        Some(at) => &written[at + 1..],
        None => written,
    }
}

/// The nodes that a local name may hold over. It holds over the nearest of them.
#[rustfmt::skip]
pub const SCOPES: [&str; 39] = [
    "anonymous_function",
    "arrow_function",
    "block",
    "case_clause",
    "catch_clause",
    "compact_constructor_declaration",
    "compound_statement",
    "constructor_body",
    "constructor_declaration",
    "destructor_declaration",
    "do_block",
    "enhanced_for_statement",
    "for_expression",
    "for_statement",
    "foreach_statement",
    "function_body",
    "function_declaration",
    "function_definition",
    "if_statement",
    "init_declaration",
    "initializer",
    "lambda",
    "lambda_expression",
    "lambda_literal",
    "local_function_statement",
    "method",
    "method_declaration",
    "operator_declaration",
    "protocol_function_declaration",
    "secondary_constructor",
    "singleton_method",
    "static_initializer",
    "statements",
    "subscript_declaration",
    "switch_entry",
    "switch_section",
    "template_body",
    "when_entry",
    "accessor_declaration",
];

/// The functions that a variable holds over in Ruby and PHP, where assigning to a
/// name is enough to declare it. Outside of these it holds over the block, the
/// type or the file it is in.
const FUNCTIONS: [&str; 6] = [
    "function_definition",
    "method_declaration",
    "anonymous_function",
    "method",
    "singleton_method",
    "lambda",
];

/// What a call is made on, as it is written in one of these languages.
enum On<'a> {
    /// `this`.
    Own,
    /// `super`: what the type around the call extends.
    Base,
    /// A type itself, or a value that surely is of that type.
    Type(&'a str),
    /// A name, and the byte at which it stands.
    Name(&'a str, usize),
    /// A member of `this`.
    Field(&'a str),
    /// A member of something of a known type.
    Of(String, &'a str),
    /// Anything else, of which the type is not known.
    Other,
}

/// Whether a node is a single name.
fn word(n: Node) -> bool {
    matches!(
        n.sort(),
        "identifier" | "type_identifier" | "simple_identifier" | "constant" | "name"
    )
}

/// The first child of one of these kinds.
fn child<'t>(n: Node<'t>, kinds: &[&str]) -> Option<Node<'t>> {
    n.children(&mut n.walk())
        .find(|child| kinds.contains(&child.sort()))
}

/// The last named child.
fn last(n: Node) -> Option<Node> {
    n.named_child(n.named_child_count().checked_sub(1)?)
}

/// The name in what a type is written as: `Base` in `Base<T>(1)`, `Thing`
/// in `Base::Thing`.
fn root(mut n: Node) -> Option<Node> {
    while !word(n) {
        n = match n.sort() {
            "scope_resolution" | "qualified_name" => n.part("name").or_else(|| last(n))?,
            "scoped_type_identifier" | "stable_type_identifier" => last(n)?,
            _ => n.named_child(0)?,
        };
    }
    Some(n)
}

/// The kind of type that a node declares, if it declares one.
fn declares(n: Node) -> Option<&'static str> {
    Some(match n.sort() {
        "class_declaration" => {
            let said = child(
                n,
                &["interface", "struct", "enum", "extension", "actor", "class"],
            );
            match said.map(|said| said.sort()) {
                Some("interface") => "interface",
                Some("struct") => "struct",
                Some("enum") => "enum",
                Some("extension") => "impl",
                // In Kotlin `enum` is a modifier of a class.
                _ if child(n, &["enum_class_body"]).is_some() => "enum",
                _ => "class",
            }
        }
        "record_declaration" | "object_declaration" | "class_definition" | "object_definition"
        | "class" => "class",
        "interface_declaration" | "annotation_type_declaration" | "protocol_declaration" => {
            "interface"
        }
        "struct_declaration" => "struct",
        "enum_declaration" | "enum_definition" => "enum",
        "trait_declaration" | "trait_definition" => "trait",
        "type_alias" | "typealias_declaration" | "type_definition" | "delegate_declaration" => {
            "type"
        }
        // A module of Ruby may have methods, as a class has, or only hold
        // other declarations.
        "module" => {
            let body = n.part("body");
            let has = body.is_some_and(|body| {
                child(body, &["method", "singleton_method", "singleton_class"]).is_some()
            });
            if has { "class" } else { "module" }
        }
        _ => return None,
    })
}

impl<'a> Walk<'a> {
    /// Notes that the file imports the type or the function with the path `full`
    /// under the name `alias`, or else under its own.
    fn import(&mut self, alias: Option<Node>, full: &str, at: Node) {
        let (module, name) = full.rsplit_once('.').unwrap_or(("", full));
        let alias = alias.map_or(name, |alias| text(alias, self.s));
        self.file.heritage.import_as(alias, module, name);
        // A member of a type is imported from the file of that type.
        let holder = end(module);
        let from = if typelike(name) || !typelike(holder) {
            full
        } else {
            module
        };
        self.file.heritage.bring(from, at, self.s);
    }

    /// Notes that the file imports all names in the package or the type `full`.
    fn open(&mut self, full: String, at: Node) {
        if typelike(end(&full)) && self.tongue == Tongue::Jvm {
            self.file.heritage.bring(&full, at, self.s);
        }
        self.file.heritage.open.push(full);
    }

    /// Reads an import. One of all the names in a package opens that package.
    fn imports(&mut self, n: Node) {
        let s = self.s;
        match n.sort() {
            // Java: `import a.B;`, `import static a.B.*;`.
            "import_declaration" if self.path.ends_with(".java") => {
                let Some(named) = child(n, &["scoped_identifier", "identifier"]) else {
                    return;
                };
                let full = path(text(named, s));
                if child(n, &["asterisk"]).is_some() {
                    self.open(full, named);
                } else {
                    self.import(None, &full, named);
                }
            }
            // Scala: `import a.b.C`, `import a.b.{C, D => E}`, `import a.b._`.
            "import_declaration" if self.tongue == Tongue::Jvm => {
                let parts: Vec<&str> = n
                    .children_by_field_name("path", &mut n.walk())
                    .filter(|part| part.is_named())
                    .map(|part| text(part, s))
                    .collect();
                let base = path(&parts.join("."));
                let list = child(n, &["namespace_selectors"]).unwrap_or(n);
                let mut listed = false;
                for part in list.named_children(&mut list.walk()) {
                    match part.sort() {
                        "namespace_wildcard" => {
                            listed = true;
                            self.open(base.clone(), part);
                        }
                        "arrow_renamed_identifier" | "as_renamed_identifier" => {
                            listed = true;
                            if let (Some(name), Some(alias)) =
                                (part.part("name"), part.part("alias"))
                            {
                                let full = format!("{base}.{}", text(name, s));
                                self.import(Some(alias), &full, name);
                            }
                        }
                        "identifier" if list != n => {
                            listed = true;
                            let full = format!("{base}.{}", text(part, s));
                            self.import(None, &full, part);
                        }
                        _ => {}
                    }
                }
                if !listed && let Some(at) = last(n) {
                    self.import(None, &base, at);
                }
            }
            // Kotlin: `import a.B`, `import a.B as C`, `import a.*`.
            "import" => {
                let Some(named) = child(n, &["qualified_identifier"]) else {
                    return;
                };
                let full = path(text(named, s));
                if text(n, s).trim_end().ends_with(".*") {
                    self.open(full, named);
                } else {
                    self.import(last(n).filter(|alias| *alias != named), &full, named);
                }
            }
            // C#: `using A.B;`, `using C = A.B;`.
            "using_directive" => {
                let Some(named) = last(n) else { return };
                let full = path(text(named, s));
                match n.part("name") {
                    Some(alias) if alias != named => self.import(Some(alias), &full, named),
                    _ => self.open(full, named),
                }
            }
            // PHP: `use A\B;`, `use A\B as C;`, `use A\{B, C};`.
            "namespace_use_declaration" => {
                let base = child(n, &["namespace_name"]).map(|base| path(text(base, s)));
                let list = child(n, &["namespace_use_group"]).unwrap_or(n);
                for clause in list.named_children(&mut list.walk()) {
                    if clause.sort() != "namespace_use_clause" {
                        continue;
                    }
                    let alias = clause.part("alias");
                    let Some(named) = clause
                        .named_children(&mut clause.walk())
                        .find(|part| Some(*part) != alias)
                    else {
                        continue;
                    };
                    let mut full = path(text(named, s));
                    if let Some(base) = &base {
                        full = format!("{base}.{full}");
                    }
                    self.import(alias, &full, named);
                }
            }
            _ => {}
        }
    }

    /// Reads `package a.b` or `namespace A.B { ... }`. `Heritage` has one package
    /// for each file: those inside one another make one path, and of several
    /// side by side the first is taken.
    fn package(&mut self, n: Node, at: At) {
        const KINDS: [&str; 4] = [
            "package_object",
            "package_clause",
            "namespace_definition",
            "namespace_declaration",
        ];
        let body = n.part("body");
        let known = std::mem::take(&mut self.file.heritage.package);
        let name = n
            .part("name")
            .or_else(|| last(n))
            .filter(|name| Some(*name) != body)
            .map(|name| path(text(name, self.s)))
            .unwrap_or_default();
        self.file.heritage.package = if known.is_empty() {
            name
        } else if matches!(n.sort(), "package_clause" | "package_object")
            || around(n, &KINDS).is_some()
        {
            format!("{known}.{name}")
        } else {
            known
        };
        if body.is_some() || n.sort() == "file_scoped_namespace_declaration" {
            self.rest(n, "name", at);
        }
    }

    /// The type of what an expression makes, where it says so: `new Store()`,
    /// `Store()` or, in Ruby, `Store.new`.
    fn makes<'t>(&self, mut value: Node<'t>) -> Option<Node<'t>> {
        while matches!(
            value.sort(),
            "parenthesized_expression" | "await_expression" | "try_expression"
        ) {
            value = value.part("expr").or_else(|| value.named_child(0))?;
        }
        let named = match value.sort() {
            "object_creation_expression" => value.part("type").or_else(|| value.named_child(0))?,
            "instance_expression" => value.named_child(0)?,
            "call_expression" => value.part("function").or_else(|| value.named_child(0))?,
            "call" => value.part("receiver").filter(|_| {
                value
                    .part("method")
                    .is_some_and(|m| text(m, self.s) == "new")
            })?,
            _ => return None,
        };
        // `Store.make()` may return anything.
        if value.sort() == "call_expression" && !word(named) {
            return None;
        }
        let named = root(named)?;
        typelike(text(named, self.s)).then_some(named)
    }

    /// Reads the declaration of a variable, with the type `said` if one is
    /// written: a member of a type, a value of the file, or something local.
    /// Returns where to go on within it: at the declaration, if links can start
    /// from that one.
    fn bind<'k>(
        &mut self,
        n: Node,
        name: Node,
        said: Option<Node>,
        value: Option<Node>,
        at: At<'k>,
    ) -> At<'k> {
        let s = self.s;
        let mut inner = at.inside();
        let said = said.filter(|said| {
            !matches!(
                text(*said, s),
                "var" | "val" | "let" | "auto" | "dynamic" | "object"
            )
        });
        let known = said.or_else(|| self.makes(value?));
        let written = known.map(|known| ty(text(known, s), self.tongue));
        if at.class || at.top {
            if at.class {
                if let (Some(of), Some(written)) = (self.type_around(at), written) {
                    // PHP declares `$store` and uses it as `$this->store`.
                    let label = text(name, s).trim_start_matches('$');
                    self.file.typing.field(&of, label, written);
                }
            } else if let Some(written) = written {
                let label = text(name, s);
                self.file.typing.local(label, 0..s.len(), written);
            }
            let kind = if at.class { "field" } else { "value" };
            if let (index, true) = self.declare(n, name, kind, None, n, at) {
                inner.keyed = Some(index);
            }
        } else {
            // The name holds from the end of its declaration, since
            // `val size = size()` calls the function `size`.
            let scope = around(n, &SCOPES);
            let range = scope.map(|scope| n.end_byte()..scope.end_byte().max(n.end_byte()));
            self.hide_over(name, range, written);
        }
        inner
    }

    /// Reads the declaration of a type, with the types it extends and its body.
    fn declared_type(&mut self, n: Node, kind: &'static str, at: At) {
        let Some(name) = n.part("name").or_else(|| n.part("type")) else {
            return self.each(n, At { class: true, ..at });
        };
        // `class A::B` in Ruby declares B.
        let name = if name.sort() == "scope_resolution" {
            name.part("name").unwrap_or(name)
        } else {
            name
        };
        let body = n
            .part("body")
            .or_else(|| child(n, &["class_body", "enum_class_body"]));
        let (index, keyed) = self.declare(n, name, kind, body, n, at);
        // `File` in another file is Ruby's own and not the `Table::File` of this one.
        let hidden = self.tongue == Tongue::Ruby
            && at.parent.is_some()
            && RUBY.contains(&text(name, self.s));
        if hidden || self.is_private(n) {
            self.file.refs.keep(text(name, self.s));
        }
        let around = at.parent.map(|parent| &self.file.outline[parent]["kind"]);
        if self.tongue != Tongue::Ruby && around.is_some_and(|kind| kind != "module") {
            self.file.refs.hold(text(name, self.s));
        }
        if self.is_said(n, &["partial"]) {
            self.file.refs.part(text(name, self.s));
        }
        for clause in n.named_children(&mut n.walk()) {
            if !matches!(
                clause.sort(),
                "superclass"
                    | "super_interfaces"
                    | "base_list"
                    | "base_clause"
                    | "delegation_specifiers"
                    | "extends_clause"
                    | "inheritance_specifier"
            ) {
                continue;
            }
            for base in clause.named_children(&mut clause.walk()) {
                // A name with its namespace is known as it is written.
                let whole = base.sort() == "qualified_name" && self.tongue == Tongue::Php;
                if !matches!(base.sort(), "arguments" | "argument_list")
                    && let Some(base) = if whole { Some(base) } else { root(base) }
                {
                    self.extends(index, base);
                }
            }
        }
        self.skipping(n, name, at.in_declaration(index, keyed, true));
    }

    /// Whether only the file itself can use what `n` declares. In Scala `private`
    /// means more than that.
    fn is_private(&self, n: Node) -> bool {
        !self.path.ends_with(".scala") && self.is_said(n, &["private", "fileprivate"])
    }

    /// Whether one of these words stands before the declaration `n`.
    fn is_said(&self, n: Node, words: &[&str]) -> bool {
        n.children(&mut n.walk())
            .take_while(|part| Some(*part) != n.part("body"))
            .filter(|part| matches!(part.sort(), "modifiers" | "modifier"))
            .flat_map(|part| text(part, self.s).split_whitespace())
            .any(|word| words.contains(&word))
    }

    /// Reads the declaration of a function. `name` is its name or the keyword that
    /// stands in place of one.
    fn declared_function(&mut self, n: Node, above: Node, name: Node, body: Option<Node>, at: At) {
        // In Kotlin `fun User.greet()` is a member of User.
        let given = (n.sort() == "function_declaration")
            .then(|| child(n, &["user_type"]))
            .flatten()
            .filter(|given| given.end_byte() <= name.start_byte())
            .and_then(root)
            .map(|given| text(given, self.s).to_owned());
        // A function inside another belongs to the same type as that one.
        let own = if at.class {
            None
        } else if above.sort() == "class_body" {
            Some(".".to_owned())
        } else {
            self.own(at)
        };
        let of = given.or(own);
        let kind = if at.class || of.is_some() {
            "method"
        } else {
            "function"
        };
        let (key, index) = self.function(n, name, body, kind, of.as_deref(), at);
        if at.top && kind == "method" {
            // One that is written for a type is imported by its name as well.
            self.file.refs.declare(text(name, self.s), index);
        }
        if at.top && self.is_private(n) {
            self.file.refs.keep(text(name, self.s));
            if kind == "function" {
                self.functions.get_mut(&key).unwrap().of = members::STATIC.to_owned();
            }
        }
        let inner = At::in_function(&key, index);
        self.skipping(n, name, inner);
    }

    /// What a call is made on, as far as it is known where the call stands.
    fn on(&self, n: Node) -> On<'a> {
        self.on_within(n, 32)
    }

    /// The same, following no more than this many members of one another, so that
    /// a very long chain of calls cannot exhaust the stack.
    fn on_within(&self, mut n: Node, names: usize) -> On<'a> {
        let s: &'a str = self.s;
        while matches!(
            n.sort(),
            "parenthesized_expression" | "unary_expression" | "await_expression"
        ) {
            let Some(inner) = n.part("argument").or_else(|| n.named_child(0)) else {
                return On::Other;
            };
            n = inner;
        }
        let label = &s[n.byte_range()];
        match n.sort() {
            "this" | "this_expression" | "self" | "self_expression" => return On::Own,
            "relative_scope" => {
                return if label == "parent" { On::Base } else { On::Own };
            }
            "super" | "super_expression" | "base" => return On::Base,
            "variable_name" if label == "$this" => return On::Own,
            "variable_name" => return On::Name(label, n.start_byte()),
            "instance_variable" | "class_variable" => return On::Field(label),
            "scope_resolution" | "qualified_name" => {
                return match root(n) {
                    Some(name) if typelike(text(name, s)) => On::Type(&s[name.byte_range()]),
                    _ => On::Other,
                };
            }
            // `((Store) value).open()`.
            "cast_expression" => {
                let said = n.part("type").and_then(|said| {
                    let outside = from_outside(text(said, s), self.tongue);
                    (!outside).then(|| root(said))?
                });
                return On::Type(said.map_or(LIBRARY, |said| &s[said.byte_range()]));
            }
            // `Eq[A].same()` of Scala asks for the `Eq` that is given for A.
            "generic_name" | "generic_function" => {
                return n
                    .named_child(0)
                    .map(|name| &s[name.byte_range()])
                    .filter(|name| typelike(name) && !name.contains('.'))
                    .map_or(On::Other, On::Type);
            }
            _ => {}
        }
        if word(n) {
            return if matches!(label, "this" | "self" | "Self") {
                On::Own
            } else if label == "super" {
                On::Base
            } else if typelike(label) && self.file.typing.known(label, n.start_byte()).is_none() {
                On::Type(label)
            } else {
                // Also `F` within `def twice[F[_]](implicit F: Functor[F])`.
                On::Name(label, n.start_byte())
            };
        }
        if from_outside(label, self.tongue) {
            return On::Type(LIBRARY);
        }
        let Some((inner, member)) = access(n) else {
            return On::Other;
        };
        let member = &s[member.byte_range()];
        let inner = match names {
            0 => On::Other,
            _ => self.on_within(inner, names - 1),
        };
        match inner {
            On::Own => On::Field(member),
            // `Color.RED` and `Store.shared` mostly are of the type itself.
            On::Type(ty)
                if constant(member)
                    || matches!(
                        member.to_ascii_lowercase().as_str(),
                        "shared" | "default" | "instance" | "current" | "main" | "companion"
                    ) =>
            {
                On::Type(ty)
            }
            _ if typelike(member) && self.tongue != Tongue::CSharp => On::Type(member),
            On::Type(ty) => On::Of(ty.to_owned(), member),
            On::Name(name, offset) => match self.file.typing.known(name, offset) {
                Some(ty) => On::Of(ty.to_owned(), member),
                None if typelike(member) => On::Type(member),
                None => On::Other,
            },
            _ if typelike(member) => On::Type(member),
            _ => On::Other,
        }
    }

    /// What a call on `on` is made on, as `members` tells it.
    fn receiving(&self, on: Node, at: At) -> Said {
        match (self.on(on), self.own(at)) {
            (On::Own, Some(own)) => Receiver::Likely(own).into(),
            (On::Base, _) => self.base(at).into(),
            (On::Field(member), Some(own)) => Said::Field(own, member.to_owned()),
            (On::Of(ty, member), _) => Said::Field(ty, member.to_owned()),
            // In C# a property is often called as its type is, and in Scala as the
            // argument of the type that it is given for.
            (On::Type(ty), Some(own)) if matches!(self.tongue, Tongue::CSharp | Tongue::Jvm) => {
                Said::FieldOrType(own, ty.to_owned())
            }
            (On::Type(ty), _) => Receiver::of(ty).into(),
            (On::Name(name, offset), own) => {
                let head = Head::Name(name, offset);
                match (
                    members::receiver(self.file, own.as_deref(), head, None),
                    own,
                ) {
                    // A name that is not local is a member of `this`.
                    (Said::Name(name), Some(own)) => Said::Field(own, name),
                    (Said::Name(_), None) => Receiver::Unknown.into(),
                    (said, _) => said,
                }
            }
            _ => Receiver::Unknown.into(),
        }
    }

    /// Adds a call of `label`.
    fn add_call(&mut self, call: Node, token: Node, label: &str, on: impl Into<Said>, at: At) {
        if let Some(key) = at.owner {
            parse::add_call(self.functions, key, call, token, label, on, self.s);
        }
    }

    /// Reads a call by a name alone. It may mean a member of the type around it,
    /// something that was imported, or a function that is no member.
    fn call_alone(&mut self, call: Node, token: Node, at: At) {
        let label = text(token, self.s);
        // In Java a method and a local variable may have the same name, and only
        // the method can be called.
        if !self.path.ends_with(".java") && self.file.refs.hidden(label, token.start_byte()) {
            return;
        }
        let heritage = &self.file.heritage;
        if let Some((module, name)) = heritage.imports.get(label) {
            if public_library(module) {
                return;
            }
            let holder = end(module);
            let on = match typelike(holder) && self.tongue == Tongue::Jvm {
                true => Receiver::Type(holder.to_owned()),
                false => Receiver::Module(module.clone()),
            };
            let name = name.clone();
            return self.add_call(call, token, &name, on, at);
        }
        let own = self.own(at).or_else(|| self.around_alone(call, at));
        if members::provided(self.path, label) {
            return self.add_call(call, token, label, Said::Provided(own), at);
        }
        if matches!(self.tongue, Tongue::Jvm | Tongue::Php) && !self.path.ends_with(".java") {
            self.file.heritage.called.insert(label.to_owned());
        }
        let member = match self.tongue {
            Tongue::Php => false,
            Tongue::CSharp => true,
            _ if self.path.ends_with(".java") => true,
            _ => own.is_some() && !typelike(label),
        };
        let on = match (member, own) {
            (false, _) => Receiver::Nothing,
            (true, None) => Receiver::Unknown,
            (true, Some(own)) => Receiver::Likely(own),
        };
        self.add_call(call, token, label, on, at);
    }

    /// The type whose members a call by a name alone may mean, where the function
    /// around it is a member of no type with a name.
    fn around_alone(&self, call: Node, at: At) -> Option<String> {
        if self.tongue == Tongue::Ruby {
            // A test is often a block in a class: `it "opens" do ... end`.
            let around = &self.file.outline[at.parent?]["kind"];
            let within = around != "function" && around != "method";
            return self.type_around(at).filter(|_| within);
        }
        if !self.path.ends_with(".java") {
            return None;
        }
        // `new Module() { ... }` inherits the members of Module.
        let made = climb::up(around(call, &["class_body"])?)?;
        let ty = made
            .part("type")
            .filter(|_| made.sort() == "object_creation_expression")?;
        Some(text(root(ty)?, self.s).to_owned())
    }

    /// Reads a call and everything in it.
    fn any_call(&mut self, n: Node, above: Node, at: At) {
        // The grammar of Swift reads `list[1]` as a call, too.
        if self.tongue == Tongue::Swift
            && child(n, &["call_suffix"]).is_some_and(|given| text(given, self.s).starts_with('['))
        {
            return self.each(n, at);
        }
        // What the call is made on, the name that is called, and the expression
        // that holds both where the grammar has one.
        let (on, token, f) = match n.sort() {
            "method_invocation" | "member_call_expression" | "nullsafe_member_call_expression" => {
                (n.part("object"), n.part("name"), None)
            }
            "scoped_call_expression" => (n.part("scope"), n.part("name"), None),
            "call" => (n.part("receiver"), n.part("method"), None),
            _ => {
                let mut f = n.part("function").or_else(|| n.named_child(0));
                if let Some(generic) = f.filter(|f| f.sort() == "generic_function") {
                    f = generic.part("function");
                }
                match f {
                    Some(f) if f.sort() == "member_binding_expression" => {
                        (above.part("condition"), f.part("name"), Some(f))
                    }
                    Some(f) => match access(f) {
                        Some((on, token)) => (Some(on), Some(token), Some(f)),
                        // `base.Run()`, whose `base` is no node of its own.
                        None if f.sort() == "member_access_expression" => (None, None, Some(f)),
                        None => (None, Some(f), Some(f)),
                    },
                    None => (None, None, None),
                }
            }
        };
        let token = token.and_then(|token| match token.sort() {
            "generic_name" => token.named_child(0),
            "qualified_name" => root(token),
            _ => Some(token),
        });
        if let Some(token) = token.filter(|token| word(*token)) {
            match on {
                Some(on) => {
                    let label = text(token, self.s);
                    // `Store.new` makes a Store. That is linked as a use of the
                    // name `Store`.
                    if !(self.tongue == Tongue::Ruby && label == "new") {
                        // It may be a function of the package, `fun User.greet()`.
                        if self.path.ends_with(".kt") {
                            self.file.heritage.called.insert(label.to_owned());
                        }
                        let on = self.receiving(on, at);
                        self.add_call(n, token, label, on, at);
                    }
                }
                None => self.call_alone(n, token, at),
            }
        }
        // The name that is called is not read again as the use of a type, though
        // it may look like one, as methods do in C#. Where calling a type makes
        // something of that type, it is a use of the type.
        let skip = f
            .filter(|f| self.tongue == Tongue::CSharp && word(*f))
            .or(token);
        for part in n.named_children(&mut n.walk()) {
            if part.sort() == "generic_name" && part.named_child(0) == token {
                self.each(part.named_child(1).unwrap_or(part), at)
            } else if Some(part) != skip
                || (typelike(text(part, self.s)) && self.types_are_called())
            {
                self.walk(part, n, at);
            }
        }
    }

    /// Whether the language makes something of a type by calling the type,
    /// `Store()`.
    fn types_are_called(&self) -> bool {
        self.tongue == Tongue::Swift || self.path.ends_with(".kt") || self.path.ends_with(".scala")
    }

    /// Whether a name stands in C# where only a value can. It is the name of a
    /// property then, which often is called as its type is.
    fn is_value(&self, n: Node, above: Node) -> bool {
        self.tongue == Tongue::CSharp
            && match above.sort() {
                "assignment_expression"
                | "binary_expression"
                | "return_statement"
                | "arrow_expression_clause"
                | "conditional_expression"
                | "parenthesized_expression"
                | "initializer_expression"
                | "interpolation"
                | "variable_declarator" => true,
                "element_access_expression" => above.part("expression") == Some(n),
                // `nameof(Store)` names a type.
                "argument" => around(above, &["invocation_expression"])
                    .and_then(|call| call.part("function"))
                    .is_none_or(|f| text(f, self.s) != "nameof"),
                _ => false,
            }
    }

    /// Reads a single name: the use of a type, something local that is bound, or
    /// in Ruby a call.
    fn name(&mut self, n: Node, above: Node, at: At) {
        let label = text(n, self.s);
        if typelike(label) {
            // Not where it is the name of a declaration or of an argument.
            let declared = above.part("name") == Some(n)
                && !matches!(
                    above.sort(),
                    "marker_annotation"
                        | "annotation"
                        | "attribute"
                        | "qualified_name"
                        | "scope_resolution"
                        | "scoped_identifier"
                );
            if !declared && above.part("pattern") != Some(n) && !self.is_value(n, above) {
                self.used(n, label, true, at);
            }
            return;
        }
        let binds = matches!(
            above.sort(),
            "tuple_pattern"
                | "inferred_parameters"
                | "block_parameters"
                | "lambda_parameters"
                | "method_parameters"
                | "destructured_parameter"
                | "destructured_left_assignment"
                | "left_assignment_list"
                | "exception_variable"
        ) || (above.sort() == "pattern" && self.tongue == Tongue::Swift)
            || (above.sort() == "enumerator" && above.named_child(0) == Some(n))
            || (matches!(
                above.sort(),
                "optional_parameter"
                    | "keyword_parameter"
                    | "splat_parameter"
                    | "hash_splat_parameter"
                    | "block_parameter"
            ) && above.part("name") == Some(n))
            || above.part("pattern") == Some(n)
            || above.part("bound_identifier") == Some(n);
        if binds {
            let scopes: &[&str] = if self.tongue == Tongue::Ruby {
                &["method", "singleton_method", "block", "do_block", "lambda"]
            } else {
                &SCOPES
            };
            return self.hide(n, around(n, scopes));
        }
        // In Ruby a name that is not local is a call without arguments.
        if self.tongue == Tongue::Ruby
            && n.sort() == "identifier"
            && above.part("method") != Some(n)
            && above.part("left") != Some(n)
        {
            self.call_alone(n, n, at);
        }
    }

    /// Reads an assignment, `x = Store()` or `this.store = store`. It may declare
    /// what it assigns to, and may tell its type.
    fn assignment(&mut self, n: Node, at: At) {
        let s = self.s;
        let (Some(left), right) = (n.part("left"), n.part("right")) else {
            return self.each(n, at);
        };
        // The type of the right side: what it makes, or what is known of it.
        let written = right.and_then(|right| match self.makes(right) {
            Some(made) => Some(text(made, s).to_owned()),
            None if matches!(right.sort(), "identifier" | "variable_name") => {
                let known = self.file.typing.known(text(right, s), right.start_byte());
                known.map(str::to_owned)
            }
            None => None,
        });
        match left.sort() {
            // A constant of Ruby.
            "constant" => {
                let inner = self.bind(n, left, None, right, at);
                return self.skipping(n, left, inner);
            }
            "identifier" | "variable_name" if matches!(self.tongue, Tongue::Ruby | Tongue::Php) => {
                let scope = around(n, &FUNCTIONS)
                    .or_else(|| around(n, &["do_block", "block", "class", "module", "program"]));
                self.hide_as(left, scope, written.as_deref());
            }
            "instance_variable" | "class_variable" | "member_access_expression" => {
                if let (On::Field(member), Some(own), Some(written)) =
                    (self.on(left), self.own(at), written)
                {
                    let member = member.to_owned();
                    self.file.typing.field(&own, &member, &written);
                    // In Ruby `@store` is mostly read by a method `store`.
                    let bare = member.trim_start_matches('@');
                    self.file.typing.field(&own, bare, &written);
                }
            }
            _ => self.walk(left, n, at),
        }
        self.skipping(n, left, at);
    }

    /// Reads a node of any of the languages.
    pub(crate) fn named(&mut self, n: Node, above: Node, at: At) {
        let s = self.s;
        if let Some(kind) = declares(n) {
            return self.declared_type(n, kind, at);
        }
        match n.sort() {
            "package_declaration"
            | "package_header"
            | "package_clause"
            | "namespace_definition"
            | "namespace_declaration"
            | "file_scoped_namespace_declaration"
            | "package_object" => self.package(n, at),
            "import_declaration" | "import" | "using_directive" | "namespace_use_declaration" => {
                self.imports(n)
            }

            // Functions. Some have a keyword in place of a name.
            "method_declaration"
            | "constructor_declaration"
            | "compact_constructor_declaration"
            | "destructor_declaration"
            | "local_function_statement"
            | "function_declaration"
            | "function_definition"
            | "protocol_function_declaration"
            | "method"
            | "singleton_method"
            | "init_declaration"
            | "deinit_declaration"
            | "secondary_constructor"
            | "anonymous_initializer"
            | "static_initializer"
            | "operator_declaration"
            | "conversion_operator_declaration"
            | "indexer_declaration"
            | "subscript_declaration" => {
                const WORDS: [&str; 7] = [
                    "init",
                    "deinit",
                    "constructor",
                    "static",
                    "this",
                    "operator",
                    "subscript",
                ];
                // The grammar calls the result of a subscript its name.
                let name = n
                    .part("name")
                    .filter(|_| n.sort() != "subscript_declaration")
                    .or_else(|| child(n, &WORDS));
                let body = n
                    .part("body")
                    .or_else(|| child(n, &["function_body", "block"]));
                match name {
                    Some(name) => self.declared_function(n, above, name, body, at),
                    None => self.each(n, at),
                }
            }

            // Variables and members with a type.
            "field_declaration" | "local_variable_declaration" | "variable_declaration"
                if n.part("type").is_some() =>
            {
                let said = n.part("type");
                let mut inner = at.inside();
                for part in n.named_children(&mut n.walk()) {
                    if part.sort() == "variable_declarator"
                        && let Some(name) = part.part("name")
                    {
                        let value = part.part("value").or_else(|| last(part));
                        let value = value.filter(|value| *value != name);
                        let place = At {
                            keyed: inner.keyed,
                            ..at
                        };
                        inner = self.bind(n, name, said, value, place);
                    }
                }
                self.each(n, inner)
            }
            "property_declaration" | "protocol_property_declaration" => self.property(n, at),
            "val_definition" | "var_definition" | "val_declaration" | "var_declaration" => {
                let name = n.part("pattern").or_else(|| n.part("name"));
                let inner = match name.filter(|name| word(*name)) {
                    Some(name) => self.bind(n, name, n.part("type"), n.part("value"), at),
                    None => at.inside(),
                };
                self.each(n, inner)
            }
            "const_declaration" => {
                for part in n.named_children(&mut n.walk()) {
                    if part.sort() == "const_element"
                        && let Some(name) = part.named_child(0)
                    {
                        let inner = self.bind(n, name, None, None, at);
                        self.skipping(part, name, inner);
                    }
                }
            }
            "property_promotion_parameter" => {
                if let (Some(name), Some(said), Some(own)) =
                    (n.part("name"), n.part("type"), self.own(at))
                {
                    let label = text(name, s).trim_start_matches('$');
                    let written = ty(text(said, s), self.tongue);
                    self.file.typing.field(&own, label, written);
                    self.hide_as(name, around(n, &SCOPES), Some(written));
                }
                self.each(n, at)
            }
            "class_parameter"
            | "formal_parameter"
            | "catch_formal_parameter"
            | "catch_declaration"
            | "declaration_pattern"
            | "declaration_expression"
            | "simple_parameter"
            | "variadic_parameter"
            | "parameter"
            | "lambda_parameter"
            | "variable_declaration" => self.parameter(n, at),
            "enhanced_for_statement" | "foreach_statement" => {
                let name = n.part("name").or_else(|| n.part("left"));
                if let Some(name) = name.filter(|name| word(*name)) {
                    let said = n.part("type").filter(|said| text(*said, s) != "var");
                    let written = said.map(|said| ty(text(said, s), self.tongue));
                    self.hide_as(name, Some(n), written);
                }
                self.each(n, at)
            }
            // `x instanceof Store store`.
            "instanceof_expression" => {
                if let (Some(name), Some(said)) = (n.part("name"), n.part("right")) {
                    let written = ty(text(said, s), self.tongue);
                    self.hide_as(name, around(n, &SCOPES), Some(written));
                }
                self.each(n, at)
            }
            "lambda_expression" => {
                for name in n.children_by_field_name("parameters", &mut n.walk()) {
                    if word(name) && !typelike(text(name, s)) {
                        self.hide(name, Some(n));
                    }
                }
                self.each(n, at)
            }
            "implicit_parameter" => self.hide(n, around(n, &SCOPES)),
            // `trait Box { box => ... }` gives `this` another name.
            "self_type" => {
                if let Some(name) = n.named_child(0).filter(|name| word(*name)) {
                    let own = self.type_around(at);
                    self.hide_as(name, Some(above), own.as_deref());
                    self.skipping(n, name, at)
                }
            }
            // `\App\Store` in PHP says as much as an import does, and so is taken as
            // one under the name it is written with.
            "qualified_name" if self.tongue == Tongue::Php => {
                let (written, heritage) = (text(n, s), &mut self.file.heritage);
                let full = path(written);
                let (first, rest) = full.split_once('.').unwrap_or((&full, ""));
                let full = match heritage.imports.get(first) {
                    _ if written.starts_with('\\') => full,
                    Some((module, name)) => format!("{module}.{name}.{rest}"),
                    None => format!("{}.{full}", heritage.package),
                };
                let (module, label) = full.rsplit_once('.').unwrap_or(("", &full));
                if typelike(label) {
                    heritage.import_as(written, module.trim_start_matches('.'), label);
                    self.used(n, written, true, at);
                }
            }
            // The parts of a path in a public library are no types of the project.
            "scoped_type_identifier" | "stable_type_identifier" | "qualified_name"
                if from_outside(text(n, s), self.tongue) => {}
            // `T` in `class Box<T>` hides any type of that name.
            "type_parameter" => {
                let name = n.named_children(&mut n.walk()).find(|name| word(*name));
                if let Some(name) = name {
                    self.hide(name, climb::up(above));
                    self.skipping(n, name, at)
                }
            }
            "type_parameters" => {
                for name in n.children_by_field_name("name", &mut n.walk()) {
                    self.hide(name, Some(above));
                }
                self.each(n, at)
            }
            "assignment" | "assignment_expression" if n.part("left").is_some() => {
                self.assignment(n, at)
            }
            "method_invocation"
            | "invocation_expression"
            | "call_expression"
            | "function_call_expression"
            | "member_call_expression"
            | "nullsafe_member_call_expression"
            | "scoped_call_expression" => self.any_call(n, above, at),
            "call" => {
                // `require_relative "../model/user"` imports a file.
                let method = n.part("method").map(|method| text(method, s));
                if n.part("receiver").is_none()
                    && let Some(how @ ("require_relative" | "require")) = method
                {
                    let named = n
                        .part("arguments")
                        .and_then(|list| list.named_child(0))
                        .and_then(|string| string.named_child(0))
                        .filter(|string| string.sort() == "string_content");
                    if let Some(named) = named {
                        let file = text(named, s);
                        let near = how == "require_relative" && !file.starts_with('.');
                        let module = format!("{}{file}", if near { "./" } else { "" });
                        self.file.heritage.bring(&module, named, s);
                    }
                    return;
                }
                self.any_call(n, above, at)
            }

            "navigation_expression"
            | "field_access"
            | "member_access_expression"
            | "nullsafe_member_access_expression"
            | "field_expression"
            | "scoped_property_access_expression" => self.member(n, at),
            "class_constant_access_expression" | "method_reference" => {
                if let Some(inner) = n.named_child(0) {
                    self.walk(inner, n, at)
                }
            }
            "value_argument_label" | "navigation_suffix" | "member_binding_expression" => {}
            "identifier" | "type_identifier" | "simple_identifier" | "constant" | "name" => {
                self.name(n, above, at)
            }
            _ => self.each(n, at),
        }
    }

    /// Reads `a.b`. The name of a member is only the use of something where it is
    /// the name of a type.
    fn member(&mut self, n: Node, at: At) {
        let s = self.s;
        let Some((inner, member)) = access(n) else {
            return;
        };
        if from_outside(text(n, s), self.tongue) {
            return;
        }
        self.walk(inner, n, at);
        // `cache.Get<Store>()`: the types that are given.
        if member.sort() == "generic_name"
            && let Some(name) = member.named_child(0)
        {
            self.skipping(member, name, at);
        }
        let label = text(member, s);
        // In C# all members have a capital. There it is a type only after
        // the path of a namespace or another type.
        if word(member) && typelike(label) && !constant(label) {
            let known = self.tongue != Tongue::CSharp
                || (access(inner).is_some() && typelike(text(inner, s)) && dotted(text(inner, s)));
            if known {
                self.used(member, label, true, at);
            }
        }
    }

    /// Reads a parameter, or a variable that is declared like one.
    fn parameter(&mut self, n: Node, at: At) {
        let name = match n.part("name") {
            Some(name) => Some(name),
            None => n.named_children(&mut n.walk()).find(|name| word(*name)),
        };
        let said = n.part("type").or_else(|| {
            n.named_children(&mut n.walk())
                .filter(|part| Some(*part) != name)
                .find(|part| {
                    matches!(
                        part.sort(),
                        "user_type" | "nullable_type" | "optional_type" | "catch_type"
                    )
                })
        });
        if let Some(name) = name {
            self.bind(n, name, said, None, At { top: false, ..at });
            self.skipping(n, name, At { class: false, ..at })
        } else {
            self.each(n, at)
        }
    }

    /// Reads a property. One that is computed by code of its own is a function,
    /// and any other a variable.
    fn property(&mut self, n: Node, at: At) {
        let s = self.s;
        let element = child(n, &["variable_declaration", "property_element"]);
        // In Kotlin and PHP the name is within this element, in Swift within a
        // pattern.
        let name = match (element, n.part("name")) {
            (Some(element), _) => element.part("name").or_else(|| {
                element
                    .named_children(&mut element.walk())
                    .find(|n| word(*n))
            }),
            (None, Some(pattern)) if pattern.sort() == "pattern" => {
                pattern.part("bound_identifier")
            }
            (None, name) => name,
        };
        let Some(name) = name else {
            return self.each(n, At { class: false, ..at });
        };
        let holds = ["user_type", "nullable_type"];
        let said = n
            .part("type")
            .or_else(|| element.and_then(|element| child(element, &holds)))
            .or_else(|| child(n, &["type_annotation"]));
        let code = n
            .part("computed_value")
            .or_else(|| {
                n.part("value")
                    .filter(|value| value.sort() == "arrow_expression_clause")
            })
            .or_else(|| child(n, &["getter"]).filter(|getter| getter.named_child_count() > 0))
            .or_else(|| {
                let list = n.part("accessors")?;
                let written = |accessor: Node| accessor.part("body").is_some();
                list.named_children(&mut list.walk())
                    .any(written)
                    .then_some(list)
            });
        if let Some(code) = code.filter(|_| at.class) {
            if let Some(said) = said {
                self.field_type(name, ty(text(said, s), self.tongue), at);
            }
            return self.declared_function(n, n, name, Some(code), at);
        }
        let value = n.part("value").or_else(|| last(n));
        let value = value.filter(|value| Some(*value) != element && *value != name);
        let inner = self.bind(n, name, said, value, at);
        for part in n.named_children(&mut n.walk()) {
            // The name in the element is declared already.
            if Some(part) == element {
                self.skipping(part, name, inner);
            } else if part != name {
                self.walk(part, n, inner);
            }
        }
    }
}

/// The `a` and the `b` of `a.b`, however the language writes it.
fn access(n: Node) -> Option<(Node, Node)> {
    Some(match n.sort() {
        "field_access" => (n.part("object")?, n.part("field")?),
        "field_expression" => (n.part("value")?, n.part("field")?),
        "member_access_expression" | "nullsafe_member_access_expression" => (
            n.part("expression").or_else(|| n.part("object"))?,
            n.part("name")?,
        ),
        "scoped_property_access_expression" => (n.part("scope")?, n.part("name")?),
        "navigation_expression" => match (n.part("target"), n.part("suffix")) {
            (Some(target), Some(suffix)) => (target, suffix.part("suffix")?),
            _ => {
                let token = last(n)?;
                let inner = n.named_child(0)?;
                if inner == token {
                    return None;
                }
                (inner, token)
            }
        },
        // `reader.engine.run` in Ruby, where each member is a call.
        "call" if n.part("arguments").is_none() => (n.part("receiver")?, n.part("method")?),
        _ => return None,
    })
}

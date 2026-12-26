//! Reads one file: the functions in it with what each calls, its outline,
//! and what is needed to link it with the others.
//!
//! TypeScript, JavaScript and Rust are read here, by `Reader`. The other
//! languages are read by `walk`. Both build the same things out of the small
//! functions at the top.

use crate::languages::Tongue;
use crate::link::Call;
use crate::members::{Head, Receiver, Said};
use crate::quick::HashSet;
use crate::references::{Declared, References};
use crate::terms::Terms;
use crate::{again, climb, languages, members, modules, references};
use serde_json::{Value, json};
use std::collections::BTreeMap as Map;
use tree_sitter::{Node, Parser, TreeCursor};

/// What is known of a function while its file is read.
pub struct Draft {
    pub name: String,
    /// What the page is sent of it.
    pub shown: Value,
    /// The byte of the file at which it begins.
    pub start: usize,
    /// What it is a member of, as `link::Function` tells it.
    pub of: String,
    /// The calls in it, until all of the file is read.
    pub read: Vec<Read>,
    /// What `members::settle` makes of them.
    pub calls: Vec<Call>,
}

/// A call as it is read: the name that is called, where, and what it is made on.
pub struct Read {
    pub name: String,
    pub site: [usize; 5],
    pub on: Said,
}

/// The functions of a file by their keys.
pub type Functions = Map<String, Draft>;

impl Draft {
    fn new(path: &str, name: &str, line: usize, body: &str, at: [usize; 3], start: usize) -> Self {
        Draft {
            name: name.to_owned(),
            shown: json!({"name": name, "file": path, "line": line, "body": body, "declaration": at}),
            start,
            of: String::new(),
            read: Vec::new(),
            calls: Vec::new(),
        }
    }
    /// The type it is a member of, if that has a name.
    pub fn own(&self) -> Option<&str> {
        let none = matches!(
            self.of.as_str(),
            "" | "." | members::INNER | members::STATIC
        );
        (!none).then_some(self.of.as_str())
    }
}

pub fn text<'a>(n: Node, s: &'a str) -> &'a str {
    &s[n.byte_range()]
}

/// What a string in the source says, without its quotes.
pub fn unquoted<'a>(string: Node, s: &'a str) -> &'a str {
    text(string, s).trim_matches(['"', '\''])
}

/// How far into its line a byte is, from 0. Counted in UTF-16 code units, as
/// the page counts, since JavaScript slices strings by them.
pub fn column(s: &str, byte: usize) -> usize {
    let line = s[..byte].rfind('\n').map_or(0, |at| at + 1);
    s[line..byte].encode_utf16().count()
}

/// Where a node stands: its line, how far into that line of the text shown it
/// is, and its column. The text shown is a function that begins at the byte
/// `start`, so its first line may begin in the middle of a line of the file.
pub fn location(n: Node, s: &str, start: usize) -> [usize; 3] {
    let at = n.start_byte();
    let line = s[..at].rfind('\n').map_or(0, |i| i + 1);
    let offset = s[line.max(start)..at].encode_utf16().count();
    [n.start_position().row + 1, offset, column(s, at) + 1]
}

/// From where to where a node stretches, each as a line and how far into it.
pub fn span(n: Node, s: &str) -> Value {
    json!([
        [n.start_position().row + 1, column(s, n.start_byte())],
        [n.end_position().row + 1, column(s, n.end_byte())]
    ])
}

/// The part of a declaration before its body: the line it begins on, and the
/// line and column at which the body begins, past its brace if it has one. The
/// body is where the parser says, since the first brace may as well belong to
/// a type, a destructured parameter or a default value.
pub fn signature(n: Node, body: Node, s: &str) -> Value {
    let byte = body.start_byte();
    let brace = s.as_bytes().get(byte) == Some(&b'{');
    json!([
        n.start_position().row + 1,
        body.start_position().row + 1,
        column(s, byte) + usize::from(brace)
    ])
}

/// Where a call is made within a function that begins at the byte `start`:
/// the location of `token`, which is the name that is called, the end of the
/// call and its last line. The end puts inner calls before the call they are
/// arguments of.
pub fn call_site(call: Node, token: Node, s: &str, start: usize) -> [usize; 5] {
    let [line, offset, column] = location(token, s, start);
    let last = call.end_position().row + 1;
    [line, offset, column, call.end_byte() - start, last]
}

/// Adds a function without any calls yet. Returns its key and the location of
/// its name.
pub fn add_function(
    functions: &mut Functions,
    path: &str,
    n: Node,
    name: Node,
    s: &str,
) -> (String, [usize; 3]) {
    let declaration = location(name, s, n.start_byte());
    let name = text(name, s);
    let line = n.start_position().row + 1;
    let key = unused(functions, path, name, line, declaration[2]);
    let draft = Draft::new(path, name, line, text(n, s), declaration, n.start_byte());
    functions.insert(key.clone(), draft);
    (key, declaration)
}

/// The key of a function: its file and its name, with its line where another
/// function already has that key, and its column where that is not enough.
fn unused(functions: &Functions, path: &str, name: &str, line: usize, column: usize) -> String {
    let mut key = format!("{path}::{name}");
    if functions.contains_key(&key) {
        key = format!("{key}@{line}");
        if functions.contains_key(&key) {
            key = format!("{key}:{column}");
        }
    }
    key
}

/// Adds a call of `name`, which is written at `token`, to the function `key`.
pub fn add_call(
    functions: &mut Functions,
    key: &str,
    call: Node,
    token: Node,
    name: &str,
    on: impl Into<Said>,
    s: &str,
) {
    let function = functions.get_mut(key).unwrap();
    function.read.push(Read {
        name: name.to_owned(),
        site: call_site(call, token, s, function.start),
        on: on.into(),
    });
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct FileStructure {
    pub heritage: modules::Heritage,
    pub refs: References,
    /// The declarations as the page shows them. The file itself is the first.
    #[serde(skip)]
    pub outline: Vec<Value>,
    /// Of each declaration in the outline, only what linking needs.
    pub declared: Vec<Declared>,
    /// What is known of the types of things while the file is read.
    #[serde(skip)]
    pub typing: members::Typing,
    /// The type of each member of each type, for calls in other files.
    pub fields: members::Fields,
    /// What a `package.json` says. It is empty for every other file.
    pub manifest: crate::packages::Manifest,
}

impl FileStructure {
    /// Takes the outline out and lets go of what only the reading of the file
    /// needs, since the structures of all files are in memory at once.
    pub fn finish(&mut self) -> Vec<Value> {
        self.typing = members::Typing::default();
        self.refs.shed();
        std::mem::take(&mut self.outline)
    }

    /// What `super` means within the declaration `place` of the outline, in a
    /// function that is a member of `own`.
    pub fn base(&self, mut place: Option<usize>, own: Option<&str>) -> Receiver {
        while let Some(item) = place.map(|index| &self.outline[index]) {
            if let Some(key) = item["classKey"].as_str() {
                let bases = self.heritage.extended(key);
                // An object written out within a class has other bases.
                if item["name"].as_str().map(members::bare) != own || bases.is_empty() {
                    break;
                }
                return Receiver::Bases(bases.into_iter().map(str::to_owned).collect());
            }
            place = item["parent"].as_u64().map(|index| index as usize);
        }
        Receiver::Foreign
    }

    /// Writes the imports of Rust that begin with a module of this file from
    /// `self` or `crate`, since others begin with the name of a crate.
    fn root_imports(&mut self) {
        let mut roots = Map::new();
        for item in &self.outline {
            let name = item["name"].as_str().unwrap();
            if item["kind"] == "module" {
                // One that is written out here is in no other file.
                let whole = !self.refs.holds(name);
                roots.insert(name.to_owned(), whole.then(|| format!("self::{name}")));
            }
        }
        for (alias, (module, name)) in &self.heritage.imports {
            if !modules::of_crate(module) {
                roots.insert(alias.clone(), Some(format!("{module}::{name}")));
            }
        }
        self.heritage.root(&roots);
    }
}

/// Whether an expression of TypeScript is a function.
pub fn function(value: Node) -> bool {
    matches!(
        value.sort(),
        "arrow_function" | "function_expression" | "generator_function"
    )
}

/// Calls `each` for every named node directly inside the one that the cursor
/// `at` is on. The cursor is back on that one afterwards.
fn inside<'t>(at: &mut TreeCursor<'t>, mut each: impl FnMut(Node<'t>, &mut TreeCursor<'t>)) {
    if at.goto_first_child() {
        loop {
            let child = at.node();
            if child.is_named() {
                each(child, at);
            }
            if !at.goto_next_sibling() {
                break;
            }
        }
        at.goto_parent();
    }
}

/// The kinds of nodes that `Reader` does something for. All others it only
/// passes on its way to what is in them, so a kind that is missing here is
/// never read.
#[rustfmt::skip]
const TELLING: [&str; 42] = [
    "abstract_class_declaration",
    "assignment_expression",
    "call_expression",
    "class_declaration",
    "const_item",
    "enum_declaration",
    "enum_item",
    "export_statement",
    "field_declaration",
    "function_declaration",
    "function_item",
    "function_signature",
    "function_signature_item",
    "generator_function_declaration",
    "identifier",
    "impl_item",
    "import_statement",
    "interface_declaration",
    "internal_module",
    "let_declaration",
    "macro_definition",
    "member_expression",
    "method_definition",
    "method_signature",
    "mod_item",
    "nested_type_identifier",
    "pair",
    "property_signature",
    "public_field_definition",
    "required_parameter",
    "shorthand_field_identifier",
    "shorthand_property_identifier",
    "shorthand_property_identifier_pattern",
    "static_item",
    "struct_item",
    "trait_item",
    "type_alias_declaration",
    "type_identifier",
    "type_item",
    "union_item",
    "use_declaration",
    "variable_declarator",
];

/// Reads TypeScript, JavaScript and Rust.
struct Reader<'a> {
    /// The text of the file.
    s: &'a str,
    path: &'a str,
    tongue: Tongue,
    /// The functions found so far, by their keys.
    functions: &'a mut Functions,
    /// Everything else that is known of the file so far.
    file: &'a mut FileStructure,
    /// The declarations in the outline that are an `impl<T> Load for &T` of Rust.
    /// `T` is no type of the project there, though it looks like one.
    blanket: HashSet<usize>,
}

/// Where in the file the reader is.
#[derive(Clone, Copy)]
struct Place<'k> {
    /// The key of the function that the calls here belong to.
    owner: &'k str,
    /// The declaration around this place, by its index in the outline. It need
    /// not be the owner, since calls in a class belong to a function around it.
    parent: Option<usize>,
}

/// A function as it is written.
struct Written<'a, 't> {
    name: Node<'t>,
    body: Option<Node<'t>>,
    /// Whether it is a member of something.
    member: bool,
    /// What it is assigned to a member of: the `View` of `View.run = ...`.
    on: Option<&'a str>,
    /// The name it is exported by, where assigning it exports it.
    exported: Option<&'a str>,
}

impl<'t> Written<'_, 't> {
    /// One that is assigned to nothing.
    fn new(name: Node<'t>, body: Option<Node<'t>>, member: bool) -> Self {
        Written {
            name,
            body,
            member,
            on: None,
            exported: None,
        }
    }
}

impl<'a> Reader<'a> {
    /// Reads `n`, which stands directly in `above` and is where the cursor `at`
    /// is, and everything in it.
    fn visit(&mut self, n: Node, above: Option<Node>, place: Place, at: &mut TreeCursor) {
        let Some(_step) = climb::down(n, above) else {
            return;
        };
        if n.plain() {
            inside(at, |child, at| self.visit(child, Some(n), place, at));
            return;
        }
        let syntax = n.sort();
        self.modules(n, syntax, above);
        let index = self.file.outline.len();
        let key = match self.written(n, syntax, above) {
            Some(function) => Some(self.function(n, function, place)),
            None => {
                self.declaration(n, syntax, place);
                None
            }
        };
        let declared = index < self.file.outline.len();
        if let Some(above) = above {
            references::observe(self.file, n, syntax, above, self.s, place.parent);
        }
        self.member_type(n, syntax, place);
        let owner = key.as_deref().unwrap_or(place.owner);
        if syntax == "call_expression" {
            self.call(n, owner, place.parent);
        }
        // The names in a `use` are imported by it and not used by it.
        if syntax == "use_declaration" {
            return;
        }
        let parent = if declared { Some(index) } else { place.parent };
        let place = Place { owner, parent };
        inside(at, |child, at| self.visit(child, Some(n), place, at));
    }

    /// Notes what `n` imports, and what it exports as the file itself.
    fn modules(&mut self, n: Node, syntax: &str, above: Option<Node>) {
        let s = self.s;
        let heritage = &mut self.file.heritage;
        match syntax {
            "import_statement" => heritage.import(n, s),
            "variable_declarator" => heritage.require(n, s),
            "export_statement" => {
                // `export { a } from "./a"` depends on that file too.
                if let Some(from) = n.part("source") {
                    heritage.bring(unquoted(from, s), from, s);
                } else if let Some(name) = n.part("value").filter(|v| v.sort() == "identifier") {
                    // `export default name`.
                    self.file.refs.export_as(text(name, s), "default");
                } else if let Some(name) = text(n, s).strip_prefix("export = ") {
                    let name = name.trim_end_matches(';');
                    self.file.refs.export_as(name, "default");
                } else {
                    // `export { name as other }`.
                    for list in n.named_children(&mut n.walk()) {
                        for one in list.named_children(&mut list.walk()) {
                            if one.sort() == "export_specifier"
                                && let (Some(name), Some(alias)) =
                                    (one.part("name"), one.part("alias"))
                            {
                                self.file.refs.export_as(text(name, s), text(alias, s));
                            }
                        }
                    }
                }
            }
            "use_declaration" => {
                if let Some(names) = n.part("argument") {
                    heritage.rust_import(names, s, "", inline(n));
                }
            }
            // `module.exports = name`.
            "assignment_expression" => {
                if self.javascript()
                    && top_level(above)
                    && let (Some(left), Some(right)) = (n.part("left"), n.part("right"))
                    && right.sort() == "identifier"
                    && text(left, s) == "module.exports"
                {
                    self.file.refs.export_as(text(right, s), "default");
                }
            }
            _ => (),
        }
    }

    /// Whether the file is JavaScript, in which functions may take their names
    /// from what they are assigned to. TypeScript has modules and classes
    /// instead, and an object with functions in it is there as often an
    /// argument of a call as a declaration.
    fn javascript(&self) -> bool {
        [".js", ".jsx", ".mjs", ".cjs"]
            .iter()
            .any(|end| self.path.ends_with(end))
    }

    /// The function that `n` declares, if it declares one.
    fn written<'t>(
        &self,
        n: Node<'t>,
        syntax: &str,
        above: Option<Node>,
    ) -> Option<Written<'a, 't>> {
        // The functions of an `impl` or a `trait`. Those of a `mod` stand in
        // such a list too, and `member_of` tells them apart.
        let in_list = || above.is_some_and(|p| p.sort() == "declaration_list");
        match syntax {
            "function_declaration"
            | "function_item"
            | "method_definition"
            | "generator_function_declaration" => Some(Written::new(
                n.part("name")?,
                n.part("body"),
                syntax == "method_definition" || in_list(),
            )),
            // `const run = () => {}`, and the same as a member of a class.
            "variable_declarator" | "public_field_definition" => {
                let value = n.part("value").filter(|value| function(*value))?;
                let member = syntax == "public_field_definition";
                Some(Written::new(n.part("name")?, value.part("body"), member))
            }
            "assignment_expression" if self.javascript() => self.assigned(n, above),
            // `{ run: function () {} }`.
            "pair" if self.javascript() => {
                let value = n.part("value").filter(|value| function(*value))?;
                let name = n
                    .part("key")
                    .filter(|key| key.sort() == "property_identifier")?;
                Some(Written::new(name, value.part("body"), true))
            }
            _ => None,
        }
    }

    /// The function that an assignment gives a name, as JavaScript did before
    /// it had modules and classes: `exports.run = function () {}` exports it,
    /// and `View.prototype.run = function () {}` makes it a member.
    fn assigned<'t>(&self, n: Node<'t>, above: Option<Node>) -> Option<Written<'a, 't>> {
        let left = n
            .part("left")
            .filter(|left| left.sort() == "member_expression")?;
        let (object, property) = (left.part("object")?, left.part("property")?);
        let value = n.part("right").filter(|value| function(*value))?;
        let object = text(object, self.s);
        let whole = text(left, self.s) == "module.exports";
        let exported = if !top_level(above) {
            None
        } else if whole {
            Some("default")
        } else if matches!(object, "exports" | "module.exports") {
            Some(text(property, self.s))
        } else {
            None
        };
        Some(Written {
            // `module.exports = function run() {}` is called `run`.
            name: value.part("name").filter(|_| whole).unwrap_or(property),
            body: value.part("body"),
            member: exported.is_none(),
            on: Some(object.trim_end_matches(".prototype")),
            exported,
        })
    }

    /// Adds a function and returns its key.
    fn function(&mut self, n: Node, function: Written, place: Place) -> String {
        let (s, name) = (self.s, function.name);
        let index = self.file.outline.len();
        let (key, declaration) = add_function(self.functions, self.path, n, name, s);
        let mut of = (function.member)
            .then(|| self.member_of(function.on, place))
            .flatten()
            .unwrap_or_default();
        // One without `pub`, which also may stand in a module written out here.
        if self.tongue == Tongue::Rust
            && of.is_empty()
            && n.named_child(0)
                .is_none_or(|first| first.sort() != "visibility_modifier")
        {
            of = members::STATIC.to_owned();
        }
        if !function.member
            && function.exported.is_none()
            && let Some((range, _)) = climb::up(n).and_then(|above| references::scope(above, s))
        {
            self.file.refs.enclose(text(name, s), range, &key);
            // `run` in a `namespace Store` of TypeScript is also called from
            // elsewhere, as `Store.run()`.
            let around = place.parent.map(|parent| &self.file.outline[parent]);
            of = around
                .filter(|around| self.tongue == Tongue::Script && around["kind"] == "module")
                .map_or(members::INNER, |around| around["name"].as_str().unwrap())
                .to_owned();
        }
        self.functions.get_mut(&key).unwrap().of = of;
        let kind = if function.member {
            "method"
        } else {
            "function"
        };
        let item = json!({"name": text(name, s), "kind": kind, "line": declaration[0], "column": declaration[2], "end": n.end_position().row + 1, "key": key});
        if let Some(name) = function.exported {
            self.file.refs.declare(name, index);
        }
        self.outline(n, item, function.body, place);
        key
    }

    /// What a function is a member of: what it is assigned to, or else the
    /// declaration around it. That is `.` where it has no name, and nothing for
    /// the functions in a module of Rust, which are no members.
    fn member_of(&self, on: Option<&str>, place: Place) -> Option<String> {
        if let Some(on) = on {
            return Some(members::bare(on).to_owned()).filter(|of| !of.is_empty());
        }
        let named = place.parent.filter(|parent| !self.blanket.contains(parent));
        let Some(around) = named.map(|parent| &self.file.outline[parent]) else {
            return Some(".".to_owned());
        };
        let of = match around["kind"].as_str().unwrap() {
            "class" | "impl" | "trait" | "interface" | "struct" | "enum" | "value" => {
                members::bare(around["name"].as_str().unwrap())
            }
            "module" => return None,
            _ => ".",
        };
        // `impl Total for [u8]` has no name.
        Some(if of.is_empty() { "." } else { of }.to_owned())
    }

    /// Adds the declaration that `n` is, if it is one and no function.
    fn declaration(&mut self, n: Node, syntax: &str, place: Place) {
        let kind = match syntax {
            "interface_declaration" => "interface",
            "type_alias_declaration" | "type_item" => "type",
            "class_declaration" | "abstract_class_declaration" => "class",
            "struct_item" | "union_item" => "struct",
            "impl_item" => "impl",
            "trait_item" => "trait",
            "mod_item" | "internal_module" => "module",
            "enum_declaration" | "enum_item" => "enum",
            "const_item" | "static_item" | "variable_declarator" | "let_declaration" => "value",
            "method_signature" | "function_signature_item" | "function_signature" => "method",
            "property_signature" | "public_field_definition" | "field_declaration" => "field",
            "macro_definition" => "macro",
            _ => return,
        };
        let name = match syntax {
            "impl_item" => n.part("type"),
            // A pattern declares several names or none.
            "let_declaration" => n
                .part("pattern")
                .filter(|pattern| pattern.sort() == "identifier"),
            _ => n
                .part("name")
                .filter(|name| !matches!(name.sort(), "object_pattern" | "array_pattern")),
        };
        let Some(name) = name else { return };
        let s = self.s;
        let mut item = json!({"name": text(name, s), "kind": kind, "line": name.start_position().row + 1, "column": column(s, name.start_byte()) + 1, "end": n.end_position().row + 1});
        if kind == "class" {
            self.file.heritage.class(n, s, self.path, &mut item);
        }
        if let Some(all) = n.part("type_parameters").filter(|_| kind == "impl") {
            let ty = members::bare(text(name, s));
            let is_it = |one: Node| one.part("name").is_some_and(|name| text(name, s) == ty);
            if all.named_children(&mut all.walk()).any(is_it) {
                self.blanket.insert(self.file.outline.len());
            }
        }
        self.outline(n, item, n.part("body").or_else(|| n.part("value")), place);
    }

    /// Puts a declaration into the outline, with what the page shows of it.
    fn outline(&mut self, n: Node, mut item: Value, body: Option<Node>, place: Place) {
        let index = self.file.outline.len();
        self.file
            .refs
            .register(n, self.s, self.path, index, &mut item);
        if let Some(body) = body
            && (references::key(&item).is_some() || item["kind"] == "impl")
        {
            item["signature"] = signature(n, body, self.s);
        }
        if let Some(parent) = place.parent {
            item["parent"] = json!(parent);
        }
        self.file.outline.push(item);
    }

    /// Notes the type of a member, where `n` tells it.
    fn member_type(&mut self, n: Node, syntax: &str, place: Place) {
        let s = self.s;
        // The type whose member the function around this place is.
        let own = || self.functions[place.owner].own();
        let (name, ty, of) = match syntax {
            "public_field_definition" | "field_declaration" => {
                let around = place.parent.map(|parent| &self.file.outline[parent]);
                let of = around.map(|around| members::bare(around["name"].as_str().unwrap()));
                (n.part("name"), members::written(n, s), of)
            }
            // `constructor(private store: Store)` declares a member.
            "required_parameter"
                if n.children(&mut n.walk())
                    .any(|part| matches!(part.sort(), "accessibility_modifier" | "readonly")) =>
            {
                (n.part("pattern"), members::written(n, s), own())
            }
            // `this.store = new Store()`.
            "assignment_expression" => {
                let left = n
                    .part("left")
                    .filter(|left| left.sort() == "member_expression")
                    .filter(|left| left.part("object").is_some_and(|on| on.sort() == "this"));
                let Some(left) = left else { return };
                let made = n.part("right").and_then(|right| members::made(right, s));
                (left.part("property"), made, own())
            }
            _ => return,
        };
        if let (Some(name), Some(ty), Some(of)) = (name, ty, of) {
            self.file.typing.field(of, text(name, s), ty);
        }
    }

    /// Adds the call `n`, which stands in the declaration `parent`, to the
    /// function `owner`.
    fn call(&mut self, n: Node, owner: &str, parent: Option<usize>) {
        let s = self.s;
        let Some(mut f) = n.part("function") else {
            return;
        };
        // `run<T>()`.
        if f.sort() == "generic_function" {
            f = f.part("function").unwrap_or(f);
        }
        match f.sort() {
            "identifier" | "scoped_identifier" => {
                let token = f.part("name").unwrap_or(f);
                let name = text(token, s);
                // A call of an argument or a local variable is to no function
                // that is known.
                if f.sort() != "identifier" {
                    let own = self.functions[owner].own();
                    let on = f.part("path").map_or(Receiver::Nothing.into(), |path| {
                        members::through(path, own, s)
                    });
                    add_call(self.functions, owner, n, token, name, on, s);
                } else if !self.file.refs.masked(name, token.start_byte()) {
                    add_call(self.functions, owner, n, token, name, Receiver::Nothing, s);
                }
                if name == "require" {
                    self.brings_argument(n);
                }
            }
            // `import("./a")`.
            "import" => self.brings_argument(n),
            "member_expression" | "field_expression" => {
                let on = f.part("object").or_else(|| f.part("value"));
                let token = f.part("property").or_else(|| f.part("field"));
                if let (Some(on), Some(token)) = (on, token)
                    && matches!(
                        token.sort(),
                        "property_identifier" | "private_property_identifier" | "field_identifier"
                    )
                {
                    let (head, field) = members::head(on, s, self.tongue);
                    let own = self.functions[owner].own();
                    let on = match head {
                        Head::Other if on.sort() == "super" => self.file.base(parent, own).into(),
                        Head::Other => members::unnamed(on, own, s),
                        _ => members::receiver(self.file, own, head, field),
                    };
                    add_call(self.functions, owner, n, token, text(token, s), on, s);
                }
            }
            _ => (),
        }
    }

    /// Notes that a call imports the module its first argument names.
    fn brings_argument(&mut self, call: Node) {
        if let Some(module) = call
            .part("arguments")
            .and_then(|list| list.named_child(0))
            .filter(|module| module.sort() == "string")
        {
            let name = unquoted(module, self.s);
            self.file.heritage.bring(name, module, self.s);
        }
    }
}

/// How many modules of Rust that are written out in the file, `mod a { ... }`,
/// are around `n`.
pub fn inline(n: Node) -> usize {
    std::iter::successors(climb::up(n), |around| climb::up(*around))
        .filter(|around| around.sort() == "mod_item")
        .count()
}

/// Whether what stands in `above` is a statement at the top level of a file.
fn top_level(above: Option<Node>) -> bool {
    above
        .filter(|statement| statement.sort() == "expression_statement")
        .and_then(climb::up)
        .is_some_and(|program| program.sort() == "program")
}

/// The text without the macros that only say when something is compiled, as in
/// `cfg_net! { pub fn bind() {} }`. The grammar takes what is in a macro apart into
/// single words, so the functions there would not be found. The lines on which such
/// a macro begins and ends are replaced by spaces, so that everything else keeps
/// its place. It ends at the first brace that stands as far to the left as it.
fn unwrapped(s: &str) -> Vec<u8> {
    // In `cfg_if! { if #[cfg(unix)] { .. } }` and the like the macro has words of
    // its own, with which its contents are no Rust.
    let chooses = |line: &str| {
        let line = line.trim();
        line.starts_with("if #[") || line.ends_with(": {") || line.starts_with("_ => {")
    };
    let mut result = s.as_bytes().to_vec();
    for (at, _) in s.match_indices("cfg_") {
        let from = s[..at].rfind('\n').map_or(0, |end| end + 1);
        let (indent, rest) = (&s[from..at], &s[at..]);
        let Some((line, _)) = rest.split_once('\n') else {
            break;
        };
        let name = line.trim_end().strip_suffix("! {").unwrap_or("");
        let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
        if name.is_empty() || !name.chars().all(word) || !indent.trim().is_empty() {
            continue;
        }
        if let Some(end) = rest.find(&format!("\n{indent}}}\n"))
            && !rest[line.len()..end].lines().any(chooses)
        {
            result[at..at + line.trim_end().len()].fill(b' ');
            result[at + end + 1 + indent.len()] = b' ';
        }
    }
    result
}

/// The scripts in a page of Svelte, Vue or Astro. Everything else in the page
/// is replaced by spaces, so that the scripts keep their places in the file.
fn scripts(s: &str) -> Vec<u8> {
    let mut result: Vec<u8> = s
        .bytes()
        .map(|b| if b == b'\n' { b } else { b' ' })
        .collect();
    // Astro has another script before the page, with `---` above and below.
    let page = s.strip_prefix('\u{feff}').unwrap_or(s);
    if let Some(rest) = page.strip_prefix("---")
        && rest.starts_with(['\n', '\r'])
        && let Some(end) = rest.find("\n---")
    {
        let from = s.len() - rest.len();
        result[from..from + end].copy_from_slice(&rest.as_bytes()[..end]);
    }
    let mut offset = 0;
    while let Some(tag) = s[offset..].find("<script") {
        offset += tag + 7;
        // The end of the tag. Quoted attributes may have a `>` in them.
        let mut quote = None;
        let end = s[offset..].bytes().position(|b| match quote {
            Some(open) => {
                quote = quote.filter(|_| b != open);
                false
            }
            None => {
                quote = Some(b).filter(|b| matches!(b, b'"' | b'\''));
                b == b'>'
            }
        });
        let Some(end) = end else {
            break;
        };
        // `<script src="a.js" />` has no end tag.
        let empty = s[offset..offset + end].ends_with('/');
        offset += end + 1;
        if empty {
            continue;
        }
        let Some(end) = s[offset..].find("</script>") else {
            break;
        };
        let range = offset..offset + end;
        result[range.clone()].copy_from_slice(&s.as_bytes()[range]);
        offset += end + 9;
    }
    result
}

#[cfg(test)]
pub fn parse(path: &str, s: &str, out: &mut Functions) -> FileStructure {
    parse_after(path, s, out, &mut None, false)
}

/// Reads the file at `path` with the text `s` and adds its functions to
/// `functions`. If `before` holds an earlier version of the file, only what
/// changed since is parsed. If `more` versions follow, this one is left in
/// `before` for the next.
pub fn parse_after(
    path: &str,
    s: &str,
    functions: &mut Functions,
    before: &mut Option<again::Before>,
    more: bool,
) -> FileStructure {
    // A file that is nested very deeply is read a second time from the
    // beginning, so nothing may be left over from the first.
    let (mut found, file) = climb::roomy(|| {
        let mut found = Map::new();
        let file = parse_once(path, s, &mut found, before, more);
        (found, file)
    });
    functions.append(&mut found);
    file
}

fn parse_once(
    path: &str,
    s: &str,
    functions: &mut Functions,
    before: &mut Option<again::Before>,
    more: bool,
) -> FileStructure {
    let mut file = FileStructure::default();
    if crate::packages::folder(path).is_some() {
        file.manifest = crate::packages::Manifest::read(s);
        return file;
    }
    let mut parser = Parser::new();
    let grammar = languages::grammar(path, s);
    parser.set_language(&grammar).unwrap();
    crate::terms::read(&grammar, &TELLING);
    let script;
    let input = if [".svelte", ".vue", ".astro"]
        .iter()
        .any(|end| path.ends_with(end))
    {
        script = scripts(s);
        script.as_slice()
    } else if languages::tongue(path) == Some(Tongue::C) {
        script = crate::c::unmarked(s);
        script.as_slice()
    } else if path.ends_with(".rs") {
        script = unwrapped(s);
        script.as_slice()
    } else if path.ends_with(".kt") || path.ends_with(".kts") {
        script = crate::kotlin::known(s);
        script.as_slice()
    } else {
        s.as_bytes()
    };
    // The file itself is the first function. It has the calls and the uses of
    // names at the top level, outside every declaration, and files that import
    // this one depend on it. No call can mean it by accident, since its name
    // has a dot in it.
    let name = path.rsplit('/').next().unwrap_or(path);
    let top = format!("{path}::{name}");
    functions.insert(top.clone(), Draft::new(path, name, 1, "", [1, 0, 1], 0));
    file.outline.push(json!({"name": name, "kind": "file", "line": 1, "column": 1, "end": s.lines().count().max(1), "key": top}));
    let tongue = languages::tongue(path).unwrap_or(Tongue::Script);
    if let Some(tree) = again::parse(&mut parser, input, before, more) {
        let root = tree.root_node();
        if matches!(tongue, Tongue::Rust | Tongue::Script) {
            let place = Place {
                owner: &top,
                parent: None,
            };
            Reader {
                s,
                path,
                tongue,
                functions,
                file: &mut file,
                blanket: HashSet::default(),
            }
            .visit(root, None, place, &mut tree.walk());
        } else {
            crate::walk::read(path, s, root, &top, functions, &mut file);
        }
    } else {
        // The page tells why nothing is declared in it.
        file.outline[0]["astray"] = true.into();
    }
    file.refs.settle();
    if tongue == Tongue::Rust {
        file.root_imports();
    }
    file.heritage.through = members::settle(path, tongue, functions, &file);
    file.fields = members::known_elsewhere(tongue, &mut file.typing);
    file.declared = file.outline.iter().map(references::declared).collect();
    file
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::{Files, linked};

    #[test]
    fn repeated_calls_and_unicode_offsets() {
        for (file, source) in [
            (
                "a.ts",
                "export function a(){ /*한😀*/ b(); b(); }\nfunction b(){}",
            ),
            ("a.rs", "pub fn a(){ /*한😀*/ crate::b(); b(); }\nfn b(){}"),
        ] {
            let mut map = Map::new();
            let files = Files::from([(file.to_owned(), parse(file, source, &mut map).into())]);
            let e = linked(&map, &files);
            assert_eq!(e.len(), 1);
            assert_eq!(e[0].2.len(), 2);
            let body = map[&e[0].0].shown["body"].as_str().unwrap();
            for loc in &e[0].2 {
                assert_eq!(loc[0], 1);
                assert_eq!(source.encode_utf16().nth(loc[2] - 1), Some(98));
                assert_eq!(body.encode_utf16().nth(loc[1]), Some(98));
            }
            assert_eq!(map[&e[0].1].shown["declaration"][0], 2);
        }
    }

    #[test]
    fn calls_in_arguments_come_first_and_recursion_is_kept() {
        for (file, source) in [
            (
                "a.ts",
                "function a(){ if(ok) wrap(b()); queueMicrotask(()=>a()); } function b(){} function wrap(x:number){}",
            ),
            (
                "a.rs",
                "fn a(){ if ok { wrap(b::<u8>()); } queue(||a()); } fn b<T>(){} fn wrap(x:u8){}",
            ),
        ] {
            let mut map = Map::new();
            let files = Files::from([(file.to_owned(), parse(file, source, &mut map).into())]);
            let e = linked(&map, &files);
            let site = |name: &str| &e.iter().find(|(_, k, _)| k.ends_with(name)).unwrap().2[0];
            assert!(site("::b")[3] < site("::wrap")[3]);
        }
    }

    #[test]
    fn outline_keeps_declarations_out_of_call_graph() {
        for (file, source, expected) in [
            (
                "f.ts",
                "interface Shape { size: number }\nclass Cube { grow() { const step = 1; } }\nconst unit = 1;\nconst build = () => new Cube()",
                vec!["Shape", "size", "Cube", "grow", "step", "unit", "build"],
            ),
            (
                "f.rs",
                "struct Cube { size: usize }\nimpl Cube { fn grow(&self) { let step = 1; } }\nconst UNIT: usize=1;",
                vec!["Cube", "size", "Cube", "grow", "step", "UNIT"],
            ),
        ] {
            let mut nodes = Map::new();
            let all = parse(file, source, &mut nodes).outline;
            // The file itself comes first and has a key as functions have.
            assert_eq!(all[0]["name"], file);
            assert_eq!(all[0]["kind"], "file");
            let items = &all[1..];
            assert_eq!(
                items
                    .iter()
                    .map(|x| x["name"].as_str().unwrap())
                    .collect::<Vec<_>>(),
                expected
            );
            assert_eq!(
                all.iter().filter(|x| x.get("key").is_some()).count(),
                nodes.len()
            );
            assert!(nodes.contains_key(&format!("{file}::grow")));
            assert_eq!(items[1]["parent"], 1);
            assert_eq!(items[3]["parent"], 3);
            assert_eq!(items[4]["parent"], 4);
            assert!(items[5]["parent"].is_null());
        }
    }

    #[test]
    fn outline_uses_utf16_columns_for_same_line_declarations() {
        let source = "const emoji = '😀', second = 2; function run() {}";
        let items = parse("a.ts", source, &mut Map::new()).outline;
        assert_eq!(items.len(), 4);
        // Of a statement with two declarations each is shown alone.
        assert_ne!(items[1]["span"], items[2]["span"]);
        for (item, name) in items[1..].iter().zip(["emoji", "second", "run"]) {
            assert_eq!(
                item["column"],
                source[..source.find(name).unwrap()].encode_utf16().count() + 1
            );
        }
    }

    #[test]
    fn signature_ends_at_the_parser_body() {
        for (file, source, expected) in [
            (
                "a.ts",
                "function read(\n  {x}: {x: number}\n): {v: number} { return {v:x}; }",
                json!([1, 3, 16]),
            ),
            (
                "a.tsx",
                "const f = (x: string) => x.trim();",
                json!([1, 1, 25]),
            ),
            ("a.rs", "pub fn f(x: i32) -> i32 { x }", json!([1, 1, 25])),
        ] {
            let items = parse(file, source, &mut Map::new()).outline;
            assert_eq!(items[1]["signature"], expected, "{source}");
        }
    }

    #[test]
    fn functions_of_one_name_on_one_line_are_each_kept() {
        let mut nodes = Map::new();
        let source = "function v(){}\nclass A { get v(){ return a(); } set v(x){ b(); } }";
        let outline = parse("a.ts", source, &mut nodes).outline;
        assert_eq!(nodes.len(), 4);
        for item in outline.iter().filter(|item| item["name"] == "v") {
            let node = &nodes[item["key"].as_str().unwrap()];
            assert_eq!(node.shown["declaration"][2], item["column"]);
        }
    }

    // A test runs on a small stack, so this fails if such a file is not moved to
    // a thread with a larger one.
    #[test]
    fn files_that_go_down_far_are_read() {
        let deep = 5_000;
        for (path, open, close) in [
            ("a.ts", "const x = ", ""),
            ("a.py", "x = ", ""),
            ("A.java", "class A { int x = ", "; }"),
        ] {
            let (left, right) = ("(\n".repeat(deep), ")\n".repeat(deep));
            let source = format!("{open}{left}turn(){right}{close}");
            let mut nodes = Map::new();
            parse(path, &source, &mut nodes);
            let calls = &nodes[&format!("{path}::{path}")].calls;
            // TypeScript would have to import `turn`, so there the call is known
            // to mean no function of the project and is not kept.
            let expected = usize::from(path != "a.ts");
            assert_eq!(calls.len(), expected, "{path}");
        }
    }

    // Here a small stack would overflow before anything is known of the depth.
    #[test]
    fn lists_and_calls_of_rust_that_go_down_far_are_read() {
        let deep = 5_000;
        for (open, middle, close) in [
            ("use ", "a::{\n", "};"),
            ("fn run() { let x = ", "Arc::new(\n", "); }"),
        ] {
            let end = &close[..1];
            let (left, right) = (middle.repeat(deep), format!("{end}\n").repeat(deep - 1));
            let source = format!("{open}{left}b\n{right}{close}\nfn last() {{}}");
            let mut nodes = Map::new();
            parse("a.rs", &source, &mut nodes);
            assert!(nodes.contains_key("a.rs::last"), "{open}");
        }
    }

    // The parser of Kotlin would never come back from these.
    #[test]
    fn a_text_may_break_off_at_an_annotation() {
        for end in ["@", "@A", "@A(\"b c\")", "@A(b\n", "@A(b c", "@A @B"] {
            let mut nodes = Map::new();
            parse("a.kt", &format!("fun run() {{}}\n{end}"), &mut nodes);
            assert!(nodes.contains_key("a.kt::run"), "{end}");
        }
        let whole = "fun run() {}\n@Test fun open(a: A) = run()";
        assert_eq!(crate::kotlin::known(whole), whole.as_bytes());
    }

    #[test]
    fn a_text_that_was_given_up_says_so() {
        let member = "override val a: List<A>\n get() = this@o.b.map { l.get(it) }\n";
        for (text, astray) in [("{a()\na\n$ }\n", true), ("", false)] {
            let text = text.to_owned() + &member.repeat(20);
            let file = parse("a.kt", &text, &mut Map::new());
            assert_eq!(file.outline[0]["astray"] == true, astray);
        }
    }

    #[test]
    fn scripts_are_found_in_pages_as_they_are_written() {
        for (path, source) in [
            ("a.astro", "---\r\nfunction run(){}\r\n---\r\n<p>a</p>"),
            ("b.astro", "\u{feff}---\nfunction run(){}\n---\n<p>a</p>"),
            (
                "c.astro",
                "<script src=\"a.js\" />\n<p>it's</p>\n<script>function run(){}</script>",
            ),
            (
                "d.svelte",
                "<script generics=\"T extends A<B>\">function run(){}</script>",
            ),
        ] {
            let mut nodes = Map::new();
            parse(path, source, &mut nodes);
            assert_eq!(
                nodes[&format!("{path}::run")].shown["body"],
                "function run(){}"
            );
        }
    }

    #[test]
    fn svelte_script_preserves_source_locations() {
        let mut nodes = Map::new();
        parse(
            "View.svelte",
            "<!-- 한글 -->\n<script>\nfunction run(){ go(); }\n</script>\n<div>function fake(){}</div>",
            &mut nodes,
        );
        assert_eq!(nodes.len(), 2);
        let f = &nodes["View.svelte::run"].shown;
        assert_eq!(f["line"], 3);
        assert_eq!(f["body"], "function run(){ go(); }");
    }
}

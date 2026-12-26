//! The names a file declares, the names it uses, and the links from the
//! declaration that uses a name to the one that the name means. A name that
//! means something local where it is used is linked to nothing.

use crate::link::{Files, Line};
use crate::members;
use crate::parse::{FileStructure, column, function, span, text};
use crate::quick::{HashMap, HashSet};
use crate::terms::Terms;
use crate::{climb, modules};
use serde_json::{Value, json};
use std::collections::BTreeMap as Map;
use std::ops::Range;
use tree_sitter::Node;

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct References {
    /// The declarations of each name that the rest of the file and the files
    /// that import it can use, by their indices in the outline.
    names: HashMap<String, Vec<usize>>,
    /// The types without a key that are declared within others. A name that means
    /// one of them is linked to nothing, and to no type of another file either.
    nested: HashSet<String>,
    /// The types that other files know by the type around them, `Outer.Inner`.
    held: HashSet<String>,
    /// The types that no other file can use, since they are private.
    private: HashSet<String>,
    /// The classes of C# of which other files may declare further parts.
    parts: HashSet<String>,
    /// Every use of a name, in the order of the file, until all of it is read.
    #[serde(skip)]
    uses: Vec<Use>,
    /// Over which bytes a name means something local.
    #[serde(skip)]
    shadows: HashMap<String, Vec<Range<usize>>>,
    /// Those of the `shadows` where the local thing is a function written out
    /// there or one that is imported there. A call by that name is still a call
    /// to a function that is known.
    #[serde(skip)]
    called: HashMap<String, Vec<Range<usize>>>,
    /// The functions that can be called by their name alone only from within
    /// some bytes of the file, with those bytes and their keys.
    #[serde(skip)]
    inner: HashMap<String, Vec<(Range<usize>, String)>>,
    /// The uses that are left once all of the file is read and those of local
    /// names are taken out.
    used: Vec<Used>,
    /// What is exported under another name than it is declared by, and that
    /// name, until all of the file is read and it is known what they are. What
    /// is exported as the file itself has the name `default`.
    #[serde(skip)]
    exported: Vec<(String, String)>,
    /// The modules of Rust that are written out in the file, `mod name { ... }`.
    #[serde(skip)]
    modules: HashSet<String>,
}

/// One use of a name. The line and column are worked out while the source is
/// at hand, so that linking files needs no source.
pub struct Use {
    /// The declaration the name is used in, by its index in the outline.
    index: usize,
    name: String,
    /// The byte in the file.
    offset: usize,
    /// Whether the name is used as a type.
    ty: bool,
    line: usize,
    column: usize,
    /// The module or type written before the name in Rust: `other` in
    /// `other::LIMIT`.
    within: Option<String>,
}

impl Use {
    pub fn new(index: usize, name: &str, at: Node, ty: bool, s: &str) -> Self {
        Use {
            index,
            name: name.to_owned(),
            offset: at.start_byte(),
            ty,
            line: at.start_position().row + 1,
            column: column(s, at.start_byte()) + 1,
            within: None,
        }
    }
}

/// All uses of one name in a file, where it is not local.
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Used {
    name: String,
    /// Whether the name is used as a type.
    ty: bool,
    /// The length of the name as the page counts it.
    width: u32,
    /// Of each use: its number among all uses of the file, the index of the
    /// declaration it is in, its line and its column.
    places: Vec<[u32; 4]>,
}

impl References {
    /// Adds a declaration that the rest of the file, and the files that import
    /// it, can use by this name.
    pub fn declare(&mut self, name: &str, index: usize) {
        self.names.entry(name.to_owned()).or_default().push(index);
    }

    /// Notes that a type of this name is declared within another.
    pub fn nest(&mut self, name: &str) {
        self.nested.insert(name.to_owned());
    }

    /// Notes that other files know the type of this name by the one around it.
    pub fn hold(&mut self, name: &str) {
        self.held.insert(name.to_owned());
    }

    /// Notes that no other file can use the type of this name.
    pub fn keep(&mut self, name: &str) {
        self.private.insert(name.to_owned());
    }

    /// Notes that other files may declare further parts of the class of this name.
    pub fn part(&mut self, name: &str) {
        self.parts.insert(name.to_owned());
    }

    /// Notes that the file exports what is called `name` in it as `alias`.
    pub fn export_as(&mut self, name: &str, alias: &str) {
        self.exported.push((name.to_owned(), alias.to_owned()));
    }

    /// Finishes the names once the whole file is read: what is exported under
    /// another name is found by that too, and uses of local names go.
    pub fn settle(&mut self) {
        for (name, alias) in std::mem::take(&mut self.exported) {
            if let Some(found) = self.names.get(&name).cloned() {
                self.names.entry(alias).or_insert(found);
            }
        }
        // Most names are used many times and mean the same thing each time, so
        // the uses are gathered by name and linked together.
        let mut known = HashMap::<(String, bool), usize>::default();
        // `other::LIMIT` is not the `LIMIT` that this file knows, unless `other`
        // is a module in this file.
        let elsewhere = |found: &Use| {
            let within = found.within.as_ref();
            within.is_some_and(|within| !self.modules.contains(within))
        };
        for (number, found) in std::mem::take(&mut self.uses).into_iter().enumerate() {
            let first = found.name.split('.').next().unwrap();
            // Within a function that has its own `run`, `run` is not the one that
            // the rest of the file knows.
            let inner = found.within.is_none() && self.enclosed(first, found.offset).is_some();
            if inner || self.hidden(first, found.offset) || elsewhere(&found) {
                continue;
            }
            let place = [number, found.index, found.line, found.column].map(|n| n as u32);
            let next = self.used.len();
            let at = *known
                .entry((found.name, found.ty))
                .or_insert_with_key(|(name, ty)| {
                    self.used.push(Used {
                        name: name.clone(),
                        ty: *ty,
                        width: name.encode_utf16().count() as u32,
                        places: Vec::new(),
                    });
                    next
                });
            self.used[at].places.push(place);
        }
        for used in &mut self.used {
            used.places.shrink_to_fit();
        }
    }

    /// Lets go of what only the reading of the file needs, which is not kept from
    /// one run to the next either.
    pub fn shed(&mut self) {
        self.shadows = HashMap::default();
        self.called = HashMap::default();
        self.inner = HashMap::default();
        self.modules = HashSet::default();
    }

    /// Adds the use of a name.
    pub fn used(&mut self, found: Use) {
        self.uses.push(found);
    }

    /// Notes that a name means something local over these bytes.
    pub fn hide(&mut self, name: &str, range: Range<usize>) {
        self.shadows.entry(name.to_owned()).or_default().push(range);
    }

    /// Whether a name means something local at this byte, as far as the file
    /// has been read.
    pub fn hidden(&self, name: &str, offset: usize) -> bool {
        nearest(&self.shadows, name, offset).is_some()
    }

    /// Notes that a call of `name` alone within these bytes means the function
    /// with this key.
    pub fn enclose(&mut self, name: &str, range: Range<usize>, key: &str) {
        let all = self.inner.entry(name.to_owned()).or_default();
        all.push((range, key.to_owned()));
    }

    /// The key of the function that a call of `name` alone at this byte means,
    /// if it is one that can only be called from around there.
    pub fn enclosed(&self, name: &str, offset: usize) -> Option<&str> {
        let around = self.inner.get(name)?.iter();
        around
            .filter(|(range, _)| range.contains(&offset))
            .min_by_key(|(range, _)| range.len())
            .map(|(_, key)| key.as_str())
    }

    /// Whether a name is bound again at this byte in a scope of less than
    /// `wide` bytes.
    pub fn hidden_within(&self, name: &str, offset: usize, wide: usize) -> bool {
        nearest(&self.shadows, name, offset).is_some_and(|local| local < wide)
    }

    /// Whether a call by this name is a call to an argument or a local
    /// variable, of which it is not known what function it is.
    pub fn masked(&self, name: &str, offset: usize) -> bool {
        let known = nearest(&self.called, name, offset).unwrap_or(usize::MAX);
        self.hidden_within(name, offset, known)
    }

    /// Whether the file declares this name for all of the file.
    pub fn declares(&self, name: &str) -> bool {
        self.names.contains_key(name)
    }

    /// Whether the name of a type means one that is declared in the file itself.
    pub fn has_type(&self, name: &str) -> bool {
        self.declares(name) || self.nested.contains(name)
    }

    /// Whether other files can use what the file declares by this name.
    pub fn shares(&self, name: &str) -> bool {
        self.declares(name) && !self.private.contains(name)
    }

    /// Whether the type of this name is declared within another.
    pub fn is_held(&self, name: &str) -> bool {
        self.held.contains(name)
    }

    /// Whether the file declares only a part of the class of this name.
    pub fn is_part(&self, name: &str) -> bool {
        self.parts.contains(name)
    }

    /// The names that mean something else to other files than in `other`, though
    /// both declare them: private or within another type in one of the two only, or
    /// only there in parts.
    pub fn turned<'a>(&'a self, other: &'a Self) -> impl Iterator<Item = &'a String> {
        self.private
            .symmetric_difference(&other.private)
            .chain(self.parts.symmetric_difference(&other.parts))
            .chain(self.held.symmetric_difference(&other.held))
            .filter(|name| self.declares(name) && other.declares(name))
    }

    /// Whether a module of Rust with this name is written out in the file.
    pub fn holds(&self, module: &str) -> bool {
        self.modules.contains(module)
    }

    /// The names that the file declares.
    pub fn declared(&self) -> impl Iterator<Item = &String> {
        self.names.keys()
    }

    /// The names that the file uses.
    pub fn names_used(&self) -> impl Iterator<Item = &str> {
        self.used.iter().map(|used| used.name.as_str())
    }

    /// Lets others use a declaration of TypeScript, JavaScript or Rust by its
    /// name, if it is one they can see: one at the top level of a file or of a
    /// module, or a class anywhere. `item` is the declaration in the outline, at
    /// `index`, and is given its key and the part of the file to show for it.
    pub fn register(&mut self, n: Node, s: &str, path: &str, index: usize, item: &mut Value) {
        let kind = item["kind"].as_str().unwrap();
        if n.sort() == "mod_item" && n.part("body").is_some() {
            let name = item["name"].as_str().unwrap();
            self.modules.insert(name.to_owned());
        }
        if kind != "class" && !for_others(kind) {
            return;
        }
        // The statement: `const a = 1, b = 2` holds two declarations.
        let statement = if n.sort() == "variable_declarator" {
            climb::up(n).unwrap()
        } else {
            n
        };
        let above = climb::up(statement);
        let top = above.is_some_and(|above| match above.sort() {
            "program" | "export_statement" | "source_file" | "ambient_declaration" => true,
            // Within `mod name { ... }`.
            "declaration_list" => climb::up(above).is_some_and(|m| m.sort() == "mod_item"),
            _ => false,
        });
        if !top && kind != "class" {
            return;
        }
        let name = item["name"].as_str().unwrap();
        self.declare(name, index);
        if exported_as_default(statement) {
            self.declare("default", index);
        }
        if kind == "function" {
            return;
        }
        if kind != "class" {
            item["symbolKey"] = json!(format!(
                "{path}::{kind} {name}:{}:{}",
                item["line"], item["column"]
            ));
        }
        // Show all of the statement, with `const` and `export`, unless it holds
        // other declarations too. The search ends at the second one, since a
        // script written by a tool may declare thousands in one statement.
        let several = statement
            .named_children(&mut statement.walk())
            .filter(|part| part.sort() == "variable_declarator")
            .nth(1)
            .is_some();
        let shown = if several { n } else { statement };
        let shown = climb::up(shown)
            .filter(|above| above.sort() == "export_statement")
            .unwrap_or(shown);
        item["span"] = span(shown, s);
    }
}

/// Whether others can use a declaration of this kind by its name where it is at the
/// top level. A class they can use anywhere.
pub fn for_others(kind: &str) -> bool {
    matches!(
        kind,
        "value" | "struct" | "interface" | "trait" | "enum" | "type" | "macro" | "function"
    )
}

/// How many bytes the narrowest of the scopes has that `all` gives for a name
/// around this byte.
fn nearest(all: &HashMap<String, Vec<Range<usize>>>, name: &str, offset: usize) -> Option<usize> {
    let around = all.get(name)?.iter().filter(|at| at.contains(&offset));
    around.map(|at| at.len()).min()
}

/// Whether a declaration of TypeScript or JavaScript stands in an
/// `export default`.
pub fn exported_as_default(declaration: Node) -> bool {
    climb::up(declaration).is_some_and(|above| {
        above.sort() == "export_statement"
            && above
                .children(&mut above.walk())
                .any(|part| part.sort() == "default")
    })
}

/// Looks at a node of TypeScript, JavaScript or Rust that may be a name, and
/// notes what it is there: something local that is bound, or the use of a name.
/// `n` stands directly in `above`, and `parent` is the declaration around it.
pub fn observe(
    file: &mut FileStructure,
    n: Node,
    kind: &str,
    above: Node,
    s: &str,
    parent: Option<usize>,
) {
    if !matches!(
        kind,
        "identifier"
            | "type_identifier"
            | "shorthand_property_identifier"
            | "shorthand_property_identifier_pattern"
            | "shorthand_field_identifier"
            | "member_expression"
            | "nested_type_identifier"
    ) {
        return;
    }
    let name = text(n, s);
    // An expression with members is taken as one name, `util.Limit`, unless it
    // is so long that it cannot be one.
    if matches!(kind, "member_expression" | "nested_type_identifier")
        && (name.len() > 160 || !name.contains('.'))
    {
        return;
    }
    let declared = matches!(
        above.sort(),
        "variable_declarator"
            | "let_declaration"
            | "parameter"
            | "required_parameter"
            | "optional_parameter"
            | "arrow_function"
            | "catch_clause"
            | "type_parameter"
    ) && ["name", "pattern", "parameter"]
        .iter()
        .any(|field| above.part(field) == Some(n));
    if declared
        || matches!(
            kind,
            "shorthand_property_identifier_pattern" | "shorthand_field_identifier"
        )
        || (kind == "identifier" && taken(n, above, name))
    {
        let bound = scope(above, s);
        if declared {
            // What is declared at the top level is known in all of the file.
            let range = bound
                .as_ref()
                .map_or(0..s.len(), |(range, _)| range.clone());
            if members::object(above) {
                file.typing.object(name, range);
            } else if above.part("pattern").or(above.part("name")) == Some(n)
                && let Some(ty) = members::written(above, s)
            {
                file.typing.local(name, range, ty);
            }
        }
        let Some((range, called)) = bound else {
            return;
        };
        file.refs.hide(name, range.clone());
        if called {
            let all = file.refs.called.entry(name.into()).or_default();
            all.push(range);
        }
        return;
    }
    if names_something_else(n, above)
        || member_in_macro(n, above, s)
        || word_of_attribute(n, above, s)
    {
        return;
    }
    let ty = kind == "type_identifier" || kind == "nested_type_identifier";
    let index = keyed(&file.outline, parent);
    file.refs.used(Use {
        within: within(n, above, s),
        ..Use::new(index, name, n, ty, s)
    });
}

/// Whether `n` is the name of a member within what a macro of Rust is given, as
/// in `assert!(queue.peek())`. The grammar takes that apart into single words,
/// so only the dot before the name tells it from a name that stands alone.
fn member_in_macro(n: Node, above: Node, s: &str) -> bool {
    let before = s[..n.start_byte()].trim_end();
    above.sort() == "token_tree" && before.ends_with('.') && !before.ends_with("..")
}

/// Whether `n` is a word that an attribute of Rust gives a meaning of its own, as
/// `test` in `#[cfg(test)]` and `cfg!(test)`, and not the function `test`. What
/// is written with a capital, by a path or after `=` is a name.
fn word_of_attribute(n: Node, above: Node, s: &str) -> bool {
    let before = s[..n.start_byte()].trim_end();
    if !matches!(above.sort(), "attribute" | "token_tree")
        || text(n, s).starts_with(|c: char| c.is_uppercase())
        || before.ends_with(['=', ':'])
    {
        return false;
    }
    let mut around = above;
    while around.sort() == "token_tree" {
        // An attribute within what a macro is given.
        if text(around, s).starts_with('[') && s[..around.start_byte()].ends_with('#') {
            break;
        }
        let Some(next) = climb::up(around) else {
            return false;
        };
        around = next;
    }
    let whole = text(around, s).trim_start_matches('[');
    match around.sort() {
        "macro_invocation" => whole.starts_with("cfg!"),
        sort => matches!(sort, "attribute" | "token_tree"),
    }
}

/// The last name of the path before `n` in Rust: `b` in `a::b::LIMIT`. Nothing
/// after `self`, `super` or `crate`, which may stand for this very file.
fn within(n: Node, above: Node, s: &str) -> Option<String> {
    if !matches!(above.sort(), "scoped_identifier" | "scoped_type_identifier")
        || above.part("name") != Some(n)
    {
        return None;
    }
    let path = above.part("path")?;
    let last = path.part("name").unwrap_or(path);
    let keyword = matches!(last.sort(), "self" | "super" | "crate");
    (!keyword).then(|| text(last, s).to_owned())
}

/// The nearest declaration with a key, from `parent` outwards. Where there is
/// none, that is the file itself, the first in the outline.
fn keyed(outline: &[Value], mut parent: Option<usize>) -> usize {
    while let Some(at) = parent {
        let item = &outline[at];
        if key(item).is_some() {
            return at;
        }
        parent = item["parent"].as_u64().map(|at| at as usize);
    }
    0
}

/// Over which bytes a name holds that is bound directly in `above`, and whether
/// it is bound to a function that is known. Nothing for a name at the top level
/// of a file, which is not local.
pub fn scope(above: Node, s: &str) -> Option<(Range<usize>, bool)> {
    let mut scope = above;
    // Rust binds a name only after the value it is set to: `let text = text(n)`
    // calls the function `text`.
    let mut from = 0;
    let mut called = false;
    loop {
        match scope.sort() {
            "statement_block"
            | "block"
            | "function_declaration"
            | "function_item"
            | "method_definition"
            | "arrow_function"
            | "function_expression"
            | "generator_function"
            | "generator_function_declaration"
            | "closure_expression"
            | "match_arm"
            | "if_expression"
            | "while_expression"
            | "for_in_statement"
            | "catch_clause" => break,
            "for_expression" => {
                from = scope.part("body").map_or(0, |body| body.start_byte());
                break;
            }
            "let_declaration" | "let_condition" => from = scope.end_byte(),
            "variable_declarator" => {
                called = scope
                    .part("value")
                    .is_some_and(|value| function(value) || modules::brought(value, s).is_some());
            }
            _ => (),
        }
        scope = climb::up(scope)?;
    }
    Some((scope.start_byte().max(from)..scope.end_byte(), called))
}

/// Whether the identifier `n` is bound by the pattern `above` it stands in, as
/// in `const { a: b } = x`, `[a, b]`, `...rest`, `Some(a)`, `|a, b|`, or by a
/// loop.
fn taken(n: Node, above: Node, name: &str) -> bool {
    match above.sort() {
        "pair_pattern" => above.part("value") == Some(n),
        "array_pattern" | "rest_pattern" => true,
        // A default: `const { a: b = 1 } = x`.
        "assignment_pattern" => above.part("left") == Some(n) && !assigned(above),
        "for_in_statement" => above.part("left") == Some(n) && above.part("kind").is_some(),
        // In Rust a name with a capital in a pattern is a constant or a type.
        _ if name.starts_with(|c: char| c.is_uppercase()) => false,
        "closure_parameters" | "tuple_pattern" | "slice_pattern" | "reference_pattern"
        | "ref_pattern" | "mut_pattern" | "captured_pattern" | "or_pattern" => true,
        "tuple_struct_pattern" => above.part("type") != Some(n),
        "match_pattern" => above.part("condition") != Some(n),
        "field_pattern" | "for_expression" | "let_condition" => above.part("pattern") == Some(n),
        _ => false,
    }
}

/// Whether a pattern only assigns to names that are declared elsewhere, as in
/// `[a = 1] = x`.
fn assigned(mut pattern: Node) -> bool {
    while let Some(above) = climb::up(pattern) {
        match above.sort() {
            "array_pattern" | "object_pattern" | "pair_pattern" | "assignment_pattern"
            | "rest_pattern" => pattern = above,
            "assignment_expression" => return true,
            "for_in_statement" => return above.part("kind").is_none(),
            _ => return false,
        }
    }
    false
}

/// Whether the name `n` is no use of what it names: the name of a declaration
/// or of an argument, or a name that is linked as an import or a base class.
fn names_something_else(n: Node, above: Node) -> bool {
    match above.sort() {
        "extends_clause" | "import_specifier" | "namespace_import" | "use_declaration" => true,
        "struct_expression"
        | "scoped_identifier"
        | "scoped_type_identifier"
        // `<View />` uses View as much as `View()` does.
        | "jsx_opening_element"
        | "jsx_self_closing_element" => false,
        _ => above.part("name") == Some(n),
    }
}

/// The key that links to a declaration go to, if it has one.
pub fn key(item: &Value) -> Option<&str> {
    ["symbolKey", "classKey", "key"]
        .iter()
        .find_map(|k| item[*k].as_str())
}

/// What is needed of a declaration to tell whether a name means it: `t` for a
/// type, `v` for a value or `e` for what may be used as either, and its key.
#[derive(Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Declared(char, Option<String>);
impl Declared {
    pub fn key(&self) -> Option<&str> {
        self.1.as_deref()
    }
}

pub fn declared(item: &Value) -> Declared {
    let kind = match item["kind"].as_str().unwrap() {
        "type" | "interface" | "trait" => 't',
        "function" | "value" | "macro" => 'v',
        _ => 'e',
    };
    Declared(kind, key(item).map(str::to_owned))
}

/// The names that do not mean the same declarations in two versions of a file.
pub fn renamed<'a>(
    old: &'a FileStructure,
    new: &'a FileStructure,
) -> impl Iterator<Item = &'a String> {
    fn meant<'a>(file: &'a FileStructure, name: &str) -> impl Iterator<Item = &'a Declared> {
        let all = file.refs.names.get(name).into_iter().flatten();
        all.map(|&at| &file.declared[at])
    }
    let gone = |name: &&String| !new.refs.names.contains_key(*name);
    new.refs
        .names
        .keys()
        .chain(old.refs.names.keys().filter(gone))
        .filter(|name| !meant(old, name).eq(meant(new, name)))
}

/// A link from one key to another, and each place where the name stands: its
/// line, its column and its length.
pub type Named<'a> = Line<'a, [u32; 3]>;

/// All links by name between the files. Pairs that `calls` or `inheritance`
/// link already are left out.
pub fn edges<'a, K: AsRef<str>, T>(
    files: &'a Files,
    calls: &[(K, K, T)],
    inheritance: &[Named],
) -> Vec<Named<'a>> {
    let known: HashSet<_> = calls
        .iter()
        .map(|(a, b, _)| (a.as_ref(), b.as_ref()))
        .chain(inheritance.iter().map(|(a, b, _)| (*a, *b)))
        .collect();
    // Links start from the declarations of one file, so the files can be done at
    // the same time and no pair is found twice.
    let all: Vec<&String> = files.keys().collect();
    let found = crate::workers::each(all.len(), |at| of(files, all[at], &known));
    let mut pairs: Vec<Named> = found.into_iter().flatten().collect();
    pairs.sort_by(|x, y| (x.0, x.1).cmp(&(y.0, y.1)));
    pairs
}

/// The links by name that start in one file. `known` are the pairs that are
/// linked already, as calls or as inheritance. Those that start in this file are
/// enough.
pub fn of<'a>(files: &'a Files, path: &'a str, known: &HashSet<(&str, &str)>) -> Vec<Named<'a>> {
    let file = &files[path];
    let scope = modules::Scope::new(files, path);
    let by_name = crate::named::by_name(crate::languages::tongue(path));
    // Each place with its number among the uses of the file, to sort by.
    let mut pairs = Map::<_, Vec<(u32, [u32; 3])>>::new();
    for used in &file.refs.used {
        let Some(target) = target(&scope, used, by_name) else {
            continue;
        };
        for &[number, index, line, column] in &used.places {
            let source = file.declared[index as usize].1.as_deref().unwrap();
            if target != source && !known.contains(&(source, target)) {
                let sites = pairs.entry((source, target)).or_default();
                sites.push((number, [line, column, used.width]));
            }
        }
    }
    let mut pairs: Map<_, Vec<[u32; 3]>> = pairs
        .into_iter()
        .map(|(ends, mut sites)| {
            sites.sort_unstable_by_key(|(number, _)| *number);
            // By reference, since `into_iter` would keep the longer list.
            (ends, sites.iter().map(|(_, site)| *site).collect())
        })
        .collect();
    // A file depends on the files it imports, whatever it does with them. That
    // is a link from the file itself to the other file itself.
    if let Some(source) = file.declared.first().and_then(|item| item.1.as_deref()) {
        for (module, site) in &file.heritage.brought {
            let Some(target) = scope
                .found(module)
                .and_then(|found| found.declared.first())
                .and_then(|item| item.1.as_deref())
            else {
                continue;
            };
            if target != source {
                pairs
                    .entry((source, target))
                    .or_default()
                    .push(site.map(|n| n as u32));
            }
        }
    }
    pairs
        .into_iter()
        .map(|((source, target), sites)| (source, target, sites))
        .collect()
}

/// The key of the one declaration that a name used in a file means. `by_name`
/// says that the language finds types by name alone, where the first of several
/// is taken: they are the parts of one class, or a class and its companion.
fn target<'a>(scope: &modules::Scope<'a>, used: &Used, by_name: bool) -> Option<&'a str> {
    let (homes, name) = scope.binding(&used.name)?;
    let mut choices = homes
        .iter()
        .flat_map(|home| {
            let indices = home.refs.names.get(name).into_iter().flatten();
            indices.map(|&index| &home.declared[index])
        })
        .filter(|item| match item.0 {
            _ if by_name => true,
            't' => used.ty,
            'v' => !used.ty,
            _ => true,
        });
    let item = choices.next()?;
    if !by_name && choices.next().is_some() {
        return None;
    }
    item.1.as_deref()
}

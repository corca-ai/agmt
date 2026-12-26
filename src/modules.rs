//! What a file imports, and where that is found: the paths a module may be at,
//! the file that declares what a name means, the files that one file can see,
//! and, by way of these, which class extends which.
//!
//! A module is named as the language names it, `./a`, `crate::a` or `a.b`, and
//! is `brought` by every file that names it in an import.

use crate::climb;
use crate::languages::{Candidate, Tongue, tongue, under};
use crate::link::Files;
use crate::named;
use crate::packages;
use crate::parse::{FileStructure, location, text, unquoted};
use crate::quick::{HashMap, HashSet};
use crate::references::{Named, exported_as_default, renamed};
use crate::terms::Terms;
use serde_json::{Value, json};
use std::collections::{BTreeMap as Map, BTreeSet};
use std::ops::Bound::{Included, Unbounded};
use tree_sitter::Node;

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct Heritage {
    /// What each imported name means: a module and the name it has there. In
    /// place of that name, `*` stands for the module as a whole, `default` for
    /// what it exports by default, and `=` for a module that `require` gave,
    /// which may be used as either.
    pub imports: Map<String, (String, String)>,
    /// The keys of the classes by each name.
    classes: Map<String, Vec<String>>,
    /// Each class that extends another: its key, the other as it is written,
    /// and where that stands.
    bases: Vec<(String, String, [usize; 3])>,
    /// Every module that is imported, whether it is used or not, with the line,
    /// the column and the length of its name.
    pub brought: Vec<(String, [usize; 3])>,
    /// The modules in crates of Rust that the file calls into, beginning with the
    /// name of the crate.
    pub through: Vec<String>,
    /// The package the file is in, in the languages of `named`, and the name of
    /// the package in Go.
    pub package: String,
    /// The packages of which the file imports all names, `import a.b.*`.
    pub open: Vec<String>,
    /// The functions that the file calls by their name alone without importing
    /// them, in the languages in which a package has functions (`named`).
    pub called: BTreeSet<String>,
    /// The types of Go that embed one of another package, `struct { http.Header }`,
    /// each with the path of that package.
    pub embedding: BTreeSet<(String, String)>,
}

/// Where a name stands: its line, its column and its length.
fn site(name: Node, s: &str) -> [usize; 3] {
    let [line, _, column] = location(name, s, name.start_byte());
    [line, column, text(name, s).encode_utf16().count()]
}

impl Heritage {
    /// Writes every import that begins with one of these names of modules from
    /// where that module is. Those of a module with no place go.
    pub fn root(&mut self, roots: &Map<String, Option<String>>) {
        let rooted = |module: &mut String| {
            let (first, rest) = module.split_at(module.find("::").unwrap_or(module.len()));
            match roots.get(first) {
                Some(Some(root)) => *module = format!("{root}{rest}"),
                Some(None) => return false,
                None => (),
            }
            true
        };
        self.imports.retain(|_, (module, _)| rooted(module));
        self.brought.retain_mut(|(module, _)| rooted(module));
    }
    /// Adds a class by the name the file has for it.
    pub fn declare(&mut self, name: &str, key: &str) {
        self.classes
            .entry(name.to_owned())
            .or_default()
            .push(key.to_owned());
    }
    /// Notes that `alias` means what is called `name` in a module.
    pub fn import_as(&mut self, alias: &str, module: &str, name: &str) {
        self.imports
            .insert(alias.to_owned(), (module.to_owned(), name.to_owned()));
    }
    /// Notes that the file imports a module, which is named at `at`.
    pub fn bring(&mut self, module: &str, at: Node, s: &str) {
        self.brought.push((module.to_owned(), site(at, s)));
    }
    /// Notes that the class with this key extends `base`.
    pub fn extend(&mut self, key: String, base: Node, s: &str) {
        let written = text(base, s).to_owned();
        self.bases.push((key, written, site(base, s)));
    }
    /// The names of what the class with this key extends, as they are declared.
    pub fn extended(&self, key: &str) -> Vec<&str> {
        let bases = self.bases.iter().filter(|(class, _, _)| class == key);
        bases
            .map(|(_, written, _)| {
                let name = crate::members::bare(written);
                match self.imports.get(written).or(self.imports.get(name)) {
                    Some((_, original)) if original != "*" => original,
                    _ => name,
                }
            })
            .collect()
    }
    /// Reads `const a = require("./a")` and `const a = await import("./a")`,
    /// also where names are taken out of them, `const { b } = ...`.
    pub fn require(&mut self, n: Node, s: &str) {
        let (Some(name), Some(value)) = (n.part("name"), n.part("value")) else {
            return;
        };
        let Some((module, member)) = brought(value, s) else {
            return;
        };
        match name.sort() {
            "identifier" => {
                self.import_as(text(name, s), module, member.unwrap_or("="));
            }
            "object_pattern" if member.is_none() => {
                for part in name.named_children(&mut name.walk()) {
                    let (alias, original) = match part.sort() {
                        "shorthand_property_identifier_pattern" => (part, part),
                        "pair_pattern" => match (part.part("value"), part.part("key")) {
                            (Some(alias), Some(original)) if alias.sort() == "identifier" => {
                                (alias, original)
                            }
                            _ => continue,
                        },
                        _ => continue,
                    };
                    self.import_as(text(alias, s), module, text(original, s));
                }
            }
            _ => (),
        }
    }
    /// Reads what a `use` of Rust names. `prefix` is the path before a list,
    /// `a::` in `a::{b, c}`, and `depth` says how many modules written out in
    /// this file are around it.
    pub fn rust_import(&mut self, n: Node, s: &str, prefix: &str, depth: usize) {
        // Lists may be nested too deeply for a common stack.
        let Some(_step) = climb::down(n, None) else {
            return;
        };
        if n.sort() == "scoped_use_list" {
            let Some(path) = n.part("path") else {
                return;
            };
            if let Some(list) = n.part("list") {
                self.rust_import(list, s, &format!("{prefix}{}::", text(path, s)), depth);
            }
        } else if n.sort() == "use_list" {
            for child in n.named_children(&mut n.walk()) {
                self.rust_import(child, s, prefix, depth)
            }
        } else {
            // `a::b as c`. Any other path has a part of this name too, which is
            // all of it but its end.
            let renamed = n.part("path").filter(|_| n.sort() == "use_as_clause");
            let path = renamed.unwrap_or(n);
            let full = format!("{prefix}{}", text(path, s));
            // `a::b::{self, c}` imports `b` itself.
            let itself = full.strip_suffix("::self");
            let full = itself.unwrap_or(&full);
            let Some((module, name)) = full.rsplit_once("::") else {
                return;
            };
            // What the file itself declares needs no import to be known.
            let (Some(module), Some(full)) = (outside(module, depth), outside(full, depth)) else {
                return;
            };
            let alias = n.part("alias").map(|id| text(id, s)).unwrap_or(name);
            // The last name may be a module itself or something in one.
            if itself.is_none() {
                self.bring(&module, path, s);
            }
            self.bring(&full, path, s);
            self.import_as(alias, &module, name);
        }
    }
    /// Reads an `import` of TypeScript or JavaScript.
    pub fn import(&mut self, n: Node, s: &str) {
        let clause = n
            .named_children(&mut n.walk())
            .find(|n| matches!(n.sort(), "import_clause" | "import_require_clause"));
        // `import a = require("./a")` has the module in its clause.
        let Some(path) = n.part("source").or_else(|| clause?.part("source")) else {
            return;
        };
        let module = unquoted(path, s);
        self.bring(module, path, s);
        let Some(clause) = clause else {
            return;
        };
        let whole = match clause.sort() {
            "import_clause" => "default",
            _ => "=",
        };
        let mut add = |local: Node, name: &str| self.import_as(text(local, s), module, name);
        for part in clause.named_children(&mut clause.walk()) {
            match part.sort() {
                "identifier" => add(part, whole),
                "namespace_import" => {
                    if let Some(id) = part.named_child(0) {
                        add(id, "*")
                    }
                }
                "named_imports" => {
                    for spec in part.named_children(&mut part.walk()) {
                        if let Some(id) = spec.part("name") {
                            add(spec.part("alias").unwrap_or(id), text(id, s));
                        }
                    }
                }
                _ => (),
            }
        }
    }

    /// Adds a class of TypeScript or JavaScript, with what it extends. `item` is
    /// the class in the outline, and is given its key.
    pub fn class(&mut self, n: Node, s: &str, path: &str, item: &mut Value) {
        let name = item["name"].as_str().unwrap();
        let key = format!("{path}::class {name}:{}:{}", item["line"], item["column"]);
        self.declare(name, &key);
        if exported_as_default(n) {
            self.declare("default", &key);
        }
        item["classKey"] = json!(key);
        let Some(heritage) = n
            .named_children(&mut n.walk())
            .find(|c| c.sort() == "class_heritage")
        else {
            return;
        };
        let Some(base) = heritage
            .named_children(&mut heritage.walk())
            .find(|c| c.sort() == "extends_clause")
            .and_then(|c| c.part("value"))
        else {
            return;
        };
        if matches!(base.sort(), "identifier" | "member_expression") {
            self.extend(key, base, s);
        }
    }
}

/// The module that the expression `require("./a")` or `await import("./a")`
/// imports, and the member taken out of it, as in `require("./a").b`.
pub fn brought<'a>(mut value: Node, s: &'a str) -> Option<(&'a str, Option<&'a str>)> {
    let mut member = None;
    if value.sort() == "member_expression"
        && let (Some(object), Some(property)) = (value.part("object"), value.part("property"))
    {
        member = Some(text(property, s));
        value = object;
    }
    // `await import("./a")`, also with a type after it, `as A`.
    while matches!(
        value.sort(),
        "await_expression" | "parenthesized_expression" | "as_expression" | "satisfies_expression"
    ) {
        value = value.named_child(0)?;
    }
    if value.sort() != "call_expression" {
        return None;
    }
    let f = value.part("function")?;
    if f.sort() != "import" && text(f, s) != "require" {
        return None;
    }
    let module = value.part("arguments")?.named_child(0)?;
    (module.sort() == "string").then(|| (unquoted(module, s), member))
}

/// A path of Rust as it would be written at the top of the file, where it is
/// written within `depth` modules that are written out in the file. Nothing
/// where it leads to one of these or to the file itself.
pub fn outside(path: &str, depth: usize) -> Option<String> {
    let up = path.split("::").take_while(|part| *part == "super").count();
    if depth == 0 || (up == 0 && path.split("::").next() != Some("self")) {
        return Some(path.to_owned());
    }
    let left = path.split("::").skip(depth).collect::<Vec<_>>();
    (up > depth).then(|| left.join("::"))
}

/// Whether a path of Rust begins with the name of a crate that is not of the
/// language itself.
pub fn of_crate(module: &str) -> bool {
    let first = module.split("::").next().unwrap_or("");
    let own = ["", "crate", "self", "super", "*"];
    !own.contains(&first) && !crate::members::standard(first)
}

/// The name of the folder of a crate, if this is the path of its `src/lib.rs`.
/// Dashes are read as underscores, as they are in the names of crates.
pub fn crate_folder(path: &str) -> Option<String> {
    let folder = path.strip_suffix("/src/lib.rs")?.rsplit('/').next()?;
    Some(folder.replace('-', "_"))
}

/// What a folder may be called that holds the crate of this name: the same, or
/// the end of it after an underscore, as `grep_searcher` may be in `searcher`.
fn folders(name: &str) -> impl Iterator<Item = &str> {
    let ends = name.match_indices('_').map(|(at, _)| &name[at + 1..]);
    std::iter::once(name).chain(ends.filter(|end| !end.is_empty()))
}

/// The folder of the crate that a path of Rust begins with, and the file of the
/// module that the path leads to. `Cargo.toml` is not read, so a crate is known
/// by its folder. Of several folders that it may be, none is taken.
fn in_crate<'a>(files: &'a Files, module: &str) -> Option<(&'a str, &'a String)> {
    if !of_crate(module) {
        return None;
    }
    let (name, inside) = module.split_once("::").unwrap_or((module, ""));
    let mut found = files.crates(name).peekable();
    let root = if found.peek().is_some() {
        found.next().filter(|_| found.next().is_none())
    } else {
        let mut ends = folders(name).flat_map(|folder| files.crates(folder));
        ends.next().filter(|_| ends.next().is_none())
    }?;
    let folder = root.strip_suffix("src/lib.rs")?;
    let place = inside_crate(inside)
        .iter()
        .find_map(|inside| files.get_key_value(&format!("{folder}src/{inside}")))?;
    Some((folder, place.0))
}

/// The files, from the `src` of a crate, that a module may be.
pub fn inside_crate(module: &str) -> Vec<String> {
    if module.is_empty() {
        return vec!["lib.rs".to_owned()];
    }
    let stem = module.replace("::", "/");
    vec![format!("{stem}.rs"), format!("{stem}/mod.rs")]
}

/// The entries in `sought` that a file of Rust answers to as one of a crate:
/// the name of the folder of the crate, and where the file is from its `src`.
pub fn crate_signs(path: &str) -> Vec<String> {
    if !path.ends_with(".rs") {
        return vec![];
    }
    path.match_indices("/src/")
        .map(|(at, src)| {
            let folder = path[..at].rsplit('/').next().unwrap_or("");
            let folder = folder.replace('-', "_");
            sign(&format!("{folder}/{}", &path[at + src.len()..]))
        })
        .collect()
}

/// The files in which the declaration of a name is to be looked for.
pub enum Homes<'a> {
    One(&'a FileStructure),
    Many(Vec<&'a FileStructure>),
}

impl<'a> Homes<'a> {
    pub fn iter(&self) -> impl Iterator<Item = &'a FileStructure> + '_ {
        let (one, many) = match self {
            Homes::One(file) => (Some(*file), &[][..]),
            Homes::Many(files) => (None, files.as_slice()),
        };
        one.into_iter().chain(many.iter().copied())
    }
}

/// Finds what the names in one file mean. It remembers what it has found, so one
/// is made for each file and used for all its names.
pub struct Scope<'a> {
    files: &'a Files,
    path: &'a str,
    own: &'a FileStructure,
    tongue: Option<Tongue>,
    /// The files whose names this one can use without saying where from: the
    /// rest of a package of Go, or the headers that a C file includes.
    mates: std::cell::OnceCell<Vec<&'a FileStructure>>,
    /// The file that each module was found to be.
    modules: std::cell::RefCell<HashMap<String, Option<&'a FileStructure>>>,
}

impl<'a> Scope<'a> {
    pub fn new(files: &'a Files, path: &'a str) -> Self {
        Scope {
            files,
            path,
            own: &files[path],
            tongue: tongue(path),
            mates: Default::default(),
            modules: Default::default(),
        }
    }

    /// The file that a module is.
    pub fn found(&self, module: &str) -> Option<&'a FileStructure> {
        if let Some(found) = self.modules.borrow().get(module) {
            return *found;
        }
        let found = first(self.files, self.path, module).map(|(_, file)| file);
        self.modules.borrow_mut().insert(module.to_owned(), found);
        found
    }

    fn mates(&self) -> &Vec<&'a FileStructure> {
        self.mates.get_or_init(|| match self.tongue {
            Some(Tongue::Go) => {
                let tests = self.path.ends_with("_test.go");
                within(self.files, &package(self.path).unwrap(), tests)
            }
            _ => {
                let mut mates = vec![self.own];
                for (module, _) in self.own.heritage.imports.values() {
                    if let Some(file) = self.found(module)
                        && !mates.iter().any(|mate| std::ptr::eq(*mate, file))
                    {
                        mates.push(file);
                    }
                }
                mates
            }
        })
    }

    /// The files in which to look for the declaration of a name, which may have
    /// dots in it, and what it is called there.
    pub fn binding<'b>(&self, written: &'b str) -> Option<(Homes<'a>, &'b str)>
    where
        'a: 'b,
    {
        let imports = &self.own.heritage.imports;
        if named::by_name(self.tongue) {
            let (_, name, file) = type_home(self.files, self.path, self.own, written)?;
            return Some((Homes::One(file), name));
        }
        match self.tongue {
            Some(Tongue::C) => return Some((Homes::Many(self.mates().clone()), written)),
            Some(Tongue::Go) => {
                let Some((package, member)) = written.split_once('.') else {
                    return Some((Homes::Many(self.mates().clone()), written));
                };
                let (module, _) = imports.get(package)?;
                let folder = go_folder(self.files, self.path, module)?;
                let found = within(self.files, &folder, false);
                return Some((Homes::Many(found), member));
            }
            Some(Tongue::Python) => {
                // `import a.b` imports the name `a.b`, so the longest beginning
                // of the name that is imported is the one that is meant.
                let cut = std::iter::once(written.len())
                    .chain(written.rmatch_indices('.').map(|(at, _)| at))
                    .find(|&at| imports.contains_key(&written[..at]));
                let Some(cut) = cut else {
                    return Some((Homes::One(self.own), written));
                };
                let (module, name) = &imports[&written[..cut]];
                let member = written.get(cut + 1..);
                return if name == "*" {
                    Some((Homes::One(self.found(module)?), member?))
                } else if let Some(member) = member {
                    // `b.c` after `from a import b`, where `b` is a module.
                    Some((Homes::One(self.found(&below(module, name))?), member))
                } else {
                    Some((Homes::One(self.found(module)?), name.as_str()))
                };
            }
            _ => (),
        }
        let (binding, member) = written
            .split_once('.')
            .map_or((written, None), |(a, b)| (a, Some(b)));
        if let Some((module, name)) = imports.get(binding) {
            let file = self.found(module)?;
            if self.tongue == Some(Tongue::Rust) {
                return Some((Homes::One(file), name));
            }
            let name = if name == "*" {
                member?
            } else if name == "=" {
                member.unwrap_or("default")
            } else if member.is_none() {
                name.as_str()
            } else {
                return None;
            };
            Some((Homes::One(file), name))
        } else {
            // `use super::*` of Rust.
            let all = imports
                .get("*")
                .filter(|_| !self.own.refs.has_type(written));
            let there = all.and_then(|(module, _)| self.found(module));
            Some((Homes::One(there.unwrap_or(self.own)), written))
        }
    }

    /// The type of the member `field` of the type that `owner` means, as the file
    /// that declares it calls that type.
    pub fn field(&self, owner: &str, field: &str) -> Option<&'a str> {
        let (homes, owner) = self.binding(owner)?;
        let ty = homes
            .iter()
            .find_map(|home| home.fields.get(owner)?.get(field));
        ty.map(|ty| crate::members::bare(ty))
    }

    /// The key of the class that a name means, if there is only one.
    fn class(&self, base: &str) -> Option<&'a String> {
        let (homes, name) = self.binding(base)?;
        let mut found = homes
            .iter()
            .filter_map(|module| module.heritage.classes.get(name))
            .flatten();
        match (found.next(), found.next()) {
            (Some(one), None) => Some(one),
            // Several of one name are the parts of one class, or a class and its
            // companion object.
            (Some(one), _) if named::by_name(self.tongue) => Some(one),
            _ => None,
        }
    }
}

/// The file that declares the type that `name` means in the file at `path`,
/// in the languages of `named`: the path of that file, what the type is called
/// there, and the file.
fn type_home<'a: 'b, 'b>(
    files: &'a Files,
    path: &str,
    own: &'a FileStructure,
    name: &'b str,
) -> Option<(&'a String, &'b str, &'a FileStructure)> {
    let heritage = &own.heritage;
    let imported = heritage.imports.get(name);
    if imported.is_none() && own.refs.has_type(name) {
        let (path, own) = files.get_key_value(path)?;
        return Some((path, name, own));
    }
    let (module, name) = match imported {
        Some((module, name)) => (Some(module.as_str()), name.as_str()),
        None => (None, name),
    };
    found_by_name(files, path, heritage, module, name).map(|(path, file)| (path, name, file))
}

/// Of the files that declare a type or a function of this name, the one that the
/// file at `path` means: the one in the package `module`, or where no package is
/// said, one in a package that the file can see. Of several it is the one with
/// the closest path, since a program and its tests often have one each. Where
/// that does not settle it either, the file named after the type goes first:
/// `Store` is looked for in `Store.cs` and not in `Store.Async.cs`. A function is
/// in the very package that is said or seen. In PHP it may also be in none.
fn found_by_name<'a>(
    files: &'a Files,
    path: &str,
    heritage: &Heritage,
    module: Option<&str>,
    name: &str,
) -> Option<(&'a String, &'a FileStructure)> {
    let tongue = tongue(path);
    let function = !named::typelike(name);
    let all: Vec<(&'a String, &'a FileStructure)> = files
        .declaring(name)
        .filter(|(place, _)| crate::languages::tongue(place) == tongue)
        .collect();
    // Whether one package is the other or lies in it.
    let holds = |outer: &str, inner: &str| {
        inner
            .strip_prefix(outer)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('.') || outer.is_empty())
    };
    let visible = |package: &str| match module {
        None if function && tongue == Some(Tongue::Php) => {
            package.is_empty() || package == heritage.package
        }
        // `module` may go on with the type that this one is declared in. PHP has no
        // types within others, and in Java and Kotlin they begin with a capital.
        Some(module) => {
            let nested = || match module.get(package.len() + 1..) {
                Some(rest) if tongue == Some(Tongue::Jvm) && !path.ends_with(".scala") => {
                    named::typelike(rest)
                }
                Some(_) => tongue != Some(Tongue::Php),
                None => false,
            };
            package == module || (!package.is_empty() && holds(package, module) && nested())
        }
        None => {
            package == heritage.package
                || heritage.open.iter().any(|open| package == open || !function && holds(package, open))
                    && (!package.is_empty() || heritage.package.is_empty())
                // C# and Scala see the packages around their own, too.
                || (tongue == Some(Tongue::CSharp) || path.ends_with(".scala"))
                    && holds(package, &heritage.package)
        }
    };
    // How much of its path a file has in common with this one.
    let near = |place: &str| {
        let same = place.bytes().zip(path.bytes()).take_while(|(a, b)| a == b);
        same.count()
    };
    let visible = all
        .iter()
        .filter(|(_, file)| visible(&file.heritage.package));
    let best = visible
        .clone()
        .max_by_key(|(place, file)| {
            // The type `Node` in `a.b.Tree` is one of `a.b` and not of `a`, and the
            // own package of a file goes before those that it imports.
            let (package, refs) = (&file.heritage.package, &file.refs);
            let own = module.is_some() || holds(package, &heritage.package);
            let depth = if own { package.len() + 1 } else { 0 };
            let file = place.rsplit('/').next().unwrap_or(place);
            let titled = without_ending(file).eq_ignore_ascii_case(name);
            // `Inner` alone hardly means the type `Outer.Inner` of another file,
            // unless all that is in `Outer` is imported.
            let opened = |open: &String| open != package && holds(package, open);
            let free = !refs.is_held(name) || heritage.open.iter().any(opened);
            (free, depth, near(place), titled, std::cmp::Reverse(*place))
        })
        .copied();
    // Functions of one name in two files beside each other take different things.
    // What they are given is not looked at, so it is not known which is meant.
    let folder = |place: &str| place.rfind('/').map(|at| place[..at].to_owned());
    if let Some((place, _)) = best
        && function
        && visible
            .filter(|(other, _)| folder(other) == folder(place))
            .count()
            > 1
    {
        return None;
    }
    // A project of C# may import a namespace for all of its files at once.
    best.or_else(|| {
        (tongue == Some(Tongue::CSharp) && module.is_none() && all.len() == 1).then(|| all[0])
    })
}

/// The entry in `sought` that stands for what has this name, wherever it is.
/// No path begins with `//`, so it cannot be mistaken for one.
pub fn sign(name: &str) -> String {
    format!("//{name}")
}

/// How the entry in `sought` begins that stands for a module named by its package.
/// Where that is depends on what the package says, and not on the file alone.
pub const PACKAGED: &str = "//package:";

/// The names that a file declares and that others can use.
pub fn shared(file: &FileStructure) -> impl Iterator<Item = &String> {
    file.refs.declared().filter(|name| file.refs.shares(name))
}

/// The names by which other files no longer find the same things in this one,
/// after it changed from `old` to `new`, each with whether something of that name
/// came or went. Only for the languages of `named`.
pub fn retyped(
    path: &str,
    old: Option<&FileStructure>,
    new: Option<&FileStructure>,
) -> Vec<(String, bool)> {
    if !named::by_name(tongue(path)) {
        return vec![];
    }
    let moved = match (old, new) {
        (Some(old), Some(new)) => old.heritage.package != new.heritage.package,
        _ => true,
    };
    let has = |file: &FileStructure, name: &str| file.refs.shares(name);
    let mut names: Vec<(String, bool)> = match (old, new) {
        (Some(old), Some(new)) if !moved => {
            let turned = old.refs.turned(&new.refs).map(|name| (name, true));
            renamed(old, new)
                .map(|name| (name, !(has(old, name) && has(new, name))))
                .chain(turned)
                .map(|(name, turned)| (name.clone(), turned))
                .collect()
        }
        _ => old
            .into_iter()
            .chain(new)
            .flat_map(shared)
            .map(|name| (name.clone(), true))
            .collect(),
    };
    names.sort();
    names.dedup();
    names
}

/// The files that one file can see: itself and the files it imports. A call on
/// something of an unknown type is only linked to a member in one of these.
pub struct Reach {
    /// Their paths, or for C their paths without the endings.
    files: HashSet<String>,
    /// For Go, the folders of its own package and of those it imports.
    folders: Vec<String>,
    /// For C, where a file that includes `a.h` also sees `a.c`, since that has
    /// what the header only declares.
    beside: bool,
    /// For the languages of `named`, the types of the project that the file
    /// uses, by the names they are declared with.
    types: HashSet<String>,
    /// For TypeScript and JavaScript, what the file imports from others of the
    /// project: the module, the name it is called by there, the file of the
    /// module, and whether that file declares it itself. For the languages of
    /// `named` the same of functions, those of no module being the ones that the
    /// file sees without importing them.
    given: HashMap<(String, String), (String, bool)>,
    /// For Rust, the modules in crates of the project that the file calls into:
    /// the folder of the crate, and the file of the module.
    crates: HashMap<String, (String, String)>,
    /// The files with a function that the file imports by its name, as Kotlin does,
    /// and those names. Several files may have one name for functions that are
    /// written for different types, `fun User.greet()`.
    lent: HashMap<String, HashSet<String>>,
    /// For Go, the types in its folders that embed one of a library.
    embedding: HashSet<String>,
}

impl Reach {
    /// The file of a module that the file imports `name` from, and whether that
    /// one declares it itself. Nothing where the project has no such module.
    pub fn gives(&self, module: &str, name: &str) -> Option<(&str, bool)> {
        let given = self.given.get(&(module.to_owned(), name.to_owned()));
        given.map(|(place, declared)| (place.as_str(), *declared))
    }

    /// The folder of the crate that a module of Rust is in, and its file.
    pub fn in_crate(&self, module: &str) -> Option<(&str, &str)> {
        let (folder, file) = self.crates.get(module)?;
        Some((folder, file))
    }

    /// The names of the functions that the file imports by their names from `file`,
    /// if there are any.
    pub fn lent(&self, file: &str) -> Option<&HashSet<String>> {
        self.lent.get(file)
    }

    /// Whether a type of Go embeds one that is not the project's, and so has
    /// members that the project does not declare.
    pub fn embeds(&self, name: &str) -> bool {
        self.embedding.contains(name)
    }

    /// Whether the file uses a type of the project that has this name.
    pub fn knows(&self, name: &str) -> bool {
        self.types.contains(name)
    }

    pub fn new(files: &Files, path: &str) -> Self {
        let tongue = tongue(path);
        let mut reach = Reach {
            files: std::iter::once(path.to_owned()).collect(),
            folders: vec![],
            beside: tongue == Some(Tongue::C),
            types: Default::default(),
            given: Default::default(),
            crates: Default::default(),
            lent: Default::default(),
            embedding: Default::default(),
        };
        let Some(own) = files.get(path) else {
            return reach;
        };
        if tongue == Some(Tongue::Go) {
            reach.folders.extend(package(path));
            for (module, _) in own.heritage.imports.values() {
                reach.folders.extend(go_folder(files, path, module));
            }
            for folder in &reach.folders {
                for file in within(files, folder, true) {
                    for (name, module) in &file.heritage.embedding {
                        if go_folder(files, path, module).is_none() {
                            reach.embedding.insert(name.clone());
                        }
                    }
                }
            }
            return reach;
        }
        for (module, _) in &own.heritage.brought {
            // Importing a function of Kotlin does not show what else its file has.
            if !named::by_name(tongue)
                || tongue == Some(Tongue::Ruby)
                || named::typelike(named::end(module))
            {
                reach
                    .files
                    .extend(first(files, path, module).map(|(place, _)| place.clone()));
            }
        }
        for module in &own.heritage.through {
            if let Some((folder, file)) = in_crate(files, module) {
                let found = (folder.to_owned(), file.clone());
                reach.crates.insert(module.clone(), found);
            }
        }
        if tongue == Some(Tongue::Script) {
            for (alias, (module, name)) in &own.heritage.imports {
                let Some((place, file)) = first(files, path, module) else {
                    continue;
                };
                // What stands for the whole module has the name it is given here.
                let (name, declared) = match name.as_str() {
                    "*" => (alias, true),
                    "default" | "=" => (alias, file.refs.declares("default")),
                    _ => (name, file.refs.declares(name)),
                };
                let given = (place.clone(), declared);
                reach.given.insert((module.clone(), name.clone()), given);
            }
        }
        // It also sees the files of all the types it uses.
        if named::by_name(tongue) {
            let declared = own.refs.declared().map(String::as_str);
            let declared = declared.filter(|name| named::typelike(name));
            for name in own.refs.names_used().chain(declared) {
                if let Some((place, name, home)) = type_home(files, path, own, name) {
                    reach.files.insert(place.clone());
                    reach.types.insert(name.to_owned());
                    if home.refs.is_part(name) {
                        let parts = files.declaring(name).filter(|(_, part)| {
                            part.refs.is_part(name)
                                && part.heritage.package == home.heritage.package
                        });
                        reach.files.extend(parts.map(|(place, _)| place.clone()));
                    }
                }
            }
            let called = own.heritage.called.iter().map(|name| (None, name));
            let imported = own.heritage.imports.values();
            let imported = imported.map(|(module, name)| (Some(module.as_str()), name));
            for (module, name) in called.chain(imported) {
                if let Some((place, _)) = found_by_name(files, path, &own.heritage, module, name) {
                    let asked = (module.unwrap_or("").to_owned(), name.clone());
                    reach.given.insert(asked, (place.clone(), true));
                }
            }
            for (module, name) in own.heritage.imports.values() {
                let there = files.declaring(name).filter(|(place, file)| {
                    !named::typelike(name)
                        && crate::languages::tongue(place) == tongue
                        && file.heritage.package == *module
                });
                for (place, _) in there {
                    let names = reach.lent.entry(place.clone()).or_default();
                    names.insert(name.clone());
                }
                // A type is also used where only a member of it is imported.
                let holder = named::end(module);
                if !named::typelike(name)
                    && named::typelike(holder)
                    && first(files, path, module).is_some()
                {
                    reach.types.insert(holder.to_owned());
                }
            }
        }
        if reach.beside {
            reach.files = reach
                .files
                .iter()
                .map(|file| without_ending(file).to_owned())
                .collect();
        }
        reach
    }

    /// Of the functions with one name, those in the files it can see.
    pub fn seen<'a, C: Candidate>(&self, options: &'a [C]) -> Vec<&'a C> {
        // Few functions are gone through one by one. Of many, those in each
        // place are looked up, as it takes a few steps for each place.
        let places = self.files.len() + self.folders.len();
        if options.len() <= 8 * places {
            return options.iter().filter(|one| self.has(one.file())).collect();
        }
        if !self.folders.is_empty() {
            let mut folders: Vec<&String> = self.folders.iter().collect();
            folders.sort();
            folders.dedup();
            return folders
                .into_iter()
                .flat_map(|folder| {
                    let start = if folder == "/" { "" } else { folder };
                    under(options, start).filter(|one| package(one.file()).as_ref() == Some(folder))
                })
                .collect();
        }
        let end = if self.beside { "." } else { "::" };
        self.files
            .iter()
            .flat_map(|file| {
                let start = format!("{file}{end}");
                under(options, &start)
                    .filter(|one| self.has(one.file()))
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    fn has(&self, file: &str) -> bool {
        if !self.folders.is_empty() {
            let folder = package(file).unwrap_or_default();
            return self.folders.contains(&folder);
        }
        if self.beside {
            return self.files.contains(without_ending(file));
        }
        self.files.contains(file)
    }
}

fn without_ending(path: &str) -> &str {
    path.rsplit_once('.').map_or(path, |(stem, _)| stem)
}

/// The Python module called `name` inside another. That one may be relative:
/// `..` and `a` make `..a`.
pub fn below(module: &str, name: &str) -> String {
    if module.ends_with('.') {
        format!("{module}{name}")
    } else {
        format!("{module}.{name}")
    }
}

/// The folder of a Go file with a `/` at its end, which stands for its package.
/// Nothing for other languages.
pub fn package(path: &str) -> Option<String> {
    (tongue(path) == Some(Tongue::Go)).then(|| {
        path.rfind('/')
            .map_or("/".to_owned(), |at| path[..=at].to_owned())
    })
}

/// The folder that an import of Go leads to: the first of its `places` with a
/// package in it. The folder of the repository has a name of its own that is not
/// known here, so its package has to have the name that is imported.
fn go_folder(files: &Files, path: &str, module: &str) -> Option<String> {
    places(path, module).into_iter().find(|place| {
        let found = within(files, place, false);
        if place == "/" {
            let name = crate::go::package_name(module);
            found.iter().any(|file| file.heritage.package == name)
        } else {
            !found.is_empty()
        }
    })
}

/// The Go files in one folder and not in the folders below it, with the `tests`
/// among them or without.
fn within<'a>(files: &'a Files, folder: &str, tests: bool) -> Vec<&'a FileStructure> {
    let prefix = if folder == "/" { "" } else { folder };
    let mut found = vec![];
    let mut from = prefix.to_owned();
    loop {
        let mut next = None;
        for (path, file) in files.range::<str, _>((Included(from.as_str()), Unbounded)) {
            let Some(rest) = path.strip_prefix(prefix) else {
                return found;
            };
            // Skip a folder below this one with everything in it. No path in it
            // comes after this last of all characters.
            if let Some(at) = rest.find('/') {
                next = Some(format!("{prefix}{}/\u{10FFFF}", &rest[..at]));
                break;
            }
            if rest.ends_with(".go") && (tests || !rest.ends_with("_test.go")) {
                found.push(file);
            }
        }
        match next {
            Some(next) => from = next,
            None => return found,
        }
    }
}

/// The folders around a file, from the nearest to the repository itself. Each
/// ends with a `/`, except for the repository, which is empty.
pub fn above(path: &str) -> Vec<&str> {
    let mut found: Vec<&str> = path
        .rmatch_indices('/')
        .map(|(at, _)| &path[..=at])
        .collect();
    found.push("");
    found
}

/// A path without any `.` and `..` in it, or nothing where it leads out of the
/// repository.
pub fn tidy(path: &str) -> Option<String> {
    let mut parts = vec![];
    for part in path.split('/') {
        match part {
            "" | "." => (),
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// The paths at which a module may be that is named in the file at `path`. The
/// first of them that exists is the module. For Go they are folders, written as
/// `package` writes them, and the first with a Go file in it is the module.
pub fn places(path: &str, module: &str) -> Vec<String> {
    match tongue(path) {
        Some(Tongue::Rust | Tongue::Script) | None => {
            let (stems, ends) = stems(path, module);
            stems
                .iter()
                .flat_map(|stem| {
                    ends.iter()
                        // At the top of the repository the stem may be empty and
                        // the ending be `/index.ts`.
                        .map(move |end| format!("{stem}{end}").trim_start_matches('/').to_owned())
                })
                .filter(|place| !place.is_empty())
                .collect()
        }
        _ => elsewhere(path, module),
    }
}

/// The file that a module is: the first of its `places` that exists. The paths
/// are made one after another, since mostly one of the first exists.
fn first<'a>(
    files: &'a Files,
    path: &str,
    module: &str,
) -> Option<(&'a String, &'a FileStructure)> {
    let found = match tongue(path) {
        Some(Tongue::Rust) if of_crate(module) => {
            let (_, place) = in_crate(files, module)?;
            files.get_key_value(place)
        }
        Some(Tongue::Rust | Tongue::Script) | None => {
            let (stems, ends) = stems(path, module);
            let at = |(mut place, ends): (String, &[&str])| {
                let length = place.len();
                ends.iter().find_map(|end| {
                    place.truncate(length);
                    place.push_str(end);
                    let place = place.trim_start_matches('/');
                    files.get_key_value(place).filter(|_| !place.is_empty())
                })
            };
            let found = stems.into_iter().find_map(|stem| at((stem, ends)));
            found.or_else(|| {
                let (folder, manifest) = files.package(path, module)?;
                manifest.stems(folder, module).into_iter().find_map(at)
            })
        }
        Some(Tongue::Jvm | Tongue::CSharp | Tongue::Php) => {
            let (module, name) = module.rsplit_once('.').unwrap_or(("", module));
            let own = files.get(path)?;
            return found_by_name(files, path, &own.heritage, Some(module), name);
        }
        _ => elsewhere(path, module)
            .iter()
            .find_map(|place| files.get_key_value(place)),
    };
    found.map(|(place, file)| (place, &**file))
}

/// The path of a module that is named from the source folder of the project.
/// By custom `@/core/a`, `~/core/a` and `#/core/a` stand for `core/a` in it, and
/// `$lib/a` stands for `lib/a`.
pub fn alias(module: &str) -> Option<&str> {
    ["@/", "~/", "#/"]
        .iter()
        .find_map(|sign| module.strip_prefix(sign))
        .or_else(|| {
            module
                .strip_prefix('$')
                .filter(|rest| rest.starts_with("lib"))
        })
}

/// The paths of a module of TypeScript, JavaScript or Rust, without their
/// endings and with the likeliest first, and the endings that may follow. A
/// module named from the source folder is looked for in the `src` around the
/// file, then in the `src` of the repository, then in the repository itself.
fn stems(path: &str, module: &str) -> (Vec<String>, &'static [&'static str]) {
    if !path.ends_with(".rs")
        && let Some(rest) = alias(module)
    {
        let (rest, ends) = without_js(rest);
        let mut roots = Vec::with_capacity(3);
        if let Some(at) = path.rfind("/src/") {
            roots.push(&path[..at + 5]);
        }
        roots.extend(["src/", ""]);
        return (
            roots.iter().map(|root| format!("{root}{rest}")).collect(),
            ends,
        );
    }
    if path.ends_with(".rs")
        && let Some(rest) = module.strip_prefix("crate")
        && (rest.is_empty() || rest.starts_with("::"))
    {
        let inside = rest.trim_start_matches("::").replace("::", "/");
        let ends = if rest.is_empty() { &RUST[2..] } else { RUST };
        // A program or a test may lie in a folder of any name. Its crate begins in
        // one of the folders around the file.
        let mut roots = above(path);
        if let Some(at) = roots
            .iter()
            .position(|root| format!("/{root}").ends_with("/src/"))
        {
            roots = vec![roots[at]];
        }
        let stems = roots.iter().map(|root| format!("{root}{inside}"));
        return (
            stems
                .map(|stem| stem.trim_end_matches('/').to_owned())
                .collect(),
            ends,
        );
    }
    match stem(path, module) {
        Some((stem, ends)) => (vec![stem], ends),
        None => (vec![], &[]),
    }
}

/// A path without `.js` or `.jsx`, and the endings that may follow. TypeScript
/// imports a file by the name of what it is compiled to, so `./a.js` means
/// `a.ts` if there is one. It does not mean `a`: `./a.svelte.js` is another file
/// than `a.svelte`.
pub fn without_js(path: &str) -> (&str, &'static [&'static str]) {
    let stem = path
        .strip_suffix(".js")
        .or_else(|| path.strip_suffix(".jsx"));
    stem.map_or((path, SCRIPT), |stem| (stem, &SCRIPT[1..]))
}

/// The endings of a module of TypeScript or JavaScript, in the order in which
/// they are tried.
const SCRIPT: &[&str] = &[
    "",
    ".ts",
    ".tsx",
    "/index.ts",
    "/index.tsx",
    ".js",
    ".jsx",
    "/index.js",
    "/index.jsx",
    ".vue",
    ".mts",
    ".d.ts",
    "/index.d.ts",
];

/// The same for a module of Rust.
const RUST: &[&str] = &[".rs", "/mod.rs", "/lib.rs", "/main.rs"];

/// The path without its ending, and the endings that may follow, of a module of
/// Rust or of one that TypeScript or JavaScript names from the file it is
/// imported in. Paths have `/` on every system, as Git writes them.
fn stem(path: &str, module: &str) -> Option<(String, &'static [&'static str])> {
    let mut dir: Vec<&str> = path.split('/').collect();
    let file = dir.pop()?;
    if let Some(own) = file.strip_suffix(".rs") {
        let mut parts = module.split("::");
        match parts.next()? {
            "super" => {
                if own == "mod" {
                    dir.pop();
                }
            }
            "self" => {
                if !matches!(own, "mod" | "main" | "lib") {
                    dir.push(own);
                }
            }
            _ => return None,
        }
        for part in parts {
            if part == "super" {
                dir.pop();
            } else {
                dir.push(part);
            }
        }
        return Some((dir.join("/"), RUST));
    }
    if !module.starts_with('.') {
        return None;
    }
    let path = tidy(&format!("{}/{module}", dir.join("/")))?;
    let (stem, ends) = without_js(&path);
    Some((stem.to_owned(), ends))
}

/// The `places` of a module in all languages but TypeScript, JavaScript and Rust.
fn elsewhere(path: &str, module: &str) -> Vec<String> {
    let folder = &path[..path.rfind('/').map_or(0, |at| at + 1)];
    match tongue(path) {
        Some(Tongue::Python) => {
            let dots = module.len() - module.trim_start_matches('.').len();
            let inside = module[dots..].replace('.', "/");
            let mut stems = vec![];
            if dots > 0 {
                // One dot stands for the folder of the file, and each further
                // dot for one folder up.
                let up = "../".repeat(dots - 1);
                stems.extend(tidy(&format!("{folder}{up}{inside}")));
            } else {
                // It is not known where the packages of the project begin: in
                // one of the folders around the file, or in `src` or `lib`.
                stems.extend(above(path).iter().map(|root| format!("{root}{inside}")));
                stems.extend(["src/", "lib/"].map(|root| format!("{root}{inside}")));
            }
            stems
                .iter()
                .flat_map(|stem| {
                    let module = (!stem.is_empty()).then(|| format!("{stem}.py"));
                    let package = if stem.is_empty() {
                        "__init__.py".to_owned()
                    } else {
                        format!("{stem}/__init__.py")
                    };
                    module.into_iter().chain([package])
                })
                .collect()
        }
        Some(Tongue::Go) => {
            // `go.mod` would tell how the paths of the project begin. It is not
            // read, but a path ends as its folder does. So the longest end that
            // is a folder here is taken, below one of the folders around the
            // file.
            let parts: Vec<&str> = module.split('/').collect();
            if crate::go::STANDARD.contains(&parts[0]) {
                return vec![];
            }
            let roots = above(path);
            (1..parts.len())
                .flat_map(|from| {
                    let rest = parts[from..].join("/");
                    roots
                        .iter()
                        .rev()
                        .map(move |root| format!("{root}{rest}/"))
                        .collect::<Vec<_>>()
                })
                .chain(parts[0].contains('.').then(|| "/".to_owned()))
                .collect()
        }
        Some(Tongue::C) => {
            // Beside the file, where the compiler looks first, and then in each
            // folder around it and in the folders there that hold headers.
            let mut found: Vec<String> = tidy(&format!("{folder}{module}")).into_iter().collect();
            for root in above(path) {
                for inside in ["", "include/", "src/"] {
                    if let Some(place) = tidy(&format!("{root}{inside}{module}"))
                        && !found.contains(&place)
                    {
                        found.push(place);
                    }
                }
            }
            found
        }
        Some(Tongue::Jvm | Tongue::CSharp | Tongue::Php) => {
            vec![sign(named::end(module))]
        }
        // Beside the file, or in the `lib` of the project.
        Some(Tongue::Ruby) => {
            let file = format!("{}.rb", module.trim_end_matches(".rb"));
            if module.starts_with('.') {
                return tidy(&format!("{folder}{file}")).into_iter().collect();
            }
            above(path)
                .iter()
                .flat_map(|root| [format!("{root}lib/{file}"), format!("{root}{file}")])
                .collect()
        }
        Some(Tongue::Zig) if module.ends_with(".zig") => {
            tidy(&format!("{folder}{module}")).into_iter().collect()
        }
        // A module that `build.zig` names. By custom its file has that name.
        Some(Tongue::Zig) if !matches!(module, "std" | "builtin" | "root") => above(path)
            .iter()
            .flat_map(|root| {
                [
                    format!("{root}{module}.zig"),
                    format!("{root}src/{module}.zig"),
                ]
            })
            .collect(),
        _ => vec![],
    }
}

/// Every path at which a file that comes or goes may change what the names in
/// this one mean: all the `places` of its imports, for Go the folder of its
/// package, and for the languages of `named` the types it uses and the functions
/// it calls, by `sign`.
pub fn sought(path: &str, file: &FileStructure) -> Vec<String> {
    let python = tongue(path) == Some(Tongue::Python);
    let by_name = named::by_name(tongue(path));
    let mut found: Vec<String> = file
        .heritage
        .imports
        .values()
        .flat_map(|(module, name)| {
            if by_name {
                return vec![sign(name)];
            }
            let mut found = places(path, module);
            if python && name != "*" {
                found.extend(places(path, &below(module, name)));
            }
            found
        })
        .collect();
    found.extend(
        file.heritage
            .brought
            .iter()
            .flat_map(|(module, _)| places(path, module)),
    );
    if tongue(path) == Some(Tongue::Rust) {
        let imported = file.heritage.imports.values().map(|(module, _)| module);
        let brought = file.heritage.brought.iter().map(|(module, _)| module);
        let all = imported.chain(brought).chain(&file.heritage.through);
        for module in all.filter(|module| of_crate(module)) {
            let (name, inside) = module.split_once("::").unwrap_or((module, ""));
            // Whether a folder is a crate depends on its `lib.rs`.
            let mut places = inside_crate(inside);
            places.push("lib.rs".to_owned());
            for folder in folders(name) {
                found.extend(
                    places
                        .iter()
                        .map(|place| sign(&format!("{folder}/{place}"))),
                );
            }
        }
    }
    if tongue(path) == Some(Tongue::Script) {
        let brought = file.heritage.brought.iter().map(|(module, _)| module);
        let packaged = brought.filter(|module| packages::named(module).is_some());
        found.extend(packaged.map(|module| format!("{PACKAGED}{module}")));
    }
    found.extend(package(path));
    if by_name {
        found.extend(file.refs.names_used().map(sign));
        found.extend(file.heritage.called.iter().map(|name| sign(name)));
    }
    found.sort();
    found.dedup();
    found
}

/// The names by which others no longer find the same things in a file, after it
/// changed from `old` to `new`. Nothing for a language in which files use each
/// other's names without importing them one by one.
pub fn turned(path: &str, old: &FileStructure, new: &FileStructure) -> Option<HashSet<String>> {
    if !matches!(tongue(path), Some(Tongue::Script | Tongue::Rust)) {
        return None;
    }
    let (was, is) = (&old.heritage.classes, &new.heritage.classes);
    let classes = was
        .keys()
        .chain(is.keys())
        .filter(|name| was.get(*name) != is.get(*name));
    Some(renamed(old, new).chain(classes).cloned().collect())
}

/// The names that only one of two versions of a file declares.
pub fn regiven(old: &FileStructure, new: &FileStructure) -> HashSet<String> {
    let mut names: HashSet<String> = HashSet::default();
    for (one, other) in [(old, new), (new, old)] {
        let alone = one
            .refs
            .declared()
            .filter(|name| !other.refs.declares(name));
        names.extend(alone.cloned());
    }
    names
}

/// Whether the names in the file at `path` may mean other things, now that those
/// in `turned` mean other things in the file at `at`.
pub fn leans(files: &Files, path: &str, at: &str, turned: &HashSet<String>) -> bool {
    let Some(own) = files.get(path).filter(|_| !turned.is_empty()) else {
        return false;
    };
    let whole = |module| first(files, path, module).is_some_and(|(place, _)| place == at);
    own.heritage
        .imports
        .values()
        .any(|(module, name)| match name.as_str() {
            // Any name may be used through the module as a whole.
            "*" | "=" => whole(module),
            name => turned.contains(name),
        })
}

/// Which classes the classes of one file extend: the two keys, and where the
/// second is written.
pub fn of<'a>(files: &'a Files, path: &'a str) -> Vec<Named<'a>> {
    let mut pairs = vec![];
    if files[path].heritage.bases.is_empty() {
        return pairs;
    }
    let scope = Scope::new(files, path);
    for (key, base, site) in &files[path].heritage.bases {
        if let Some(target) = scope.class(base).filter(|target| *target != key) {
            pairs.push((key.as_str(), target, vec![site.map(|n| n as u32)]));
        }
    }
    pairs
}

/// Which classes extend which, in all files.
pub fn edges(files: &Files) -> Vec<Named<'_>> {
    let all: Vec<&String> = files.keys().collect();
    crate::workers::each(all.len(), |at| of(files, all[at]))
        .into_iter()
        .flatten()
        .collect()
}

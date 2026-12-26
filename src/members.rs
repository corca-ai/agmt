//! Calls on something, `x.run()`: which `run` is meant.
//!
//! That depends on the type of `x`, which is not written at the call. Often it
//! is written nearby: `x` is `this`, or is declared with a type, or is made by
//! the name of its class. Then the call goes to the member of that type and to
//! no other. Where nothing tells the type, the call goes to the only member
//! called `run` in the files the caller can see, if there is just one. Names
//! that the built-in types of a language have, like `push` or `len`, are never
//! linked in that way.
//!
//! A `Receiver` tells of each call what it is made on, and `languages::callee`
//! finds the function by it. While a file is read, some of this is not known yet,
//! since what decides it may stand further down. Until then it is told as it was
//! `Said`, and `settle` makes a `Receiver` of that once the whole file is read.
//!
//! A member that a type inherits is found by its name too: where the project
//! has the type but the type has no such member, the call goes to the only
//! member of that name that there is.

use crate::languages::Tongue;
use crate::link::{Call, Site};
use crate::parse::{FileStructure, Functions, Read};
use crate::quick::{HashMap, HashSet};
use crate::terms::Terms;
use std::ops::Range;
use tree_sitter::Node;

/// What a call is made on.
#[derive(Clone, PartialEq, Eq, Hash, Debug, serde::Serialize, serde::Deserialize)]
pub enum Receiver {
    /// Nothing: the function is called by its name alone.
    Nothing,
    /// Something of which the type is not known.
    Unknown,
    /// Something of this type.
    Type(String),
    /// The type itself, in Rust, where its path begins with the name of a crate:
    /// `mio::TcpStream::connect()`. That is not the crate of the file.
    Abroad(String),
    /// The same, but where the type has no such member, the call is treated as if
    /// the type were not known. This is used for `this`, whose members may be
    /// inherited.
    Likely(String),
    /// Nothing, within a member of this type of C++, or the type itself, as in
    /// `Name::run()`. Where the type has no such member, the call means a function
    /// that is no member.
    Within(String),
    /// `super` within a type that extends these: a member of one of them.
    Bases(Vec<String>),
    /// Nothing, but the function may come from the module of Rust with this path,
    /// where it is not sure that the path begins with a crate.
    Package(String),
    /// The same for a module that is named by its path in the project. Without a
    /// path, that is the file itself. In Rust it may also begin with the name of a
    /// crate.
    Module(String),
    /// The call goes to the function with this key.
    Function(String),
    /// The member with the second name of something of the first type, which is
    /// declared in another file.
    Field(String, String),
    /// Something that is not the project's, or something that is found by way of
    /// the imports instead. Such a call is not kept.
    Foreign,
}

impl Receiver {
    /// Nothing, where the name is known to come from the file itself.
    pub const HERE: Receiver = Receiver::Module(String::new());

    /// Something of the type that `bare` gives.
    pub fn of(ty: &str) -> Receiver {
        match ty {
            "" => Receiver::Unknown,
            LIBRARY => Receiver::Foreign,
            ty => Receiver::Type(ty.to_owned()),
        }
    }
    /// The types whose members the call may mean.
    pub fn types(&self) -> &[String] {
        match self {
            Receiver::Type(ty)
            | Receiver::Abroad(ty)
            | Receiver::Likely(ty)
            | Receiver::Within(ty) => std::slice::from_ref(ty),
            Receiver::Bases(types) => types,
            _ => &[],
        }
    }
}

/// What a call is made on, as far as that is known where the call stands.
pub enum Said {
    Settled(Receiver),
    /// A name that is nothing local.
    Name(String),
    /// A member of such a name.
    MemberOf(String),
    /// A module or a type of Rust, by its path.
    Path(String),
    /// The member with the second name of something of the first type.
    Field(String, String),
    /// A member as above if there is one, or else the type with the second name.
    /// C# and Scala write both the same way.
    FieldOrType(String, String),
    /// Something that is reached from `this` by more than one step.
    Held,
    /// The object that is written out where this name is declared.
    Object(String),
    /// Nothing, within a member of this type, where the language provides a
    /// function of the name too. It is a member only if the type is seen to have
    /// one.
    Provided(Option<String>),
}

impl From<Receiver> for Said {
    fn from(receiver: Receiver) -> Said {
        Said::Settled(receiver)
    }
}

/// What `bare` gives for a type of a library, which is none of the project's.
pub const LIBRARY: &str = "!";

/// What a function is said to be a member of that can only be called from within
/// a part of its own file, such as a function inside another. Which calls mean it
/// is settled with the file, and none of another file does.
pub const INNER: &str = "{}";

/// What a `static` function of a C source file is said to be a member of. The
/// other files can neither call it nor confuse it with their own. A function of
/// Rust without `pub` is told in the same way. The modules within its own can
/// still call it by its path, but no file can export it again.
pub const STATIC: &str = "{static}";

/// The types of the members of each type, by the names of both.
pub type Fields = std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>;

/// What is known of the types of things in a file, while the file is read.
#[derive(Default)]
pub struct Typing {
    /// What each name stands for, and the bytes over which that holds.
    locals: HashMap<String, Vec<(Range<usize>, Local)>>,
    fields: Fields,
}

/// What a local name stands for.
enum Local {
    /// Something of this type.
    Type(String),
    /// An object that is written out where the name is declared. Its members are
    /// known as those of the name.
    Object,
}

/// The first part of what a call is made on: the `a` of `a.b.run()`.
#[derive(Clone, Copy)]
pub enum Head<'a> {
    /// `this`, `self`.
    Own,
    /// A name, and the byte at which it stands.
    Name(&'a str, usize),
    /// Anything else, such as the result of a call or an element of a list.
    Other,
}

/// The bare name of a type out of the way it is written: `Vec` for
/// `&mut Vec<T>`, `Server` for `pkg.Server` and `Store` for `Arc<Store>`. It is
/// `LIBRARY` for a type of the language's own library.
pub fn bare(written: &str) -> &str {
    let name = dotted(written);
    name.rsplit('.').next().unwrap_or(name)
}

/// The same with the module that is written before it with a dot, `pkg.Server`,
/// since only the imports tell whether that is one of the project.
fn dotted(written: &str) -> &str {
    let mut t = written.trim();
    if t == LIBRARY {
        return t;
    }
    loop {
        let before = t;
        for prefix in [
            "&",
            "*",
            "?",
            "mut ",
            "const ",
            "dyn ",
            "impl ",
            "readonly ",
            "struct ",
            "class ",
            "volatile ",
            "static ",
            "typename ",
            "comptime ",
            "null | ",
            "undefined | ",
            // Python may write a type that is declared further down as a string.
            "\"",
        ] {
            t = t.strip_prefix(prefix).unwrap_or(t).trim_start();
        }
        // A lifetime: `'a Store`.
        if t.starts_with('\'') {
            t = t.split_once(' ').map_or("", |(_, rest)| rest);
        }
        if t == before {
            break;
        }
    }
    let end = t
        .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '.' | ':' | '$')))
        .unwrap_or(t.len());
    let (head, rest) = t.split_at(end);
    let name = head.rsplit(['.', ':']).next().unwrap_or(head);
    // The members of what is in one of these can be called on it directly.
    if matches!(name, "Arc" | "Rc" | "Box" | "unique_ptr" | "shared_ptr")
        && let Some(inside) = rest.strip_prefix('<')
    {
        return dotted(inside);
    }
    // `std.zig.Tokenizer` is not a `Tokenizer` of the project.
    if standard(head.split(['.', ':']).next().unwrap_or("")) && name != head {
        return LIBRARY;
    }
    if head.contains(':') { name } else { head }
}

/// Whether a module of Rust, C++ or Zig is the language's own library.
pub fn standard(module: &str) -> bool {
    matches!(module, "std" | "core" | "alloc" | "builtin")
}

impl Typing {
    /// Notes that `name` has the type written as `written` over `scope`.
    pub fn local(&mut self, name: &str, scope: Range<usize>, written: &str) {
        let ty = dotted(written);
        if !ty.is_empty() && name != "_" {
            self.locals
                .entry(name.to_owned())
                .or_default()
                .push((scope, Local::Type(ty.to_owned())));
        }
    }
    /// Notes that `name` is an object of its own over `scope`, whose members are
    /// known as those of `name`.
    pub fn object(&mut self, name: &str, scope: Range<usize>) {
        let all = self.locals.entry(name.to_owned()).or_default();
        all.push((scope, Local::Object));
    }
    /// Notes that the member `name` of the type `owner` has the type written as
    /// `written`. The first time counts, which is mostly the declaration.
    pub fn field(&mut self, owner: &str, name: &str, written: &str) {
        let ty = dotted(written);
        if !ty.is_empty() && !owner.is_empty() {
            self.fields
                .entry(owner.to_owned())
                .or_default()
                .entry(name.to_owned())
                .or_insert_with(|| ty.to_owned());
        }
    }
    /// The type of `name` at this byte, if it is known.
    pub fn known(&self, name: &str, offset: usize) -> Option<&str> {
        match self.of(name, offset)? {
            (Local::Type(ty), _) => Some(ty),
            (Local::Object, _) => None,
        }
    }
    /// What `name` stands for in the narrowest scope around this byte, and how many
    /// bytes that scope has.
    fn of(&self, name: &str, offset: usize) -> Option<(&Local, usize)> {
        self.locals
            .get(name)?
            .iter()
            .filter(|(scope, _)| scope.contains(&offset))
            .min_by_key(|(scope, _)| scope.len())
            .map(|(scope, local)| (local, scope.len()))
    }
}

/// What a call on `head`, or on the member `field` of it, is made on. `own` is the
/// type the calling function is a member of.
pub fn receiver(file: &FileStructure, own: Option<&str>, head: Head, field: Option<&str>) -> Said {
    let ty = match head {
        Head::Own => own,
        Head::Name(name, offset) => {
            let known = file.typing.of(name, offset);
            // The name may be bound again in a narrower scope, without a type.
            match known.filter(|(_, wide)| !file.refs.hidden_within(name, offset, *wide)) {
                Some((Local::Object, _)) => {
                    return match field {
                        Some(_) => Receiver::Foreign.into(),
                        None => Said::Object(name.to_owned()),
                    };
                }
                Some((Local::Type(ty), _)) if ty == "Self" => own,
                Some((Local::Type(ty), _)) => Some(ty.as_str()),
                None => None,
            }
        }
        Head::Other => None,
    };
    match (head, field, ty) {
        (_, Some(field), Some(ty)) => Said::Field(ty.to_owned(), field.to_owned()),
        (Head::Own, None, Some(own)) => Receiver::Likely(own.to_owned()).into(),
        (_, None, Some(ty)) => Receiver::of(ty).into(),
        (Head::Name(name, offset), field, None) if !file.refs.hidden(name, offset) => match field {
            None => Said::Name(name.to_owned()),
            Some(_) => Said::MemberOf(name.to_owned()),
        },
        _ => Receiver::Unknown.into(),
    }
}

/// Splits what a call is made on into its first part and a member of that:
/// `a.b.run()` is made on the member `b` of `a`. Longer expressions are not
/// followed.
pub fn head<'a>(mut on: Node, s: &'a str, tongue: Tongue) -> (Head<'a>, Option<&'a str>) {
    while matches!(
        on.sort(),
        "parenthesized_expression" | "non_null_expression" | "pointer_expression"
    ) {
        let Some(inner) = on.named_child(0) else {
            break;
        };
        on = inner;
    }
    let own = |n: Node| {
        matches!(n.sort(), "this" | "self")
            || (tongue == Tongue::Python
                && n.sort() == "identifier"
                && matches!(&s[n.byte_range()], "self" | "cls"))
    };
    let named = |n: Node| -> Option<Head<'a>> {
        if own(n) {
            Some(Head::Own)
        } else if n.sort() == "identifier" {
            Some(Head::Name(&s[n.byte_range()], n.start_byte()))
        } else {
            None
        }
    };
    if let Some(head) = named(on) {
        return (head, None);
    }
    if matches!(
        on.sort(),
        "member_expression" | "field_expression" | "attribute" | "selector_expression"
    ) {
        let inner = ["object", "value", "operand", "argument"]
            .iter()
            .find_map(|field| on.part(field));
        let member = ["property", "field", "attribute", "member"]
            .iter()
            .find_map(|field| on.part(field));
        if let (Some(inner), Some(member)) = (inner, member)
            && let Some(head) = named(inner)
        {
            return (head, Some(&s[member.byte_range()]));
        }
    }
    (Head::Other, None)
}

/// The type of what a declaration of TypeScript or Rust declares: the one that
/// is written, `x: Store`, or the one that its value is made as.
pub fn written<'a>(declaration: Node, s: &'a str) -> Option<&'a str> {
    if let Some(ty) = declaration.part("type") {
        // In TypeScript the colon is a part of it.
        return Some(s[ty.byte_range()].trim_start_matches(':').trim());
    }
    made(declaration.part("value")?, s)
}

/// Whether a variable is set to an object that is written out whole, of which
/// all members are known by that.
pub fn object(declaration: Node) -> bool {
    declaration.sort() == "variable_declarator"
        && declaration.part("type").is_none()
        && declaration.part("value").is_some_and(|value| {
            let mut parts = value.walk();
            value.sort() == "object"
                && !value
                    .named_children(&mut parts)
                    .any(|part| part.sort() == "spread_element")
        })
}

/// An expression without what may stand around it and gives the same: `await`,
/// `?`, `&` and parentheses.
fn plain(mut value: Node) -> Option<Node> {
    while matches!(
        value.sort(),
        "await_expression" | "try_expression" | "parenthesized_expression" | "reference_expression"
    ) {
        value = value.named_child(0)?;
    }
    Some(value)
}

/// The type of what an expression of TypeScript or Rust makes, where it says so:
/// `new Store()`, `value as Store`, `Store { .. }` or `Store::open()`.
pub fn made<'a>(value: Node, s: &'a str) -> Option<&'a str> {
    let mut value = plain(value)?;
    // The type before the name of the function in `Store::open()`.
    let opened = |call: Node| {
        let f = call.part("function")?;
        let path = f.part("path").filter(|_| f.sort() == "scoped_identifier")?;
        Some(&s[path.byte_range()])
    };
    while value.sort() == "call_expression" {
        let ty = opened(value)?;
        // `std::io::stdin()` gives something of the library.
        if dotted(ty) == LIBRARY {
            return Some(LIBRARY);
        }
        // The members of what is in one of these can be called on it directly.
        if !matches!(bare(ty), "Arc" | "Rc" | "Box") {
            return bare(ty)
                .starts_with(|c: char| c.is_uppercase())
                .then_some(ty);
        }
        value = plain(value.part("arguments")?.named_child(0)?)?;
    }
    match value.sort() {
        "new_expression" => value.part("constructor").map(|made| &s[made.byte_range()]),
        "struct_expression" => value.part("name").map(|made| &s[made.byte_range()]),
        // `value as Store`.
        "as_expression" | "satisfies_expression" => value
            .named_child(1)
            .map(|ty| &s[ty.byte_range()])
            .filter(|ty| !matches!(*ty, "any" | "unknown")),
        _ => None,
    }
}

/// The type of what the call at the beginning of `value` makes, where more
/// calls follow on it: `Store` for `Store::open().with(1)`. That is what most
/// of these return again, though it is not certain. A type of a library gives
/// nothing of the project.
fn begun<'a>(mut value: Node, s: &'a str) -> Option<(&'a str, bool)> {
    /// How many calls are followed back at most. This is asked at every call of
    /// a chain, and one written by a tool may have many thousands.
    const FAR: usize = 1000;
    let mut sure = true;
    for _ in 0..FAR {
        if let Some(ty) = made(value, s) {
            return Some((dotted(ty), sure));
        }
        value = plain(value)?;
        if value.sort() != "call_expression" {
            return None;
        }
        let mut f = value.part("function")?;
        if f.sort() == "generic_function" {
            f = f.part("function")?;
        }
        value = f.part("value").or_else(|| f.part("object"))?;
        sure = false;
    }
    None
}

/// What a call is made on that is made on what `value` gives, which is no name.
pub fn unnamed(value: Node, own: Option<&str>, s: &str) -> Said {
    let Some((ty, sure)) = begun(value, s) else {
        let first = s[value.byte_range()].trim_start_matches(['(', '*', '&']);
        let first = first
            .split(|c: char| !(c.is_alphanumeric() || c == '_'))
            .next();
        return match first {
            Some("self" | "this") => Said::Held,
            _ => Receiver::Unknown.into(),
        };
    };
    let ty = if ty == "Self" { own.unwrap_or("") } else { ty };
    match Receiver::of(ty) {
        Receiver::Type(ty) if !sure => Receiver::Likely(ty),
        on => on,
    }
    .into()
}

/// What a call through a path of Rust is made on, `Store::open()` or
/// `store::open()`. `own` is the type the calling function is a member of.
pub fn through(mut path: Node, own: Option<&str>, s: &str) -> Said {
    // `Vec::<u8>::new()` and `<Store as Load>::load()`.
    while matches!(
        path.sort(),
        "generic_type" | "bracketed_type" | "qualified_type"
    ) {
        let Some(inner) = path.part("type").or_else(|| path.named_child(0)) else {
            break;
        };
        path = inner;
    }
    let (at, path) = (path, &s[path.byte_range()]);
    if path == "Self" {
        return own
            .map_or(Receiver::Unknown, |own| Receiver::Likely(own.to_owned()))
            .into();
    }
    let depth = match path.starts_with("self") || path.starts_with("super") {
        true => crate::parse::inline(at),
        false => 0,
    };
    match crate::modules::outside(path, depth) {
        Some(path) => Said::Path(path),
        None => Receiver::HERE.into(),
    }
}

/// Whether a call on a member is linked where the type that has the member is
/// declared in another file. It is not in the languages that are mostly written
/// without types, or in which a file seldom uses the members of another's types.
fn elsewhere(tongue: Tongue) -> bool {
    !matches!(tongue, Tongue::Script | Tongue::Python | Tongue::Zig)
}

/// The types of the members in a file, once it is read, for calls in others.
pub fn known_elsewhere(tongue: Tongue, typing: &mut Typing) -> Fields {
    match elsewhere(tongue) {
        true => std::mem::take(&mut typing.fields),
        false => Fields::new(),
    }
}

/// Settles the calls of a file once all of it is read, so that every name and
/// every member is known. Calls that can go to no function of the project are
/// dropped. Returns the modules in crates of Rust that are called into.
pub fn settle(
    path: &str,
    tongue: Tongue,
    functions: &mut Functions,
    file: &FileStructure,
) -> Vec<String> {
    let names = Names::new(path, tongue, functions, file);
    let mut through = Vec::new();
    for function in functions.values_mut() {
        for call in std::mem::take(&mut function.read) {
            // The last byte of the call, which is where its name is known.
            let at = function.start + call.site[3] - 1;
            let site = Site::new(&call.site);
            let (name, on) = names.receiver(call, at, &function.name);
            match &on {
                Receiver::Foreign => continue,
                // Most calls on something are like `list.push(x)`.
                Receiver::Unknown if common(Some(tongue), &name) => continue,
                Receiver::Package(module) | Receiver::Module(module)
                    if tongue == Tongue::Rust && crate::modules::of_crate(module) =>
                {
                    through.push(module.clone());
                }
                _ => (),
            }
            function.calls.push(Call(name, site, on));
        }
    }
    through.sort();
    through.dedup();
    through
}

/// The names of a file that has been read, by which its calls are settled.
struct Names<'a> {
    tongue: Tongue,
    file: &'a FileStructure,
    /// The types that this file gives members to.
    owners: HashSet<String>,
    /// The functions of this file that are members, each after what it is a member
    /// of.
    members: HashSet<(String, String)>,
    /// The functions of this file that are no members.
    free: HashSet<String>,
    /// Whether a name can only come from the file itself or an import. A file
    /// of JavaScript without any imports is an exception: it may share names
    /// with others through the page they are loaded in.
    apart: bool,
}

/// Whether a module is named by its path from the file, `./a`, and so is
/// certainly in the project.
fn relative(module: &str) -> bool {
    module.starts_with('.')
}

/// Whether a module of TypeScript or JavaScript is named by its path in the
/// project and not by the name of a package.
fn by_path(module: &str) -> bool {
    relative(module) || crate::modules::alias(module).is_some()
}

impl<'a> Names<'a> {
    fn new(path: &str, tongue: Tongue, functions: &Functions, file: &'a FileStructure) -> Self {
        let mut owners = HashSet::default();
        let mut members = HashSet::default();
        let mut free = HashSet::default();
        for function in functions.values() {
            match function.of.as_str() {
                INNER => (),
                "" | STATIC => {
                    free.insert(function.name.clone());
                }
                of => {
                    owners.insert(of.to_owned());
                    members.insert((of.to_owned(), function.name.clone()));
                }
            }
        }
        let shares = (path.ends_with(".js") || path.ends_with(".cjs"))
            && file.heritage.imports.is_empty()
            && file.heritage.brought.is_empty();
        Names {
            tongue,
            file,
            owners,
            members,
            free,
            apart: !shares,
        }
    }

    /// What a call is made on, and the name it calls, which may have been imported
    /// under another one. The call ends at the byte `at` within the function
    /// called `around`.
    fn receiver(&self, call: Read, at: usize, around: &str) -> (String, Receiver) {
        let Read { name, on, .. } = call;
        // In the languages of `named` a call on nothing is told as one on `this`.
        let alone = match &on {
            Said::Settled(Receiver::Nothing) | Said::Provided(_) => true,
            Said::Settled(Receiver::Likely(_)) => crate::named::by_name(Some(self.tongue)),
            _ => false,
        };
        if alone && let Some(key) = self.file.refs.enclosed(&name, at) {
            return (name, Receiver::Function(key.to_owned()));
        }
        let on = match on {
            Said::Settled(Receiver::Nothing) => {
                return match self.tongue {
                    Tongue::Script => self.alone_in_script(name),
                    Tongue::Rust => self.alone_in_rust(name),
                    _ => (name, Receiver::Nothing),
                };
            }
            Said::Provided(own) => {
                let own = own.filter(|own| self.members.contains(&(own.clone(), name.clone())));
                return (name, own.map_or(Receiver::HERE, Receiver::Likely));
            }
            Said::Settled(Receiver::Unknown) => return (name, Receiver::Unknown),
            Said::Settled(on) => on,
            // An object has no other members than those it is written with and
            // those that are assigned to it.
            Said::Object(object) => {
                let member = (object, name);
                let on = match self.members.contains(&member) {
                    true => Receiver::Likely(member.0),
                    false => Receiver::Foreign,
                };
                return (member.1, on);
            }
            Said::Name(on) => self.named(&on),
            // A member of an imported module is found by way of the imports.
            Said::MemberOf(on) if self.file.heritage.imports.contains_key(&on) => Receiver::Foreign,
            Said::Held if name != around => return (name, Receiver::Unknown),
            Said::Held => Receiver::Foreign,
            Said::MemberOf(_) => Receiver::Unknown,
            Said::Path(path) => self.path(&path),
            Said::Field(owner, field) => match self.field(&owner, &field) {
                Some(ty) => Receiver::of(ty),
                // `self.inner.len()` within `len` is handed on to something else.
                // If it went to the same type again, that would be known.
                None if self.tongue == Tongue::Rust && name == around => Receiver::Foreign,
                None if elsewhere(self.tongue) && !self.file.refs.has_type(bare(&owner)) => {
                    return (name, Receiver::Field(bare(&owner).to_owned(), field));
                }
                None => Receiver::Unknown,
            },
            Said::FieldOrType(owner, ty) => Receiver::of(self.field(&owner, &ty).unwrap_or(&ty)),
        };
        // A type is known as it is written, and may itself be a name that was
        // imported under another one.
        (name, self.of_type(on))
    }

    /// Settles a call by a name alone in TypeScript or JavaScript. An imported
    /// function is called by the name it is declared with, and one of a package
    /// or of the language itself is not the project's.
    fn alone_in_script(&self, name: String) -> (String, Receiver) {
        match self.file.heritage.imports.get(&name) {
            Some((module, original)) => {
                let whole = matches!(original.as_str(), "*" | "=" | "default");
                let name = if whole { name } else { original.clone() };
                (name, Receiver::Module(module.clone()))
            }
            // `const run = once(...)` is not a function `run` of another file.
            None if !self.free.contains(&name)
                && (self.apart || self.file.refs.declares(&name)) =>
            {
                (name, Receiver::Foreign)
            }
            None => (name, Receiver::Nothing),
        }
    }

    /// Settles a call by a name alone in Rust. Such a name is declared in the file
    /// or imported, unless everything is imported from some module.
    fn alone_in_rust(&self, name: String) -> (String, Receiver) {
        let imports = &self.file.heritage.imports;
        if let Some((module, original)) = imports.get(&name) {
            return (original.clone(), self.module(module, true));
        }
        let on = if self.free.contains(&name) {
            Receiver::HERE
        } else if imports.contains_key("*") {
            Receiver::Nothing
        } else {
            Receiver::Foreign
        };
        (name, on)
    }

    /// What a call of something in the module of Rust with this path is made on.
    /// `imported` says that the path is the one of an import, and so not from
    /// another import.
    fn module(&self, path: &str, imported: bool) -> Receiver {
        let (first, rest) = path.split_once("::").unwrap_or((path, ""));
        if standard(first) {
            return Receiver::Foreign;
        }
        if matches!(first, "crate" | "self" | "super") {
            return Receiver::Module(path.to_owned());
        }
        if !imported && let Some((module, name)) = self.file.heritage.imports.get(first) {
            let mark = if rest.is_empty() { "" } else { "::" };
            return self.module(&format!("{module}::{name}{mark}{rest}"), true);
        }
        if self.file.refs.holds(first) {
            return Receiver::HERE;
        }
        let ours = |item: &serde_json::Value| item["kind"] == "module" && item["name"] == first;
        if self.file.outline.iter().any(ours) {
            return Receiver::Module(format!("self::{path}"));
        }
        // Where everything is imported from some module, that may be how this one
        // came to be known.
        if self.file.heritage.imports.contains_key("*") {
            Receiver::Package(path.to_owned())
        } else {
            Receiver::Module(path.to_owned())
        }
    }

    /// The type of the member `name` of the type `owner`.
    fn field(&self, owner: &str, name: &str) -> Option<&str> {
        let fields = &self.file.typing.fields;
        let owner = owner.rsplit('.').next().unwrap_or(owner);
        let of = |owner: &str| fields.get(owner)?.get(name);
        // `List::Iterator` is declared as `Iterator` within `List`.
        let ty = of(owner).or_else(|| of(owner.rsplit_once("::")?.1))?;
        Some(ty)
    }

    /// What a call through this path of Rust is made on.
    fn path(&self, path: &str) -> Receiver {
        let first = path.split("::").next().unwrap_or("");
        let last = bare(path);
        // Types have a capital, but for those of the language like `u8`.
        #[rustfmt::skip]
        let small = matches!(
            last,
            "bool" | "char" | "str" | "u8" | "u16" | "u32" | "u64" | "u128" | "usize" | "i8"
                | "i16" | "i32" | "i64" | "i128" | "isize" | "f32" | "f64"
        );
        if standard(first) {
            Receiver::Foreign
        } else if small || last.starts_with(|c: char| c.is_uppercase()) {
            let (module, last) = match path.rsplit_once("::") {
                // `Kind::Open` is something of the type `Kind` and not of a module.
                Some((module, _)) if first.starts_with(|c: char| c.is_lowercase()) => {
                    (self.module(module, false), last)
                }
                Some(_) => return Receiver::of(last),
                None => match self.file.heritage.imports.get(path) {
                    Some((module, original)) => (self.module(module, true), original.as_str()),
                    None => return Receiver::of(last),
                },
            };
            match module {
                Receiver::Foreign => Receiver::Foreign,
                Receiver::Module(module) if crate::modules::of_crate(&module) => {
                    Receiver::Abroad(last.to_owned())
                }
                _ => Receiver::Type(last.to_owned()),
            }
        } else {
            self.module(path, false)
        }
    }

    /// What a call on a name is made on that is nothing local.
    fn named(&self, name: &str) -> Receiver {
        if let Some((module, original)) = self.file.heritage.imports.get(name) {
            let ty = match (self.tongue, original.as_str()) {
                (Tongue::Rust, _) => return Receiver::Unknown,
                (Tongue::Zig, original) if original != "*" => {
                    return Receiver::Likely(original.to_owned());
                }
                (Tongue::Script, "default") => name,
                (Tongue::Script, original) if !matches!(original, "*" | "=") => original,
                (Tongue::Python, original) if original != "*" => original,
                _ => return Receiver::Foreign,
            };
            // What is imported from the project may be a type or a value.
            return match relative(module) {
                true => Receiver::Likely(ty.to_owned()),
                false => Receiver::of(ty),
            };
        }
        // What has members but is not declared is a `namespace` of TypeScript.
        if self.file.refs.declares(name) || self.owners.contains(name) {
            return Receiver::Likely(name.to_owned());
        }
        // The name may be declared in another file of the package or in a header, or
        // a pattern of Rust may have bound it. Elsewhere it is `console` or the
        // like, which the language provides.
        Receiver::Unknown
    }

    /// What a call on something of a type is made on, which this file may have
    /// imported under another name.
    fn of_type(&self, on: Receiver) -> Receiver {
        // In these languages a file declares or imports every name that the
        // language does not provide, as it does `Map`.
        let whole = matches!(self.tongue, Tongue::Script | Tongue::Python | Tongue::Zig);
        let (ty, sure) = match &on {
            Receiver::Type(ty) => (ty, true),
            Receiver::Likely(ty) => (ty, false),
            Receiver::Unknown if whole => return Receiver::Foreign,
            _ => return on,
        };
        let called = |ty: &str| match sure {
            true => Receiver::Type(ty.to_owned()),
            false => Receiver::Likely(ty.to_owned()),
        };
        // `x: store.Store` is what the module `store` calls `Store`.
        if let Some((module, name)) = ty.rsplit_once('.') {
            // Scripts mostly name a package so, whose types are not the project's.
            let ours =
                |(from, _): &(String, String)| self.tongue != Tongue::Script || by_path(from);
            return match !whole || self.file.heritage.imports.get(module).is_some_and(ours) {
                true => called(name),
                false => self.of_type(called(name)),
            };
        }
        if let Some((module, original)) = self.file.heritage.imports.get(ty) {
            let root = module.split([':', '.', '/']).next().unwrap_or("");
            if matches!(self.tongue, Tongue::Zig | Tongue::Rust) && standard(root) {
                return Receiver::Foreign;
            }
            // A file of Zig that is imported as a whole is a struct with the
            // name of the file.
            if self.tongue == Tongue::Zig && original == "*" {
                let stem = module.rsplit('/').next().unwrap_or(module);
                return called(stem.strip_suffix(".zig").unwrap_or(stem));
            }
            if !matches!(original.as_str(), "*" | "=" | "default") {
                return called(original);
            }
        } else if sure && whole && !self.file.refs.declares(ty) && !self.owners.contains(ty) {
            return Receiver::Foreign;
        }
        on
    }
}

/// Whether the language or its usual libraries give every file a function of this
/// name. A call by the name alone means that one, unless the file has or imports
/// another: a `printf` in some other file is not the one that is called.
pub fn provided(path: &str, name: &str) -> bool {
    #[rustfmt::skip]
    let names: &[&str] = match path.rsplit('.').next() {
        // `List(1)` makes something of a type and calls no function `List`.
        Some("scala") if crate::named::typelike(name) => return true,
        Some("scala") => &[
            "assert", "assume", "identity", "implicitly", "locally", "print", "println", "require",
            "summon",
        ],
        Some("rb") => &[
            "alias_method", "attr_accessor", "attr_reader", "attr_writer", "extend", "format",
            "include", "lambda", "loop", "module_function", "prepend", "private", "proc",
            "protected", "public", "puts", "raise", "require",
        ],
        Some("kt" | "kts") => &["assert", "check", "error", "print", "println", "require"],
        Some("swift") => &[
            "XCTAssert", "XCTAssertEqual", "XCTAssertFalse", "XCTAssertNil", "XCTAssertNoThrow",
            "XCTAssertNotEqual", "XCTAssertNotNil", "XCTAssertThrowsError", "XCTAssertTrue",
            "XCTFail", "XCTUnwrap", "fatalError", "precondition", "preconditionFailure", "print",
        ],
        _ if crate::languages::tongue(path) == Some(Tongue::C) => &[
            "abort", "atoi", "calloc", "exit", "fclose", "fflush", "fgets", "fopen", "fprintf",
            "fputs", "fread", "free", "fseek", "fwrite", "getenv", "malloc", "memcmp", "memcpy",
            "memmove", "memset", "perror", "printf", "puts", "qsort", "realloc", "snprintf",
            "sprintf", "sscanf", "strchr", "strcmp", "strcpy", "strdup", "strerror", "strlen",
            "strncmp", "strncpy", "strrchr", "strstr", "strtol", "vsnprintf",
        ],
        _ => return false,
    };
    names.contains(&name)
}

/// Whether the built-in types and the usual libraries of a language have members
/// of this name. A call to one of these on something of an unknown type is
/// hardly ever a call to a function of the project.
pub fn common(tongue: Option<Tongue>, name: &str) -> bool {
    #[rustfmt::skip]
    let names: &[&str] = match tongue {
        Some(Tongue::Script) => &[
            "add", "addEventListener", "all", "append", "appendChild", "apply", "assign", "at",
            "bind", "blur", "call", "catch", "charAt", "charCodeAt", "clear", "click", "close",
            "concat", "contains", "debug", "decode", "delete", "dispatchEvent", "encode", "end",
            "endsWith", "entries", "error", "every", "exec", "fill", "filter", "finally", "find",
            "findIndex", "findLast", "flat", "flatMap", "focus", "forEach", "from", "get",
            "getAttribute", "getItem", "has", "includes", "indexOf", "info", "insertBefore",
            "join", "json", "keys", "lastIndexOf", "localeCompare", "log", "map", "match",
            "matchAll", "max", "min", "next", "normalize", "now", "observe", "of", "off", "on",
            "once", "open", "padEnd", "padStart", "parse", "pop", "postMessage", "preventDefault",
            "push", "querySelector", "querySelectorAll", "race", "read", "reduce", "reduceRight",
            "reject", "remove", "removeAttribute", "removeChild", "removeEventListener",
            "removeItem", "repeat", "replace", "replaceAll", "resolve", "return", "reverse",
            "search", "send", "set", "setAttribute", "setItem", "shift", "slice", "some", "sort",
            "splice", "split", "startsWith", "stopPropagation", "stringify", "subarray",
            "substring", "test", "text", "then", "throw", "toFixed", "toISOString", "toJSON",
            "toLowerCase", "toString", "toUpperCase", "toggle", "trim", "trimEnd", "trimStart",
            "unshift", "valueOf", "values", "warn", "write",
        ],
        Some(Tongue::Python) => &[
            "add", "append", "clear", "close", "copy", "count", "decode", "discard", "encode",
            "endswith", "extend", "find", "format", "get", "index", "insert", "isdigit", "items",
            "join", "keys", "lower", "lstrip", "open", "pop", "popitem", "read", "readline",
            "readlines", "remove", "replace", "reverse", "rstrip", "seek", "setdefault", "sort",
            "split", "splitlines", "startswith", "strip", "title", "update", "upper", "values",
            "write",
        ],
        Some(Tongue::Rust) => &[
            "and_then", "as_bytes", "as_deref", "as_mut", "as_ref", "as_slice", "as_str", "borrow",
            "borrow_mut", "chain", "chars", "clear", "clone", "cloned", "cmp", "default", "deref",
            "from", "from_iter", "from_str", "try_from", "try_into", "collect", "contains",
            "contains_key", "copied", "count", "dedup", "drain", "ends_with", "entry", "enumerate",
            "eq", "expect", "extend", "filter", "filter_map", "find", "first", "flat_map",
            "flatten", "fmt", "fold", "get", "get_mut", "hash", "insert", "into", "into_iter",
            "is_empty", "is_none", "is_some", "iter", "iter_mut", "join", "keys", "last", "len",
            "lines", "lock", "map", "map_err", "max", "min", "next", "ok", "ok_or", "or_default",
            "or_insert", "or_insert_with", "parse", "pop", "position", "push", "push_str", "read",
            "remove", "replace", "retain", "rev", "skip", "sort", "sort_by", "split",
            "starts_with", "sum", "take", "to_owned", "to_string", "to_vec", "trim", "truncate",
            "unwrap", "unwrap_or", "unwrap_or_default", "unwrap_or_else", "values", "write", "zip",
        ],
        Some(Tongue::Go) => &[
            "Add", "Close", "Do", "Done", "Err", "Error", "Fatal", "Fatalf", "Get", "Len", "Lock",
            "Printf", "Println", "RLock", "RUnlock", "Read", "Set", "String", "Unlock", "Value",
            "Wait", "Write",
        ],
        Some(Tongue::C) => &[
            "at", "back", "begin", "c_str", "clear", "count", "data", "emplace", "emplace_back",
            "empty", "end", "erase", "find", "front", "get", "insert", "length", "pop_back",
            "push_back", "release", "reserve", "reset", "resize", "size", "substr", "swap",
        ],
        Some(Tongue::Zig) => &[
            "addOne", "alloc", "allocator", "append", "appendAssumeCapacity", "appendSlice", "at",
            "capacity", "clearRetainingCapacity", "clone", "close", "contains", "count", "create",
            "deinit", "destroy", "dupe", "dupeZ", "ensureTotalCapacity", "eql", "fetchRemove",
            "flush", "format", "free", "get", "getEntry", "getLast", "getOrPut", "getPtr", "init",
            "insert", "items", "iterator", "join", "keys", "len", "lock", "next", "open",
            "orderedRemove", "pop", "print", "put", "putNoClobber", "read", "readAll", "reader",
            "remove", "reset", "resize", "slice", "swapRemove", "toOwnedSlice", "unlock", "values",
            "write", "writeAll", "writeByte", "writer",
        ],
        Some(Tongue::Jvm) => &[
            "accept", "add", "addAll", "also", "any", "append", "apply", "asSequence", "build",
            "clear", "close", "collect", "contains", "containsKey", "copy", "count", "create", "delete",
            "equals", "execute", "filter", "filterIsInstance", "find", "first", "flatMap", "forEach", "format", "get",
            "getClass", "getKey", "getMessage", "getName", "getOrDefault", "getOrElse", "getValue",
            "hasNext", "hashCode", "indexOf", "init", "invoke", "isEmpty", "isNotEmpty",
            "iterator", "join", "keySet", "last", "launch", "length", "let", "map", "name", "next",
            "of", "offer", "orElse", "parse", "peek", "poll", "pop", "print", "println", "push",
            "put", "putAll", "read", "remove", "replace", "reset", "run", "set", "size", "sort",
            "split", "start", "startsWith", "stop", "stream", "submit", "substring", "take",
            "test", "toArray", "toInt", "toList", "toString", "trim", "update", "use", "value",
            "valueOf", "values", "wait", "with", "write",
        ],
        Some(Tongue::CSharp) => &[
            "Add", "AddRange", "Any", "Append", "AppendLine", "Clear", "Close", "Combine",
            "Compare", "CompareTo", "Contains", "ContainsKey", "Copy", "CopyTo", "Count", "Create",
            "Dequeue", "Dispose", "Enqueue", "Equals", "Execute", "First", "FirstOrDefault",
            "Format", "Get", "GetEnumerator", "GetHashCode", "GetType", "IndexOf", "Insert",
            "Invoke", "Join", "Last", "MoveNext", "Parse", "Pop", "Push", "Read", "Remove",
            "RemoveAt", "Replace", "Reset", "Run", "Select", "Set", "Sort", "Split", "Start",
            "StartsWith", "Stop", "Substring", "Sum", "ToArray", "ToList", "ToString", "Trim",
            "TryGetValue", "Update", "Wait", "Where", "Write", "WriteLine",
        ],
        Some(Tongue::Php) => &[
            "add", "all", "any", "close", "count", "create", "delete", "each", "execute", "fetch",
            "filter", "find", "first", "format", "get", "getMessage", "has", "isEmpty", "key",
            "map", "merge", "next", "prepare", "push", "query", "remove", "set", "toArray",
            "update", "valid", "values", "where", "write",
        ],
        Some(Tongue::Ruby) => &[
            "add", "all", "any?", "attributes", "call", "class", "clear", "close", "compact",
            "count", "create", "delete", "each", "each_with_index", "empty?", "fetch", "find",
            "first", "freeze", "get", "gsub", "id", "include?", "inspect", "is_a?", "join", "key?",
            "keys", "last", "length", "map", "match", "merge", "name", "new", "nil?", "open",
            "pop", "present?", "push", "read", "reject", "replace", "respond_to?", "run", "save",
            "select", "send", "size", "sort", "split", "start", "strip", "to_a", "to_h", "to_i",
            "to_s", "to_sym", "type", "update", "value", "values", "where", "write",
        ],
        Some(Tongue::Swift) => &[
            "add", "append", "cancel", "close", "compactMap", "contains", "count", "decode",
            "encode", "filter", "first", "flatMap", "forEach", "get", "hash", "index", "init",
            "insert", "joined", "load", "map", "next", "open", "read", "reduce", "remove",
            "removeAll", "removeFirst", "removeLast", "reset", "resume", "send", "set", "sorted",
            "split", "start", "stop", "store", "update", "write",
        ],
        None => &[],
    };
    names.contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_is_known_by_its_bare_name() {
        for (written, name) in [
            ("&mut Vec<T>", "Vec"),
            ("*pkg.Server", "Server"),
            ("Arc<Store>", "Store"),
            ("std::unique_ptr<Engine>", "Engine"),
            ("&'a Parser<'a>", "Parser"),
            ("Foo | undefined", "Foo"),
            ("null | Foo", "Foo"),
            ("\"store.Foo\"", "Foo"),
            ("const Table*", "Table"),
            ("[]Item", ""),
            ("*std.mem.Allocator", LIBRARY),
            ("const std::string&", LIBRARY),
            ("(a: number) => void", ""),
        ] {
            assert_eq!(bare(written), name, "{written}");
        }
    }
}

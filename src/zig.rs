//! How Zig is read.

use crate::parse::text;
use crate::terms::Terms;
use crate::walk::{At, Walk, around, dotted};
use tree_sitter::Node;

/// The name of the struct that a file is as a whole. Every file of Zig is a
/// struct, but only one with fields at its top level, or one that names itself
/// with `@This()`, is used as such. Its name is that of the file.
pub(crate) fn file_struct<'a>(path: &'a str, root: Node, s: &str) -> Option<&'a str> {
    let used_as_struct = |part: Node| match part.sort() {
        "container_field" => true,
        "variable_declaration" => part
            .named_child(part.named_child_count().saturating_sub(1))
            .is_some_and(|value| text(value, s).starts_with("@This")),
        _ => false,
    };
    if !root.named_children(&mut root.walk()).any(used_as_struct) {
        return None;
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    Some(name.rsplit_once('.').map_or(name, |(stem, _)| stem))
}

/// The module that `@import("a.zig")` names.
fn imported<'a>(call: Node, s: &'a str) -> Option<&'a str> {
    if call.sort() != "builtin_function" || text(call.named_child(0)?, s) != "@import" {
        return None;
    }
    let string = call.named_child(1)?.named_child(0)?;
    Some(text(string, s).trim_matches('"'))
}

/// The type of what an expression makes, where it says so: `Store.init(...)`
/// and `Store{ ... }`, also after `try`.
fn made<'a>(mut value: Node, s: &'a str) -> Option<&'a str> {
    if value.sort() == "try_expression" {
        value = value.named_child(0)?;
    }
    let made = match value.sort() {
        "call_expression" => {
            let object = value
                .part("function")
                .filter(|f| f.sort() == "field_expression")?
                .part("object")?;
            // `Queue(u8).init()`.
            object.part("function").unwrap_or(object)
        }
        "struct_initializer" | "initializer_list" => value.named_child(0)?,
        _ => return None,
    };
    let label = text(made, s);
    (made.sort() == "identifier" && label.starts_with(|c: char| c.is_uppercase())).then_some(label)
}

impl Walk<'_> {
    pub(crate) fn zig(&mut self, n: Node, above: Node, at: At) {
        let s = self.s;
        // The nodes that a local name may hold over.
        const SCOPES: [&str; 9] = [
            "block",
            "function_declaration",
            "test_declaration",
            "for_statement",
            "while_statement",
            "if_statement",
            "else_clause",
            "switch_case",
            "source_file",
        ];
        match n.sort() {
            "variable_declaration" => {
                let declares = n
                    .children(&mut n.walk())
                    .any(|child| matches!(child.sort(), "const" | "var"));
                let name = n.named_child(0).filter(|name| name.sort() == "identifier");
                let (Some(name), true) = (name, declares) else {
                    return self.each(n, at);
                };
                let value = n
                    .named_child(n.named_child_count() - 1)
                    .filter(|value| *value != name);
                if let Some(value) = value
                    && self.zig_import(n, name, value, at)
                {
                    return;
                }
                if !at.top && !at.class {
                    // The type of `var x: Store = ...` and of `const x = Store.init()`.
                    let ty = n
                        .part("type")
                        .map(|ty| text(ty, s))
                        .or_else(|| made(value?, s));
                    self.hide_as(name, around(n, &SCOPES), ty);
                    return self.skipping(n, name, at);
                }
                let kind = match value.map(|value| value.sort()) {
                    Some("struct_declaration" | "union_declaration" | "opaque_declaration") => {
                        "struct"
                    }
                    Some("enum_declaration" | "error_set_declaration") => "enum",
                    _ => "value",
                };
                let body = value.filter(|_| kind != "value");
                let (index, keyed) = self.declare(n, name, kind, body, n, at);
                let inner = at.in_declaration(index, keyed, kind == "struct");
                self.skipping(n, name, inner);
            }
            "function_declaration" => {
                let Some(name) = n.part("name") else {
                    return self.each(n, at);
                };
                let kind = if at.class { "method" } else { "function" };
                let of = self.whole.filter(|_| at.top);
                let (key, index) = self.function(n, name, n.part("body"), kind, of, at);
                let inner = At::in_function(&key, index);
                self.rest(n, "name", inner);
            }
            "test_declaration" => {
                // The name of a test is a string, `test "adds"`, or an identifier.
                let name = n.named_child(0).filter(|name| name.sort() != "block");
                let name = name.map(|name| match name.sort() {
                    "string" => name.named_child(0).unwrap_or(name),
                    _ => name,
                });
                let Some(name) = name else {
                    return self.each(n, at);
                };
                let body = n.named_child(n.named_child_count() - 1);
                // Nothing else can use a test by its name.
                let quiet = At { top: false, ..at };
                let (key, index) = self.function(n, name, body, "function", None, quiet);
                let inner = At::in_function(&key, index);
                if let Some(body) = body {
                    self.walk(body, n, inner);
                }
            }
            "container_field" => {
                if let Some(name) = n.part("name") {
                    // A member of the struct around it, or of the file.
                    if let Some(ty) = n.part("type") {
                        match self.whole.filter(|_| at.top) {
                            Some(of) => {
                                let member = text(name, s);
                                self.file.typing.field(of, member, text(ty, s));
                            }
                            None => self.field_type(name, text(ty, s), at),
                        }
                    }
                    self.declare(n, name, "field", None, n, at);
                }
                self.rest(n, "name", at);
            }
            "parameter" => {
                if let Some(name) = n.part("name") {
                    let ty = n.part("type").map(|ty| text(ty, s));
                    self.hide_as(name, around(n, &["function_declaration"]), ty);
                }
                self.rest(n, "name", at);
            }
            // An import that is given no name: `_ = @import("a.zig");`.
            "builtin_function" => {
                if let Some(module) = imported(n, s) {
                    self.file.heritage.bring(module, n, s);
                }
                self.each(n, at);
            }
            "payload" => {
                for name in n.named_children(&mut n.walk()) {
                    if name.sort() == "identifier" {
                        self.hide(name, Some(above));
                    }
                }
            }
            // `fn Queue(T: type) type { return struct { ... } }` makes a type that is
            // called as the function is.
            "struct_declaration" | "union_declaration" if above.sort() == "return_expression" => {
                self.each(n, At { class: true, ..at })
            }
            "error_set_declaration" => (),
            "call_expression" => self.any_function(n, "object", "member", at),
            "field_expression" => {
                let Some(object) = n.part("object") else {
                    return;
                };
                let label = text(n, s);
                if dotted(label) {
                    self.used(n, label, false, at);
                }
                self.walk(object, n, at);
            }
            "identifier" => self.used(n, text(n, s), false, at),
            _ => self.each(n, at),
        }
    }

    /// Declares what is imported as `name`, if other files can use it through this
    /// one.
    fn imported_for_others(&mut self, n: Node, name: Node, at: At) {
        if at.top && n.children(&mut n.walk()).any(|part| part.sort() == "pub") {
            self.declare(n, name, "value", None, n, at);
        }
    }

    /// Reads the declaration `n` of `name` as an import, and says whether it is
    /// nothing else.
    fn zig_import(&mut self, n: Node, name: Node, value: Node, at: At) -> bool {
        let s = self.s;
        let alias = text(name, s);
        let heritage = &mut self.file.heritage;
        // `const util = @import("util.zig");`
        if let Some(module) = imported(value, s) {
            heritage.bring(module, value, s);
            heritage.import_as(alias, module, "*");
            self.imported_for_others(n, name, at);
            return true;
        }
        if value.sort() != "field_expression" {
            return false;
        }
        let Some(member) = value.part("member") else {
            return false;
        };
        // `const Point = @import("util.zig").Point;`
        if let Some(object) = value.part("object")
            && let Some(module) = imported(object, s)
        {
            heritage.bring(module, object, s);
            heritage.import_as(alias, module, text(member, s));
            self.imported_for_others(n, name, at);
            return true;
        }
        // `const Store = types.Store;` gives another name to something that is
        // imported, and is a value of this file as well.
        if at.top {
            let mut head = value;
            while let Some(object) = head.part("object") {
                head = object;
            }
            if head.sort() == "identifier"
                && let Some((module, original)) = heritage.imports.get(text(head, s))
                && original == "*"
            {
                let module = module.clone();
                heritage.import_as(alias, &module, text(member, s));
            }
        }
        false
    }
}

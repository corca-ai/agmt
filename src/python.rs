//! How Python is read.

use crate::modules::below;
use crate::parse::text;
use crate::terms::Terms;
use crate::walk::{At, Walk, around, dotted};
use tree_sitter::Node;

/// The type of what an expression makes, where it says so: `Store()` makes a
/// `Store`, since only classes are written with a capital.
fn made<'a>(value: Node, s: &'a str) -> Option<&'a str> {
    let f = (value.sort() == "call")
        .then(|| value.part("function"))
        .flatten()?;
    let label = text(f, s);
    let name = label.rsplit('.').next().filter(|_| dotted(label))?;
    name.starts_with(|c: char| c.is_uppercase())
        .then_some(label)
}

/// The name that a file gives to what it imports, and what that is: `a` and `b.c`
/// for `b.c as a`.
fn imported<'a, 't>(name: Node<'t>, s: &'a str) -> (&'a str, Node<'t>) {
    let alias = name.part("alias").unwrap_or(name);
    (text(alias, s), name.part("name").unwrap_or(name))
}

impl<'a> Walk<'a> {
    pub(crate) fn python(&mut self, n: Node, above: Node, at: At) {
        let s: &'a str = self.s;
        match n.sort() {
            "import_statement" => {
                for name in n.children_by_field_name("name", &mut n.walk()) {
                    let (alias, module) = imported(name, s);
                    let heritage = &mut self.file.heritage;
                    heritage.bring(text(module, s), module, s);
                    heritage.import_as(alias, text(module, s), "*");
                }
            }
            "import_from_statement" => {
                let Some(from) = n.part("module_name") else {
                    return;
                };
                let (module, heritage) = (text(from, s), &mut self.file.heritage);
                heritage.bring(module, from, s);
                for name in n.children_by_field_name("name", &mut n.walk()) {
                    let (alias, original) = imported(name, s);
                    // What is imported may be a module itself.
                    heritage.bring(&below(module, text(original, s)), original, s);
                    heritage.import_as(alias, module, text(original, s));
                }
            }
            "future_import_statement" => (),
            "function_definition" => {
                let Some(name) = n.part("name") else {
                    return self.each(n, at);
                };
                let kind = if at.class { "method" } else { "function" };
                let (key, index) = self.function(n, name, n.part("body"), kind, None, at);
                let inner = At::in_function(&key, index);
                self.rest(n, "name", inner);
            }
            "class_definition" => {
                let Some(name) = n.part("name") else {
                    return self.each(n, at);
                };
                let span = if above.sort() == "decorated_definition" {
                    above
                } else {
                    n
                };
                let (index, _) = self.declare(n, name, "class", n.part("body"), span, at);
                if let Some(list) = n.part("superclasses") {
                    for base in list.named_children(&mut list.walk()) {
                        if matches!(base.sort(), "identifier" | "attribute") {
                            self.extends(index, base);
                        }
                    }
                }
                self.rest(n, "name", at.in_declaration(index, true, true));
            }
            "assignment"
                if (at.top || at.class)
                    && above.sort() == "expression_statement"
                    && n.part("left")
                        .is_some_and(|left| left.sort() == "identifier") =>
            {
                let left = n.part("left").unwrap();
                let kind = if at.class { "field" } else { "value" };
                // `store: Store` in a class gives the type of the member.
                if at.class
                    && let Some(ty) = n.part("type")
                {
                    self.field_type(left, text(ty, s), at);
                }
                let (index, keyed) = self.declare(n, left, kind, None, n, at);
                self.rest(n, "left", at.in_declaration(index, keyed, false));
            }
            // `self.store = Store()` and `self.store = store` give the type of
            // the member, where the type of the right side is known.
            "assignment"
                if n.part("left").is_some_and(|left| {
                    left.sort() == "attribute"
                        && left
                            .part("object")
                            .is_some_and(|object| matches!(text(object, s), "self" | "cls"))
                }) =>
            {
                let left = n.part("left").unwrap();
                let ty = n.part("type").map(|ty| text(ty, s).to_owned()).or_else(|| {
                    let right = n.part("right")?;
                    match right.sort() {
                        "identifier" => self
                            .file
                            .typing
                            .known(text(right, s), right.start_byte())
                            .map(str::to_owned),
                        _ => made(right, s).map(str::to_owned),
                    }
                });
                if let (Some(ty), Some(of), Some(member)) =
                    (ty, self.own(at), left.part("attribute"))
                {
                    self.file.typing.field(&of, text(member, s), &ty);
                }
                self.each(n, at);
            }
            "call" => self.any_function(n, "object", "attribute", at),
            "attribute" => {
                let label = text(n, s);
                if dotted(label) {
                    self.used(n, label, false, at);
                }
                if let Some(object) = n.part("object") {
                    self.walk(object, n, at);
                }
            }
            "keyword_argument" => self.rest(n, "name", at),
            "parameters" | "lambda_parameters" => self.parameters(n, above, at),
            "identifier" => {
                let binds = match above.sort() {
                    "assignment" | "augmented_assignment" | "for_statement" | "for_in_clause" => {
                        above.part("left") == Some(n)
                    }
                    "named_expression" => above.part("name") == Some(n),
                    "pattern_list" | "tuple_pattern" | "list_pattern" | "as_pattern_target"
                    | "nonlocal_statement" => true,
                    _ => false,
                };
                let function = around(n, &["function_definition", "lambda"]);
                // After `global LIMIT` the function assigns to the one of the file.
                let global = (function.map_or(0, |f| f.start_byte()), text(n, s));
                if above.sort() == "global_statement" {
                    self.global.insert(global);
                }
                if binds && !self.global.contains(&global) {
                    // The type of `x: Store = ...` and of `x = Store()`.
                    let ty = (above.sort() == "assignment")
                        .then(|| {
                            above
                                .part("type")
                                .map(|ty| text(ty, s))
                                .or_else(|| made(above.part("right")?, s))
                        })
                        .flatten();
                    self.hide_as(n, function, ty);
                } else {
                    self.used(n, text(n, s), false, at);
                }
            }
            _ => self.each(n, at),
        }
    }

    /// Reads the parameters of `function`, which are local to it.
    fn parameters(&mut self, n: Node, function: Node, at: At) {
        let s = self.s;
        let scope = Some(function);
        for child in n.named_children(&mut n.walk()) {
            match child.sort() {
                "identifier" => self.hide(child, scope),
                "default_parameter" | "typed_default_parameter" => {
                    if let Some(name) = child.part("name") {
                        let ty = child.part("type").map(|ty| text(ty, s));
                        self.hide_as(name, scope, ty);
                    }
                    self.rest(child, "name", at);
                }
                _ => {
                    // In `x: int`, `*args` and `**rest` the first name
                    // is the parameter.
                    let mut inner = child;
                    while inner.sort() != "identifier" {
                        let Some(next) = inner.named_child(0) else {
                            break;
                        };
                        inner = next;
                    }
                    let ty = child.part("type");
                    if inner.sort() == "identifier" {
                        self.hide_as(inner, scope, ty.map(|ty| text(ty, s)));
                    }
                    if let Some(ty) = ty {
                        self.walk(ty, child, at);
                    }
                }
            }
        }
    }
}

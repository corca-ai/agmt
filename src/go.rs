//! How Go is read.

use crate::members;
use crate::parse::text;
use crate::terms::Terms;
use crate::walk::{At, Walk, around};
use tree_sitter::Node;

/// The first parts of the paths of Go's own packages, and `C`, which stands for
/// C code. An import that begins with one of these is never the project's own.
#[rustfmt::skip]
pub const STANDARD: [&str; 46] = [
    "archive", "bufio", "bytes", "cmp", "compress", "container", "context", "crypto", "database",
    "debug", "embed", "encoding", "errors", "expvar", "flag", "fmt", "go", "hash", "html", "image",
    "index", "io", "iter", "log", "maps", "math", "mime", "net", "os", "path", "plugin", "reflect",
    "regexp", "runtime", "slices", "sort", "strconv", "strings", "sync", "syscall", "testing",
    "text", "time", "unicode", "unsafe", "C",
];

/// The name of a package that is imported without giving it one: the last part
/// of its path, without the version that may follow it.
pub fn package_name(module: &str) -> &str {
    let mut parts = module.rsplit('/');
    let mut last = parts.next().unwrap_or(module);
    if last.len() > 1 && last.starts_with('v') && last[1..].bytes().all(|b| b.is_ascii_digit()) {
        last = parts.next().unwrap_or(last);
    }
    let last = last.split('.').next().unwrap_or(last);
    last.strip_prefix("go-").unwrap_or(last)
}

/// Everything in a list, if there is one.
fn listed(list: Option<Node>) -> Vec<Node> {
    list.map(|list| list.named_children(&mut list.walk()).collect())
        .unwrap_or_default()
}

impl<'a> Walk<'a> {
    /// Whether a name stands for a package of Go's own in this file.
    fn is_standard(&self, package: &str) -> bool {
        let imported = self.file.heritage.imports.get(package);
        imported
            .is_some_and(|(module, _)| STANDARD.contains(&module.split('/').next().unwrap_or("")))
    }

    /// A type as it is written, or `LIBRARY` where it is from a package of Go's own:
    /// `bytes.Buffer` is not a `Buffer` of the project.
    fn written_type(&self, ty: Node) -> &'a str {
        let written = text(ty, self.s);
        let name = written.trim_start_matches(['*', '&']);
        match name.split_once('.') {
            Some((package, _)) if self.is_standard(package) => members::LIBRARY,
            _ => written,
        }
    }

    /// The type of what an expression makes, where it says so: `&Store{}`,
    /// `Store{}`, `new(Store)` and, by the custom of Go, `NewStore()`.
    fn made_type(&self, mut value: Node) -> Option<&'a str> {
        if value.sort() == "unary_expression" {
            value = value.part("operand")?;
        }
        match value.sort() {
            "composite_literal" => value.part("type").map(|ty| self.written_type(ty)),
            "call_expression" => {
                let f = value.part("function")?;
                let name = match f.sort() {
                    "identifier" => f,
                    "selector_expression" => f.part("field")?,
                    _ => return None,
                };
                // What a package of Go's own returns is of a type of its own.
                if let Some(package) = f.part("operand").map(|package| text(package, self.s))
                    && self.is_standard(package)
                {
                    return Some(members::LIBRARY);
                }
                let label = text(name, self.s);
                if label == "new" {
                    let made = value.part("arguments")?.named_child(0)?;
                    return Some(self.written_type(made));
                }
                let made = label
                    .strip_prefix("New")
                    .filter(|rest| rest.starts_with(|c: char| c.is_uppercase()))?;
                Some(made)
            }
            _ => None,
        }
    }

    pub(crate) fn go(&mut self, n: Node, above: Node, at: At) {
        let s = self.s;
        // The nodes that a local name may hold over.
        const SCOPES: [&str; 12] = [
            "block",
            "function_declaration",
            "method_declaration",
            "func_literal",
            "if_statement",
            "for_statement",
            "expression_switch_statement",
            "type_switch_statement",
            "expression_case",
            "type_case",
            "default_case",
            "communication_case",
        ];
        match n.sort() {
            "package_clause" => {
                if let Some(name) = n.named_child(0) {
                    self.file.heritage.package = text(name, s).to_owned();
                }
            }
            "import_spec" => {
                let Some(path) = n.part("path") else {
                    return;
                };
                let module = text(path, s).trim_matches(['"', '`']);
                let alias = match n.part("name") {
                    Some(name) if name.sort() == "package_identifier" => text(name, s),
                    // `import _` and `import .` leave no name to follow.
                    Some(_) => return,
                    None => package_name(module),
                };
                self.file.heritage.import_as(alias, module, "*");
            }
            "function_declaration" | "method_declaration" => {
                let Some(name) = n.part("name") else {
                    return self.each(n, at);
                };
                let kind = if n.sort() == "method_declaration" {
                    "method"
                } else {
                    "function"
                };
                // A method is a member of the type of its receiver.
                let of = n
                    .part("receiver")
                    .and_then(|list| list.named_child(0))
                    .and_then(|receiver| receiver.part("type"))
                    .map(|ty| members::bare(text(ty, s)));
                let (key, index) = self.function(n, name, n.part("body"), kind, of, at);
                let inner = At::in_function(&key, index);
                self.rest(n, "name", inner);
            }
            "type_spec" | "type_alias" => {
                let Some(name) = n.part("name") else {
                    return self.each(n, at);
                };
                let ty = n.part("type");
                let kind = match ty.map(|ty| ty.sort()) {
                    Some("struct_type") if n.sort() == "type_spec" => "struct",
                    Some("interface_type") if n.sort() == "type_spec" => "interface",
                    _ => "type",
                };
                let span = if above.sort() == "type_declaration" && above.named_child_count() == 1 {
                    above
                } else {
                    n
                };
                let body = ty.filter(|_| kind != "type");
                let (index, keyed) = self.declare(n, name, kind, body, span, at);
                self.rest(n, "name", at.in_declaration(index, keyed, true));
            }
            "const_spec" | "var_spec" => {
                let names: Vec<Node> = n.children_by_field_name("name", &mut n.walk()).collect();
                let mut inner = at;
                if at.top {
                    let span = if above.named_child_count() == 1 {
                        above
                    } else {
                        n
                    };
                    // Of several names, the first one that is not `_` stands
                    // for what the values use.
                    for name in names {
                        let (index, keyed) = self.declare(n, name, "value", None, span, at);
                        if inner.top && keyed {
                            inner = at.in_declaration(index, true, at.class);
                        }
                    }
                    inner.top = false;
                } else {
                    let ty = n.part("type").map(|ty| self.written_type(ty));
                    let values = listed(n.part("value"));
                    for (i, name) in names.into_iter().enumerate() {
                        let ty = ty.or_else(|| self.made_type(*values.get(i)?));
                        self.hide_as(name, around(n, &SCOPES), ty);
                    }
                }
                self.rest(n, "name", inner);
            }
            "field_declaration" if at.class => {
                let ty = n.part("type").map(|ty| self.written_type(ty));
                for name in n.children_by_field_name("name", &mut n.walk()) {
                    if let Some(ty) = ty {
                        self.field_type(name, ty, at);
                    }
                    self.declare(n, name, "field", None, n, at);
                }
                // `struct { http.Header }` has all members of that type.
                if n.part("name").is_none()
                    && let (Some(own), Some(ty)) = (self.type_around(at), n.part("type"))
                    && let Some((package, _)) = text(ty, s).trim_start_matches('*').split_once('.')
                    && let Some((module, _)) = self.file.heritage.imports.get(package)
                {
                    let embedded = (own, module.clone());
                    self.file.heritage.embedding.insert(embedded);
                }
                self.rest(n, "name", at);
            }
            "method_elem" => {
                if let Some(name) = n.part("name") {
                    self.declare(n, name, "method", None, n, at);
                }
                self.rest(n, "name", at);
            }
            "parameter_declaration" | "variadic_parameter_declaration" => {
                let scope = around(
                    n,
                    &["function_declaration", "method_declaration", "func_literal"],
                );
                let ty = n.part("type").map(|ty| self.written_type(ty));
                for name in n.children_by_field_name("name", &mut n.walk()) {
                    self.hide_as(name, scope, ty);
                }
                self.rest(n, "name", at);
            }
            "type_parameter_declaration" => self.rest(n, "name", at),
            // `a, b := f()`, `for i := range a` and `case v := <-c:`. With `=`
            // the last two assign to names that are declared elsewhere.
            "short_var_declaration" | "range_clause" | "receive_statement"
                if n.children(&mut n.walk()).any(|part| part.sort() == ":=") =>
            {
                // The right side is read before the name is hidden, since
                // `size := size(x)` still calls the function.
                self.rest(n, "left", at);
                if let Some(left) = n.part("left") {
                    let right = n.part("right");
                    let values = listed(right.filter(|_| n.sort() == "short_var_declaration"));
                    for (i, name) in left.named_children(&mut left.walk()).enumerate() {
                        if name.sort() == "identifier" {
                            let ty = values.get(i).and_then(|value| self.made_type(*value));
                            self.hide_as(name, around(n, &SCOPES), ty);
                        } else {
                            self.walk(name, left, at);
                        }
                    }
                }
            }
            // `switch v := x.(type)`.
            "type_switch_statement" => {
                if let Some(names) = n.part("alias") {
                    for name in names.named_children(&mut names.walk()) {
                        self.hide(name, Some(n));
                    }
                }
                self.rest(n, "alias", at);
            }
            "call_expression" => self.any_function(n, "operand", "field", at),
            "selector_expression" => {
                let operand = n.part("operand");
                if let (Some(operand), Some(field)) = (operand, n.part("field"))
                    && operand.sort() == "identifier"
                {
                    let label = format!("{}.{}", text(operand, s), text(field, s));
                    self.used(n, &label, false, at);
                }
                if let Some(operand) = operand {
                    self.walk(operand, n, at);
                }
            }
            "qualified_type" => {
                if let (Some(package), Some(name)) = (n.part("package"), n.part("name")) {
                    let label = format!("{}.{}", text(package, s), text(name, s));
                    self.used(n, &label, true, at);
                }
            }
            "keyed_element" => {
                // The key in `Point{X: 1}` is a field and not the use of a name.
                let key = n.part("key");
                let named = key.is_some_and(|key| {
                    key.named_child_count() == 1
                        && key.named_child(0).is_some_and(|k| k.sort() == "identifier")
                });
                if named {
                    self.rest(n, "key", at);
                } else {
                    self.each(n, at);
                }
            }
            "type_identifier" => self.used(n, text(n, s), true, at),
            "identifier" => self.used(n, text(n, s), false, at),
            _ => self.each(n, at),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_package_is_called_by_the_end_of_its_path() {
        for path in [
            "x.com/yaml",
            "x.com/yaml/v2",
            "gopkg.in/yaml.v3",
            "x.com/go-yaml",
        ] {
            assert_eq!(super::package_name(path), "yaml", "{path}");
        }
        assert_eq!(super::package_name("x.com/vault"), "vault");
    }
}

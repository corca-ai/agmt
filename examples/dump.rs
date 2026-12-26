//! Prints the syntax tree of a file, to see what a grammar calls the parts of
//! a program: `cargo run --example dump <extension> <file>`.

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, extension, file] = &args[..] else {
        eprintln!("Usage: dump <extension> <file>");
        std::process::exit(2)
    };
    let lang: tree_sitter::Language = match extension.as_str() {
        "py" => tree_sitter_python::LANGUAGE.into(),
        "go" => tree_sitter_go::LANGUAGE.into(),
        "c" => tree_sitter_c::LANGUAGE.into(),
        "cpp" => tree_sitter_cpp::LANGUAGE.into(),
        "zig" => tree_sitter_zig::LANGUAGE.into(),
        "rs" => tree_sitter_rust::LANGUAGE.into(),
        "ts" => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        "tsx" => tree_sitter_typescript::LANGUAGE_TSX.into(),
        "java" => tree_sitter_java::LANGUAGE.into(),
        "kt" => tree_sitter_kotlin_ng::LANGUAGE.into(),
        "scala" => tree_sitter_scala::LANGUAGE.into(),
        "cs" => tree_sitter_c_sharp::LANGUAGE.into(),
        "php" => tree_sitter_php::LANGUAGE_PHP.into(),
        "rb" => tree_sitter_ruby::LANGUAGE.into(),
        "swift" => tree_sitter_swift::LANGUAGE.into(),
        _ => {
            eprintln!("There is no grammar here for the extension {extension}.");
            std::process::exit(2)
        }
    };
    let source = std::fs::read_to_string(file).unwrap();
    let mut parser = tree_sitter::Parser::new();
    parser.set_language(&lang).unwrap();
    let tree = parser.parse(&source, None).unwrap();
    show(tree.root_node(), None, 0, &source);
}

/// Prints a node and everything below it, indented by its depth.
fn show(n: tree_sitter::Node, field: Option<&str>, depth: usize, s: &str) {
    if !n.is_named() {
        return;
    }
    let text = &s[n.byte_range()];
    let short: String = text.chars().take(40).collect::<String>().replace('\n', "⏎");
    println!(
        "{}{}{} «{}»",
        "  ".repeat(depth),
        field.map(|f| format!("{f}: ")).unwrap_or_default(),
        n.kind(),
        short
    );
    let mut cursor = n.walk();
    if cursor.goto_first_child() {
        loop {
            show(cursor.node(), cursor.field_name(), depth + 1, s);
            if !cursor.goto_next_sibling() {
                break;
            }
        }
    }
}

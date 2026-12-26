//! Prepares two things for the program: a name for this build, and the page.

use std::hash::{Hash, Hasher};
use std::path::PathBuf;

fn main() {
    name_the_build();
    embed_the_page();
}

/// Makes a name from the source of the program. What an analysis keeps on
/// disk is only good for the build that made it, so another build must not
/// take it for its own.
fn name_the_build() {
    let mut files: Vec<_> = std::fs::read_dir("src")
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    files.push("Cargo.lock".into());
    files.sort();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    for file in &files {
        file.hash(&mut hasher);
        std::fs::read(file).unwrap_or_default().hash(&mut hasher);
    }
    println!("cargo:rustc-env=AGMT_BUILD={:016x}", hasher.finish());
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=Cargo.lock");
}

/// Writes `page.rs` with the files of the page, which `serve.rs` includes.
/// `npm run build` makes these files and has to run first. Without them the
/// analyser can still be built and tested.
fn embed_the_page() {
    let root = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let page =
        ["index.html", "style.css", "app.js"].map(|name| (name, root.join("web").join(name)));
    let mut source = String::from("static PAGE: &[(&str, &[u8])] = &[\n");
    if page.iter().all(|(_, path)| path.exists()) {
        for (name, path) in &page {
            source += &format!("    ({name:?}, include_bytes!({path:?})),\n");
        }
    } else {
        println!("cargo:warning=built without the page: run `npm run build` first");
    }
    source += "];\n";
    for (_, path) in &page {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let out = PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(out.join("page.rs"), source).unwrap();
}

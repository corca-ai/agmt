//! How this program runs Git, the source of all it knows of a repository.

use std::process::{Child, Command, Output, Stdio};
use std::sync::Mutex;

/// The name of the tree without files, which every Git knows.
pub const NOTHING: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// A call of Git whose answer does not depend on the settings of the user,
/// and which writes nothing. Without the first variable, Git would save in the
/// index what it finds out about the files on the way. Without the second, it
/// would fetch what a partial clone lacks into the repository, one file at a
/// time, which takes hours for a long history.
pub fn command() -> Command {
    let mut git = Command::new("git");
    git.env("GIT_OPTIONAL_LOCKS", "0");
    git.env("GIT_NO_LAZY_FETCH", "1");
    for setting in [
        "core.quotePath=false",
        "diff.autoRefreshIndex=false",
        "diff.interHunkContext=0",
        "log.diffMerges=separate",
        "log.showSignature=false",
    ] {
        git.args(["-c", setting]);
    }
    git
}

/// Starts a Git, and no two at the same moment. On macOS a pipe that one thread
/// is making is passed on to what another starts just then. That Git would hold
/// the pipe open, and who reads from it would wait until that one ends too.
pub fn start(git: &mut Command) -> std::io::Result<Child> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    git.spawn()
}

fn answer(args: &[&str], errors: Stdio) -> std::io::Result<Output> {
    let mut git = command();
    git.args(args).stdin(Stdio::null());
    start(git.stdout(Stdio::piped()).stderr(errors))?.wait_with_output()
}

/// What Git answers. If it fails there is no city to make, so the program
/// ends with the message of Git.
pub fn git(args: &[&str]) -> String {
    let why = match answer(args, Stdio::piped()) {
        Ok(out) if out.status.success() => return text(out.stdout),
        Ok(out) => text(out.stderr),
        Err(error) => format!("git could not be run: {error}"),
    };
    eprintln!("{}", why.trim());
    std::process::exit(1)
}

/// What Git answers, or nothing if it fails, for a question that may well
/// have no answer.
pub fn quiet(args: &[&str]) -> Option<String> {
    let out = answer(args, Stdio::null()).ok()?;
    out.status.success().then(|| text(out.stdout))
}

/// The output of Git as text. The name of a file may be any bytes. Bytes
/// that are not UTF-8 are written as octal digits, so that two different
/// names stay different.
pub fn text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|error| {
        let mut out = String::new();
        for chunk in error.as_bytes().utf8_chunks() {
            out.push_str(chunk.valid());
            out.extend(chunk.invalid().iter().map(|byte| format!("\\{byte:03o}")));
        }
        out
    })
}

/// Whether this is the whole name of a commit. Nothing else that comes from
/// a request is handed to Git, since a word like `--output` would be taken
/// as an option.
pub fn is_commit_name(name: &str) -> bool {
    name.len() == 40 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

#[test]
fn names_that_are_no_text() {
    assert_eq!(text("é.rs".into()), "é.rs");
    assert_eq!(text(b"a/\xb0\xa1.rs\0b".to_vec()), "a/\\260\\241.rs\0b");
}

//! The command line of agmt. Without `--write`, `--json` or `--serve` it shows
//! a repository in the browser (`open.rs`), which starts this same program
//! again with `--write` to make the city.

mod again;
mod analyse;
mod c;
mod climb;
mod compare;
mod git;
mod go;
mod history;
mod kept;
mod kotlin;
#[cfg(test)]
mod language_tests;
mod languages;
mod link;
mod members;
mod modules;
mod named;
mod open;
mod packages;
mod parse;
mod play;
mod progress;
mod python;
mod quick;
mod references;
mod serve;
mod shelf;
mod source;
mod store;
mod terms;
mod town;
mod walk;
mod workers;
mod zig;

use analyse::{Options, analyse};
use play::play;
use serde_json::json;

// An analysis makes and drops very many small objects, which this allocator
// does faster than those of the systems.
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

const USAGE: &str = "Usage: agmt [<folder> | <owner>/<name> | <address>] [--rev <commit>] [--history <commits>] [--name <city>] [--bind <address>] [--port <port>] [--no-open]
           Shows the city of a repository in the browser: of the one in this
           folder, of one in another folder, or of one on GitHub or at an
           address that begins with https://. Its history is made when the page
           asks for it, or at once with --history.
       agmt <folder> --write [--rev <commit>] [--history <commits>] [--name <city>] [--times]
           Writes the city into web/.
       agmt <folder> --json <file> [--rev <commit>] [--name <city>] [--times]
           Writes the city into one file.
       agmt --serve [--bind <address>] [--port <port>]
           Serves the cities in web/.";

/// Says what is wrong with the command line, and ends the program.
fn misused(why: &str) -> ! {
    eprintln!("{why}\n\n{USAGE}");
    std::process::exit(2)
}

/// The folder the program was started in. It may be gone, as when another
/// branch was checked out that does not have it.
fn here() -> std::path::PathBuf {
    std::env::current_dir().unwrap_or_else(|error| {
        eprintln!("The current folder cannot be read: {error}");
        std::process::exit(1)
    })
}

/// Has the parsers use the same allocator. They are written in C and would
/// otherwise use that of the system.
fn share_allocator() {
    use libmimalloc_sys::{mi_free, mi_malloc, mi_realloc, mi_zalloc};
    unsafe extern "C" fn calloc(count: usize, size: usize) -> *mut std::ffi::c_void {
        // SAFETY: `mi_zalloc` may be called with any size.
        unsafe { mi_zalloc(count.saturating_mul(size)) }
    }
    // SAFETY: the four functions belong to one allocator, and no parser has
    // taken memory from another one yet.
    unsafe {
        tree_sitter::set_allocator(
            Some(mi_malloc),
            Some(calloc),
            Some(mi_realloc),
            Some(mi_free),
        );
    }
}

fn main() {
    share_allocator();
    let mut options = Options {
        commit: None,
        name: None,
        json: None,
        times: false,
        history: None,
        unlisted: false,
        now: None,
    };
    let mut repo = None;
    let mut serving = false;
    let (mut writing, mut show) = (false, true);
    let (mut bind, mut port) = (None, None);
    let mut args = std::env::args_os().skip(1);
    while let Some(arg) = args.next() {
        let name = arg.to_string_lossy();
        let mut value = || {
            args.next()
                .unwrap_or_else(|| misused(&format!("{name} needs a value.")))
        };
        let word = |value: std::ffi::OsString| {
            value
                .into_string()
                .unwrap_or_else(|_| misused(&format!("The value of {name} is not text.")))
        };
        let not_a_number =
            || -> ! { misused(&format!("The value of {name} is not a number it takes.")) };
        match arg.to_str() {
            Some("--times") => options.times = true,
            Some("--write") => writing = true,
            // These two are not in the usage: the program gives them to
            // itself when it starts itself again.
            Some("--unlisted") => options.unlisted = true,
            Some("--progress") => progress::enable(),
            Some("--no-open") => show = false,
            Some("--help" | "-h") => {
                println!("{USAGE}");
                return;
            }
            Some("--version" | "-V") => {
                println!("agmt {}", env!("CARGO_PKG_VERSION"));
                return;
            }
            Some("--serve") => serving = true,
            Some("--bind") => bind = Some(word(value())),
            Some("--port") => {
                port = Some(
                    word(value())
                        .parse::<u16>()
                        .unwrap_or_else(|_| not_a_number()),
                );
            }
            Some("--rev") => options.commit = Some(word(value())),
            Some("--name") => options.name = Some(word(value())),
            Some("--history") => {
                options.history = Some(word(value()).parse().unwrap_or_else(|_| not_a_number()));
            }
            Some("--json") => {
                options.json = Some(here().join(value()));
            }
            Some(odd) if odd.starts_with('-') => misused(&format!("There is no option {odd}.")),
            _ if repo.is_some() => misused("Only one repository can be named."),
            _ => repo = Some(arg),
        }
    }
    // An option that would do nothing is refused. Otherwise `--serve <folder>`
    // would show other cities than the one of that folder.
    let making = writing || options.unlisted || options.json.is_some();
    let of_a_city = repo.is_some()
        || options.commit.is_some()
        || options.name.is_some()
        || options.history.is_some();
    if serving && (making || of_a_city || options.times || !show) {
        misused("--serve takes only --bind and --port.");
    }
    if making && (bind.is_some() || port.is_some() || !show) {
        misused("--write and --json start no server, so they take no --bind, --port or --no-open.");
    }
    if options.times && !making {
        misused("--times needs --write or --json.");
    }
    if options.json.is_some() && options.history.is_some() {
        misused("--json writes one commit, so it takes no --history.");
    }
    let bind = bind.unwrap_or_else(|| "127.0.0.1".to_owned());
    if serving {
        serve::run(&here().join("web"), &bind, port.unwrap_or(4790));
    }
    if !making {
        open::run(open::Asked {
            target: repo.map(|repo| repo.to_string_lossy().into_owned()),
            commit: options.commit,
            name: options.name,
            history: options.history,
            bind,
            port,
            show,
        });
    }
    // Threads wait for what others find, so if one fails the program ends.
    let tell = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |why| {
        tell(why);
        std::process::exit(101)
    }));
    let Some(repo) = repo else {
        misused("--write and --json need the folder of a repository.")
    };
    let web = here().join("web");
    if let Err(error) = std::env::set_current_dir(&repo) {
        eprintln!("{}: {error}", repo.display());
        std::process::exit(1)
    }
    // A folder within a repository stands for all of it, since Git names the
    // files in the history by their paths from the top.
    if let Some(top) = git::quiet(&["rev-parse", "--show-toplevel"]) {
        std::env::set_current_dir(top.trim_end_matches('\n')).ok();
    } else {
        // This ends the program if there is no repository at all.
        git::git(&["rev-parse", "--git-dir"]);
        // A bare repository has no work tree, so its last commit is shown.
        options.commit.get_or_insert_with(|| "HEAD".into());
    }
    // From here on a commit goes by its whole name. A word like `--output`
    // would be taken as an option of Git, and `a..b` for many commits.
    if let Some(name) = &options.commit
        && !git::is_commit_name(name)
    {
        let spec = format!("{name}^{{commit}}");
        let Some(hash) = git::quiet(&["rev-parse", "-q", "--verify", &spec]) else {
            eprintln!("There is no commit {name} in {}.", repo.display());
            std::process::exit(1)
        };
        options.commit = Some(hash.trim().to_owned());
    }
    let (city, timeline) = match options.history {
        Some(count) if !options.unlisted => play(&options, &web, count),
        _ => (analyse(&options, &web), None),
    };
    if options.unlisted {
        // The server reads this (`/at` in `serve.rs`).
        println!(
            "{}",
            json!({"revision": city.revision, "main": city.main, "packs": city.packs})
        );
        std::process::exit(0);
    }
    if options.json.is_none() {
        let _lock = store::lock(&web);
        if let Ok(repo) = std::env::current_dir() {
            serve::note_place(&web, &city.project, &repo);
        }
        store::list(
            &web,
            &city.project,
            city.revision.as_deref(),
            &city.main,
            &city.packs,
            timeline.as_deref(),
        );
    }
    let (files, functions, pairs) = city.counts;
    eprintln!(
        "{}, {}, {}",
        open::amount(files, "file"),
        open::amount(functions, "function"),
        open::amount(pairs, "call pair"),
    );
    // Everything is written. Ending here returns all memory at once, which
    // is faster than freeing it piece by piece.
    std::process::exit(0);
}

//! What `agmt` does without `--write` or `--serve`: it makes the city of one
//! repository and shows it in the browser.
//!
//! The city is kept in a folder of its own beside the user's other caches,
//! and nothing is written into the repository. Its past is made only when
//! someone asks for it, on the page or with `--history`. The page shows it
//! as soon as it is there.
//!
//! This process only serves. For every city it starts the program once more
//! with `--write`. The memory that a large repository takes is returned when
//! that process ends, however long the page stays open.

use crate::{
    analyse::BUILD,
    git::{command, text},
    kept, languages, progress,
    serve::{self, Stage, State},
    store::age,
};
use std::{
    fs::File,
    io::{BufRead, BufReader, IsTerminal, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Command, Stdio, exit},
    sync::Arc,
};

/// What the user asked for on the command line.
pub struct Asked {
    /// A folder, `owner/name` on GitHub, or an address that begins with `https://`.
    pub target: Option<String>,
    /// The commit to show, or nothing for the work tree.
    pub commit: Option<String>,
    /// The name of the city.
    pub name: Option<String>,
    /// How many commits of the past to make at once.
    pub history: Option<usize>,
    pub bind: String,
    pub port: Option<u16>,
    /// Whether a browser is opened.
    pub show: bool,
}

/// How many commits of the past are made if nobody says how many.
const PAST: usize = 20_000;

/// Says why there is nothing to see, and ends the program.
fn stop(why: &str) -> ! {
    eprintln!("{why}");
    exit(1)
}

/// What Git answers in a folder, or its message if it fails. Only the end of
/// the line is taken off, since the name of a folder may end with a space.
fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = command().arg("-C").arg(dir).args(args).output();
    match out {
        Err(_) => stop("agmt needs Git, but `git` could not be run. See https://git-scm.com"),
        Ok(out) if out.status.success() => Ok(text(out.stdout).trim_end_matches('\n').to_owned()),
        Ok(out) => Err(text(out.stderr).trim().to_owned()),
    }
}

/// The address and the name of a repository that is not on this computer.
/// The parts of a path are checked strictly, since they become folders of
/// the cache and arguments of Git.
fn elsewhere(target: &str) -> Option<(String, String)> {
    let plain = |part: &str| {
        !part.is_empty()
            && !part.starts_with(['.', '-'])
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    let parts = |path: &str| {
        let path = path.trim_end_matches('/').trim_end_matches(".git");
        let parts: Vec<&str> = path.split('/').collect();
        (parts.len() >= 2 && parts.iter().all(|part| plain(part))).then(|| parts.join("/"))
    };
    if let Some(rest) = target.strip_prefix("https://") {
        // What a browser shows may go on after the path.
        let rest = rest.split(['?', '#']).next()?;
        let (host, mut path) = rest.split_once('/')?;
        // On GitHub the pages of a branch or a file are named below their
        // repository, and stand for it here.
        if host == "github.com"
            && let Some((end, _)) = path.match_indices('/').nth(1)
        {
            path = &path[..end];
        }
        let name = parts(path)?;
        return plain(host).then(|| (format!("https://{host}/{name}.git"), name));
    }
    let name = parts(target).filter(|name| name.matches('/').count() == 1)?;
    Some((format!("https://github.com/{name}.git"), name))
}

/// Runs Git and lets the user see its progress and answer its questions.
fn git_aloud(args: &[&str]) -> bool {
    let done = Command::new("git").args(args).status();
    done.is_ok_and(|status| status.success())
}

/// Clones a repository, or fetches what is new in it, and returns its folder.
fn fetched(base: &Path, address: &str, name: &str) -> PathBuf {
    let at = base
        .join("repositories")
        .join(address.trim_start_matches("https://"));
    if at.exists() {
        eprintln!("Fetching what is new in {name}");
        if !update(&at) {
            eprintln!("It could not be fetched; this is {name} as it was the last time.");
        }
        return at;
    }
    let beside = at.parent().unwrap();
    std::fs::create_dir_all(beside)
        .unwrap_or_else(|error| stop(&format!("{} cannot be made: {error}", at.display())));
    // Git removes a clone that is broken off, unless Git itself was killed. One
    // that was begun more than a day ago is not being made any longer.
    for left in std::fs::read_dir(beside).into_iter().flatten().flatten() {
        if left.file_name().to_string_lossy().contains(".git.part-")
            && age(left.metadata()).is_some_and(|age| age.as_secs() > 24 * 3600)
        {
            std::fs::remove_dir_all(left.path()).ok();
        }
    }
    // The clone gets its name only when it is complete, so that one that was
    // broken off is not taken for the repository.
    let part = format!("{}.part-{}", at.display(), std::process::id());
    eprintln!("Cloning {address}");
    if !git_aloud(&["clone", "--bare", "--no-tags", "--", address, &part]) {
        std::fs::remove_dir_all(&part).ok();
        stop(&format!("{address} could not be cloned."));
    }
    if let Err(error) = std::fs::rename(&part, &at) {
        stop(&format!("{} could not be written: {error}", at.display()));
    }
    at
}

/// Brings a clone up to date and says whether that succeeded.
fn update(clone: &Path) -> bool {
    let place = clone.to_string_lossy();
    let branches = "+refs/heads/*:refs/heads/*";
    if !git_aloud(&[
        "-C",
        &place,
        "fetch",
        "--prune",
        "--no-tags",
        "origin",
        branches,
    ]) {
        return false;
    }
    // Fetching does not say which branch is the main one. If that was renamed,
    // the clone would go on showing a branch that is gone.
    let head = git(clone, &["ls-remote", "--symref", "origin", "HEAD"]);
    if let Ok(head) = head
        && let Some(branch) = head
            .strip_prefix("ref: ")
            .and_then(|rest| rest.split_whitespace().next())
    {
        git(clone, &["symbolic-ref", "HEAD", branch]).ok();
    }
    true
}

/// Whether a repository has a commit that goes by this name.
fn has_commit(repo: &Path, name: &str) -> bool {
    let spec = format!("{name}^{{commit}}");
    git(repo, &["rev-parse", "-q", "--verify", &spec]).is_ok()
}

/// Listens at the first free port of a few. They are always tried in the
/// same order, so that the address mostly stays the same from day to day.
fn listen_anywhere(bind: &str) -> TcpListener {
    (4790..4800)
        .chain([0])
        .find_map(|port| TcpListener::bind((bind, port)).ok())
        .unwrap_or_else(|| stop(&format!("Could not listen at {bind}.")))
}

/// Opens the address in the browser. If that fails the user still has the
/// address in the terminal.
fn browse(address: &str) {
    let with = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    let quiet = Command::new(with)
        .arg(address)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    // Without the wait the process would stay behind as a zombie.
    if let Ok(mut run) = quiet {
        std::thread::spawn(move || run.wait());
    }
}

/// A number with commas between the thousands, as the page writes them.
fn count(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// A number with what it counts: "1 file", "1,234 files".
pub fn amount(n: usize, one: &str) -> String {
    format!("{} {one}{}", count(n), if n == 1 { "" } else { "s" })
}

/// Makes the past with `run` and writes `most` into the file `marked`. Its
/// progress is shown on the page and, in one line, in the terminal.
fn make_past(mut run: Command, state: &State, marked: &Path, most: usize) {
    let in_terminal = std::io::stderr().is_terminal();
    let fail = |why: &str| {
        eprintln!("The history could not be made.\n{}", why.trim());
        state.set_stage(Stage::Failed);
    };
    eprintln!("Making the history");
    let run = run
        .arg("--progress")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn();
    let mut run = match run {
        Ok(run) => run,
        Err(error) => return fail(&error.to_string()),
    };
    // What it says besides its progress is shown if it fails.
    let mut said = String::new();
    let mut output = BufReader::new(run.stderr.take().unwrap());
    let mut bytes = Vec::new();
    while output
        .read_until(b'\n', &mut bytes)
        .is_ok_and(|read| read > 0)
    {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        bytes.clear();
        if let Some((what, done, all)) = progress::read(text.trim_end()) {
            if in_terminal {
                // Goes back to the start of the line and clears it.
                let doing = if what == "read" { "Reading" } else { "Making" };
                eprint!("\r\x1b[K{doing} {} of {} commits", count(done), count(all));
            }
            state.set_stage(Stage::Making(what.into(), done, all));
        } else {
            said.push_str(&text);
        }
    }
    if in_terminal {
        eprint!("\r\x1b[K");
    }
    if run.wait().is_ok_and(|status| status.success()) {
        // Whoever is told that the past is made may end this program at once.
        std::fs::write(marked, most.to_string()).ok();
        eprintln!("The history is ready to play.");
        state.set_stage(Stage::Made);
    } else {
        fail(&said)
    }
}

/// The repository to show.
struct Repository {
    dir: PathBuf,
    /// The commit to show, or nothing for the work tree.
    commit: Option<String>,
    /// The name of the city, if it has another than the folder.
    name: Option<String>,
}

/// Finds the repository in a folder, or fetches one from elsewhere. `commit`
/// is the one that the user named.
fn find(target: &str, commit: Option<&str>, base: &Path) -> Repository {
    let dir = Path::new(target);
    if !dir.exists() {
        let Some((address, name)) = elsewhere(target) else {
            stop(&format!(
                "There is no folder {target}, and it does not name a repository as owner/name does."
            ))
        };
        let dir = fetched(base, &address, &name);
        // Clones are made without the tags, which can be very many. They are
        // fetched when someone names what may be one. One that is there already
        // may have been moved since, as `nightly` is in many projects, and only
        // with `--force` does Git move it here too.
        if let Some(commit) = commit
            && (!has_commit(&dir, commit) || has_commit(&dir, &format!("refs/tags/{commit}")))
        {
            let place = dir.to_string_lossy();
            git_aloud(&["-C", &place, "fetch", "--tags", "--force", "origin"]);
        }
        return Repository {
            dir,
            commit: Some("HEAD".into()),
            name: Some(name),
        };
    }
    let (dir, commit) = match git(dir, &["rev-parse", "--show-toplevel"]) {
        Ok(top) => (PathBuf::from(top), None),
        // A bare repository has no work tree, so its last commit is shown.
        Err(_) if git(dir, &["rev-parse", "--is-bare-repository"]).as_deref() == Ok("true") => {
            // Git is asked for the whole path, since it cannot read every
            // form in which Windows writes one.
            let whole = git(dir, &["rev-parse", "--absolute-git-dir"]);
            (
                whole.map_or(dir.into(), PathBuf::from),
                Some("HEAD".to_owned()),
            )
        }
        Err(why) if why.contains("not a git repository") => {
            let at = std::path::absolute(dir).unwrap_or_else(|_| dir.into());
            stop(&format!(
                "{} is not in a Git repository.\nRun agmt in one, or name one on GitHub: agmt owner/name",
                at.display()
            ))
        }
        Err(why) => stop(&why),
    };
    Repository {
        dir,
        commit,
        name: None,
    }
}

/// Removes the cities that nobody has opened for a month, and those of another
/// build of this program. Otherwise the city of every commit that was ever
/// looked at would stay.
fn forget(cities: &Path) {
    for city in std::fs::read_dir(cities).into_iter().flatten().flatten() {
        let home = city.path();
        // `home` writes the one file whenever a city is opened, and holds the
        // other for as long as it is served.
        let mark = home.join("build");
        let foreign = std::fs::read(&mark).is_ok_and(|build| build != BUILD.as_bytes());
        if (kept::is_old(&mark) || foreign)
            && File::open(home.join("open")).map_or(true, |open| open.try_lock().is_ok())
        {
            std::fs::remove_dir_all(home).ok();
        }
    }
}

/// The folder that the city of a repository is kept in, ready to be written
/// to. Each repository has its own for each name of a city and each `commit`
/// that is named, since two of them may be open side by side. So may two builds
/// of this program after an update, and neither reads what the other wrote.
fn home(base: &Path, repo: &Path, name: &str, commit: Option<&str>) -> PathBuf {
    let mut whose = format!("{BUILD}\n{}\n{name}", repo.to_string_lossy());
    if let Some(commit) = commit {
        whose = format!("{whose}\n{commit}");
    }
    let cities = base.join("cities");
    let home = cities.join(kept::hex(&kept::key(&[whose.as_bytes()])));
    if !home.exists() {
        forget(&cities);
    }
    let made = std::fs::create_dir_all(home.join("web/packs"));
    if let Ok(open) = File::create(home.join("open")) {
        open.lock_shared().ok();
        // The system lets go of it when this process ends.
        std::mem::forget(open);
    }
    if let Err(error) = made.and_then(|()| std::fs::write(home.join("build"), BUILD)) {
        stop(&format!("{} cannot be written: {error}", home.display()));
    }
    home
}

/// How many commits lead to `tip`, counting `most` of them at most, or
/// nothing if there is only one: a single commit has no past.
fn commits(repo: &Path, tip: &str, most: usize) -> Option<usize> {
    let most = format!("-n{most}");
    // The dashes say that `tip` is no path, though a file may have its name.
    let args = ["rev-list", "--first-parent", "--count", &most, tip, "--"];
    let count = git(repo, &args).ok()?.parse::<usize>().ok()?;
    (count > 1).then_some(count)
}

/// Makes the city and says what is in it.
fn make(mut run: Command) {
    let made = run
        .output()
        .unwrap_or_else(|error| stop(&error.to_string()));
    let said = String::from_utf8_lossy(&made.stderr);
    if !made.status.success() {
        stop(&format!("\nThe city could not be made.\n{}", said.trim()));
    }
    // The last line has the counts. Lines before it say what is not right.
    let (warnings, counts) = said.trim().rsplit_once('\n').unwrap_or(("", said.trim()));
    eprintln!("· {counts}");
    if !warnings.is_empty() {
        eprintln!("{warnings}");
    }
    if counts.starts_with("0 files") {
        stop(&format!(
            "None of its files is in a language agmt reads: {}.",
            languages::SPOKEN
        ));
    }
}

/// Shows the city of a repository and serves it until the program is stopped.
pub fn run(asked: Asked) -> ! {
    let Some(base) = kept::caches() else {
        stop(
            "There is no folder to keep the city in: there is no home folder, and XDG_CACHE_HOME is not set.",
        );
    };
    let target = asked.target.as_deref().unwrap_or(".");
    let found = find(target, asked.commit.as_deref(), &base);
    let repo = found.dir;
    let commit = asked.commit.or(found.commit);
    let name = asked.name.or(found.name).unwrap_or_else(|| {
        repo.file_name()
            .map_or("city".into(), |name| name.to_string_lossy().into_owned())
    });
    // A repository without any commit can be shown too, but one that was
    // named has to be there.
    let tip = commit.as_deref().unwrap_or("HEAD");
    let begun = has_commit(&repo, tip);
    if let (false, Some(commit)) = (begun, &commit) {
        stop(&format!(
            "There is no commit {commit} in {}.",
            repo.display()
        ));
    }

    // A port that is taken is told at once, not after a long analysis.
    let listener = match asked.port {
        Some(port) => serve::listen(&asked.bind, port),
        None => listen_anywhere(&asked.bind),
    };

    let home = home(&base, &repo, &name, commit.as_deref());
    let web = home.join("web");
    // If a past was made before, it is made again to the same count together
    // with the city. Only the new commits take time then.
    let marked = home.join("history");
    let before = std::fs::read_to_string(&marked)
        .ok()
        .and_then(|count| count.parse::<usize>().ok())
        .filter(|&known| asked.history.is_none_or(|most| most == known))
        .filter(|_| {
            std::fs::read_to_string(web.join("manifest.json"))
                .is_ok_and(|list| list.contains("\"timeline\""))
        });
    let most = asked.history.or(before).unwrap_or(PAST);
    // A single commit has no past.
    let has_past = before.is_some() && has_commit(&repo, &format!("{tip}~"));
    // The commits are counted while the city is made, since that takes a
    // moment in a long history.
    let counted = {
        let (repo, tip) = (repo.clone(), tip.to_owned());
        std::thread::spawn(move || begun.then(|| commits(&repo, &tip, most)).flatten())
    };

    if Path::new(target).exists() {
        eprint!("Reading {} ", repo.display());
    } else {
        eprint!("Reading {name} ");
    }
    std::io::stderr().flush().ok();
    let maker = move |history: Option<usize>| {
        let mut run = Command::new(std::env::current_exe().unwrap());
        run.arg(&repo).args(["--write", "--name", &name]);
        if let Some(commit) = &commit {
            run.args(["--rev", commit]);
        }
        if let Some(history) = history {
            run.args(["--history", &history.to_string()]);
        }
        run.current_dir(&home);
        run
    };
    make(maker(has_past.then_some(most)));

    let address = serve::address(&asked.bind, &listener);
    // What the page can ask for, unless the past is there already.
    let offered = counted
        .join()
        .unwrap()
        .filter(|_| !has_past)
        .map(|commits| serve::Past {
            commits,
            stage: Stage::Unasked,
            maker: Arc::new(move |state| {
                let run = maker(Some(most));
                let marked = marked.clone();
                std::thread::spawn(move || make_past(run, &state, &marked, most));
            }),
        });
    let state = State::new(&web, offered);
    eprintln!("{address}   Ctrl+C ends it");
    if asked.history.is_some() {
        state.make_past();
    }
    if asked.show {
        browse(&address);
    }
    serve::answer(listener, state, serve::is_this_computer(&asked.bind))
}

#[test]
fn addresses_of_repositories_elsewhere() {
    let at = |target| elsewhere(target).map(|(address, _)| address);
    let kit = Some("https://github.com/sveltejs/kit.git".to_owned());
    assert_eq!(at("sveltejs/kit"), kit);
    assert_eq!(at("https://github.com/sveltejs/kit"), kit);
    assert_eq!(at("https://github.com/sveltejs/kit/tree/main/docs"), kit);
    assert_eq!(at("https://github.com/sveltejs/kit/tree/main/.github"), kit);
    assert_eq!(at("https://github.com/sveltejs/kit?tab=readme#kit"), kit);
    assert_eq!(
        at("https://gitlab.com/a/b/c.git").as_deref(),
        Some("https://gitlab.com/a/b/c.git")
    );
    for odd in [
        "kit",
        "a/b/c",
        "../kit",
        "a/..",
        "--upload-pack=x/y",
        "/a/b",
        "https://x",
        "https://github.com/a",
        "https://github.com/../b/c",
    ] {
        assert_eq!(at(odd), None, "{odd}");
    }
}

#[test]
fn only_cities_that_are_of_no_use_any_longer_go() {
    let base = std::env::temp_dir().join(format!("agmt-month-{}", std::process::id()));
    let open = |commit| home(&base, Path::new("repo"), "repo", Some(commit));
    let [served, left, recent, foreign, updated] =
        ["served", "left", "recent", "foreign", "updated"].map(open);
    for city in [&served, &left] {
        let mark = File::options().write(true).open(city.join("build"));
        let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(31 * 86400);
        mark.unwrap().set_modified(long_ago).unwrap();
    }
    for city in [&foreign, &updated] {
        std::fs::write(city.join("build"), "another").unwrap();
    }
    // As other processes would have left them when they ended.
    for city in [&left, &foreign] {
        std::fs::remove_file(city.join("open")).unwrap();
    }
    open("new");
    assert!(served.exists() && recent.exists() && updated.exists());
    assert!(!left.exists() && !foreign.exists());
    std::fs::remove_dir_all(&base).ok();
}

#[test]
fn a_clone_follows_the_main_branch_when_it_is_renamed() {
    let root = std::env::temp_dir().join(format!("agmt-renamed-{}", std::process::id()));
    std::fs::remove_dir_all(&root).ok();
    let origin = root.join("origin");
    let clone = root.join("clone");
    std::fs::create_dir_all(&origin).unwrap();
    let run = |args: &[&str]| git(&origin, args).unwrap();
    run(&["init", "-q", "-b", "master"]);
    run(&[
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "first",
        "--allow-empty",
    ]);
    run(&["clone", "-q", "--bare", ".", &clone.to_string_lossy()]);
    run(&["branch", "-m", "master", "main"]);
    assert!(update(&clone));
    assert!(git(&clone, &["rev-parse", "--verify", "HEAD^{commit}"]).is_ok());
    std::fs::remove_dir_all(&root).ok();
}

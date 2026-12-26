//! The program is run on real repositories, to test that a city shows the work
//! tree as it is on the disk, whatever the settings of Git are.

use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
};

/// A folder for one test, which is removed at its end, and how many commits
/// are written in one piece of a past.
struct Place(PathBuf, usize);
impl Drop for Place {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).ok();
    }
}
impl Place {
    /// A new folder with an empty repository in it.
    fn new(name: &str) -> Place {
        let root = std::env::temp_dir().join(format!("agmt-{name}-{}", std::process::id()));
        fs::create_dir_all(root.join("repo")).unwrap();
        let place = Place(root, 128);
        place.git(&["init", "-q", "-b", "main"]);
        place
    }
    fn repo(&self) -> PathBuf {
        self.0.join("repo")
    }
    fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        let path = self.repo().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    fn git(&self, args: &[&str]) {
        self.git_at(None, args);
    }
    /// Runs Git as if it was this time.
    fn git_at(&self, time: Option<u64>, args: &[&str]) {
        let done = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .envs(time.map(|time| ("GIT_COMMITTER_DATE", format!("@{time} +0000"))))
            .current_dir(self.repo())
            .status();
        assert!(done.unwrap().success(), "{args:?}");
    }
    fn commit(&self, path: &str, text: &str) {
        self.write(path, text);
        self.git(&["add", "."]);
        self.git(&["commit", "-qm", path]);
    }
    fn run(&self, repo: &str, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_agmt"))
            .args([repo, "--write"])
            .args(args)
            .env("XDG_CACHE_HOME", self.0.join("cache"))
            .env("AGMT_SEGMENT", self.1.to_string())
            .current_dir(&self.0)
            .output()
            .unwrap()
    }
    fn agmt(&self, args: &[&str]) {
        let result = self.run("repo", args);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
    /// The whole city, as it is written into one file.
    fn whole(&self, args: &[&str]) -> Value {
        self.agmt(&[&["--json", "city.json"], args].concat());
        read(&self.0.join("city.json"))
    }
    /// Commits all there is, as if it was done at this time.
    fn commit_at(&self, time: u64) {
        self.git(&["add", "-A"]);
        self.git_at(Some(time), &["commit", "-qm", "c"]);
    }
    fn piece(&self, name: &Value) -> Value {
        let file = fs::File::open(self.0.join("web").join(name.as_str().unwrap()));
        serde_json::from_reader(flate2::read::GzDecoder::new(file.unwrap())).unwrap()
    }
    /// Where the pieces of the past that is listed are, in order.
    fn segments(&self) -> Vec<Value> {
        let timeline = self.piece(&self.listed()["timeline"]);
        let segments = timeline["segments"].as_array().unwrap();
        segments.iter().map(|one| one["piece"].clone()).collect()
    }
    fn past(&self) -> Vec<Value> {
        let names = self.segments();
        names.iter().map(|name| self.piece(name)).collect()
    }
    /// What the page is told of the city.
    fn listed(&self) -> Value {
        read(&self.0.join("web/manifest.json"))["cities"][0].clone()
    }
}
fn read(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[test]
fn a_work_tree_is_read_as_it_is_on_the_disk() {
    let place = Place::new("worktree");
    place.write("a.rs", "fn old(){}");
    place.git(&["add", "a.rs"]);
    place.write("a.rs", "fn main(){ run(); } fn run(){}");
    place.write(".gitignore", "ignored.ts\n");
    place.write("ignored.ts", "function ignored(){}");
    place.write("data.ts", "export const version=1;");
    place.write("docs/intro.md", "Hello");
    place.write("docs/image.png", [0, 255]);
    place.git(&["add", "docs"]);
    place.write("notes.txt", "private");
    let data = place.whole(&[]);
    let files = data["files"].as_array().unwrap();
    let paths: Vec<&Value> = files.iter().map(|file| &file["path"]).collect();
    assert_eq!(paths, ["a.rs", "data.ts"]);
    assert_eq!(files[1]["source"], "export const version=1;");
    assert!(data["nodes"]["a.rs::old"].is_null());
    assert_eq!(data["new"][0][1], "a.rs::run");
    // Written in pieces too, and listed for the page to find.
    place.agmt(&[]);
    let city = place.listed();
    assert_eq!(city["name"], "repo");
    let packs = city["packs"].as_array().unwrap();
    assert_eq!(packs.len(), 2);
    for pack in packs.iter().chain([&city["main"]]) {
        assert!(place.0.join("web").join(pack.as_str().unwrap()).exists());
    }
}

#[test]
fn what_git_is_set_to_does_not_change_the_city() {
    let place = Place::new("settings");
    let lines: String = (0..20).map(|n| format!("fn f{n}() {{}}\n")).collect();
    place.commit("feature/a.rs", &lines);
    place.git(&["checkout", "-qb", "feature"]);
    place.commit("feature/b.rs", "fn b() {}");
    place.commit("feature/b.rs", "fn b() { b() }");
    place.git(&["checkout", "-q", "main"]);
    place.commit("c.rs", "fn c() {}");
    place.git(&["merge", "-q", "--no-edit", "feature"]);
    for (name, value) in [
        ("log.diffMerges", "off"),
        ("diff.interHunkContext", "50"),
        ("diff.context", "9"),
    ] {
        place.git(&["config", name, value]);
    }
    // Both have a past: `main` ends with a merge, and `feature` is also the
    // name of a folder.
    for rev in ["main", "feature"] {
        place.agmt(&["--rev", rev, "--history", "9"]);
        // Of the three commits that each has along first parents, two did
        // something to the one before.
        let steps = place.past()[0]["steps"].as_array().unwrap().len();
        assert_eq!(steps, 2, "{rev}");
    }
    // To `main` the merge is one change, however many commits it brought, and
    // what the first commit of all brought in is none.
    let files = &place.whole(&["--rev", "main"])["files"];
    let commits = |file: usize| files[file]["change"]["commits"].clone();
    assert_eq!(files[2]["path"], "feature/b.rs");
    assert_eq!((commits(1), commits(2)), (Value::Null, 1.into()));
    // Only the two lines that changed are counted, not those between them,
    // and the index of Git is left as it was.
    let edited = lines.replace("f3(", "g3(").replace("f15(", "g15(");
    place.write("feature/a.rs", edited);
    place.write("c.rs", "fn c() {}");
    let index = fs::read(place.repo().join(".git/index")).unwrap();
    let data = place.whole(&[]);
    let change = &data["files"][1]["change"];
    assert_eq!(
        (&change["added"], &change["deleted"]),
        (&2.into(), &2.into())
    );
    assert!(fs::read(place.repo().join(".git/index")).unwrap() == index);
}

#[test]
fn a_bare_repository_is_shown_at_its_last_commit() {
    let place = Place::new("bare");
    place.commit("a.rs", "fn a() {}");
    place.git(&["clone", "-q", "--bare", ".", "../bare"]);
    let result = place.run("bare", &[]);
    assert!(result.status.success());
    assert!(place.listed()["revision"].is_string());
    // Only what is written as a function is counted as one.
    let said = String::from_utf8_lossy(&result.stderr);
    assert_eq!(said.trim(), "1 file, 1 function, 0 call pairs");
}

// Windows keeps a folder for as long as a program runs in it.
#[cfg(unix)]
#[test]
fn a_folder_that_is_gone_is_told_and_no_panic() {
    let place = Place::new("gone");
    let run = |args: &str| {
        Command::new("sh")
            .args(["-c", "mkdir gone && cd gone && rmdir ../gone && \"$0\" $1"])
            .args([env!("CARGO_BIN_EXE_agmt"), args])
            .env("XDG_CACHE_HOME", place.0.join("cache"))
            .current_dir(place.repo())
            .output()
            .unwrap()
            .status
            .code()
    };
    assert_eq!(run("--help"), Some(0));
    assert_eq!(run("--no-open"), Some(1));
    assert_eq!(run(". --write"), Some(1));
}

#[test]
fn an_option_that_would_do_nothing_is_refused() {
    let place = Place::new("refused");
    place.commit("a.rs", "fn a() {}");
    // Nobody can listen at this address, so no server stays if one is started.
    for args in [
        &["--serve", "--bind", "203.0.113.1"][..],
        &["--port", "1"],
        &["--no-open"],
        &["--json", "city.json", "--history", "2"],
    ] {
        let result = place.run("repo", args);
        assert_eq!(result.status.code(), Some(2), "{args:?}");
    }
}

#[test]
fn only_a_commit_can_be_named() {
    let place = Place::new("named");
    place.commit("a.rs", "fn a() {}");
    place.commit("b.rs", "fn b() {}");
    let before = fs::read_dir(place.repo()).unwrap().count();
    for odd in ["--output=x", "HEAD~1..HEAD", "HEAD^{tree}", "nothing", ""] {
        for more in [&[][..], &["--history", "2"]] {
            let result = place.run("repo", &[&["--rev", odd], more].concat());
            assert_eq!(result.status.code(), Some(1), "{odd}");
        }
    }
    // Git would have written its answer into a file.
    assert_eq!(fs::read_dir(place.repo()).unwrap().count(), before);
}

#[cfg(unix)]
#[test]
fn a_link_is_no_file_that_a_commit_adds_or_removes() {
    let place = Place::new("links");
    let link = |path: &str| std::os::unix::fs::symlink("a.rs", place.repo().join(path)).unwrap();
    place.commit("a.rs", "fn a() {}");
    link("b.rs");
    place.commit("c.rs", "fn c() {}");
    // One file becomes a link and one link a file.
    fs::remove_file(place.repo().join("b.rs")).unwrap();
    fs::remove_file(place.repo().join("c.rs")).unwrap();
    link("c.rs");
    place.commit("b.rs", "fn b() {}");
    place.agmt(&["--rev", "HEAD", "--history", "9"]);
    let piece = &place.past()[0];
    let marks = |step: usize| -> Vec<Vec<&str>> {
        let path = |n: &Value| {
            piece["paths"][n.as_u64().unwrap() as usize]
                .as_str()
                .unwrap()
        };
        let kinds = piece["steps"][step]["marks"].as_array().unwrap();
        let paths = |kind: &Value| kind.as_array().unwrap().iter().map(path).collect();
        kinds.iter().map(paths).collect()
    };
    let none = Vec::<&str>::new;
    assert_eq!(marks(0), [vec!["c.rs"], none(), none()]);
    assert_eq!(marks(1), [vec!["b.rs"], none(), vec!["c.rs"]]);
}

#[test]
fn a_file_may_become_again_what_it_was() {
    let place = Place::new("again");
    for n in 0..5 {
        place.write("a.rs", "fn a() {}\n".repeat(1 + n % 2));
        place.commit_at(1_700_000_000 + n as u64);
    }
    place.agmt(&["--rev", "HEAD", "--history", "9"]);
    let steps = place.past()[0]["steps"].clone();
    let lines = |step: &Value| step["files"][0][1]["lines"].clone();
    let lines: Vec<Value> = steps.as_array().unwrap().iter().map(lines).collect();
    assert_eq!(lines, [2, 1, 2, 1]);
}

#[test]
fn a_past_is_written_again_only_for_a_work_tree_that_differs() {
    let place = Place::new("unchanged");
    place.commit("a.rs", "fn a() {}");
    place.commit("b.rs", "fn b() {}");
    place.agmt(&["--rev", "HEAD", "--history", "9"]);
    let of_commit = place.segments();
    place.agmt(&["--history", "9"]);
    assert_eq!(place.segments(), of_commit);
    place.write("c.rs", "fn c() {}");
    place.agmt(&["--history", "9"]);
    assert_ne!(place.segments(), of_commit);
}

#[test]
fn the_first_commit_that_is_played_says_what_it_changed() {
    let place = Place::new("longer");
    for n in 0..3 {
        place.write("a.rs", format!("fn a() {{ {n} }}"));
        place.commit_at(1_700_000_000 + n);
    }
    place.agmt(&["--rev", "HEAD", "--history", "2"]);
    assert_eq!(place.past()[0]["marks"][1], serde_json::json!([0]));
    // What the first commit of the repository brought in is no change.
    place.agmt(&["--rev", "HEAD", "--history", "3"]);
    assert_eq!(place.past()[0]["marks"], serde_json::json!([[], [], []]));
}

/// A run lays out one piece after the other. Which run makes a piece depends on
/// the number of cores, so what is no longer recent must not be carried on.
#[test]
fn a_piece_says_nothing_of_what_was_recent_in_the_one_before() {
    let mut place = Place::new("recent");
    place.1 = 2;
    for (day, path) in [(0, "a.rs"), (1, "a.rs"), (30, "b.rs"), (31, "b.rs")] {
        place.write(path, format!("fn on_{day}() {{}}\n"));
        place.commit_at(1_600_000_000 + day * 86400);
    }
    place.agmt(&["--rev", "HEAD", "--history", "9"]);
    let past = place.past();
    assert_eq!(past.len(), 2);
    assert!(past[0]["steps"][0]["files"][0][1]["recent"].is_array());
    assert_eq!(past[1]["paths"][0], "a.rs");
    assert!(past[1]["files"][0]["recent"].is_null());
}

#[test]
fn what_nobody_asked_for_in_a_while_is_not_kept() {
    let place = Place::new("kept");
    for n in 0..8 {
        place.write("a.rs", format!("fn a() {{ {n} }}"));
        place.commit_at(1_700_000_000 + n);
    }
    let kept = || -> Vec<String> {
        let cache = fs::read_dir(place.0.join("cache/agmt")).unwrap();
        let mut dirs = cache.map(|dir| dir.unwrap().path().join("history"));
        let all = fs::read_dir(dirs.find(|dir| dir.exists()).unwrap()).unwrap();
        all.map(|file| file.unwrap().file_name().into_string().unwrap())
            .collect()
    };
    place.agmt(&["--rev", "HEAD~7"]);
    let first = kept();
    place.agmt(&["--rev", "HEAD~6"]);
    let second = kept().into_iter().find(|name| *name != first[0]).unwrap();
    // The first is asked for again, so that the second is the oldest.
    for back in [7, 5, 4, 3, 2, 1] {
        place.agmt(&["--rev", &format!("HEAD~{back}")]);
    }
    let last = kept();
    assert_eq!(last.len(), 6);
    assert!(last.contains(&first[0]) && !last.contains(&second));
}

#[test]
fn more_of_a_shallow_clone_gives_other_ages() {
    let place = Place::new("shallow");
    for n in 0..4 {
        place.write("a.rs", format!("fn a() {{ {n} }}"));
        place.commit_at(1_700_000_000 + n);
    }
    let whole = place.0.join("whole");
    fs::rename(place.repo(), &whole).unwrap();
    fs::create_dir(place.repo()).unwrap();
    let from = format!("file://{}", whole.display());
    place.git(&["clone", "-q", "--depth", "2", &from, "."]);
    let commits = || {
        place.agmt(&["--rev", "HEAD", "--history", "1"]);
        place.past()[0]["files"][0]["commits"].clone()
    };
    assert_eq!(commits(), 2);
    place.git(&["fetch", "-q", "--unshallow"]);
    assert_eq!(commits(), 4);
}

#[test]
fn what_a_partial_clone_lacks_is_neither_fetched_nor_kept_as_missing() {
    let place = Place::new("partial");
    for n in 0..2 {
        place.write("a.rs", format!("fn a() {{ {n} }}"));
        place.commit_at(1_700_000_000 + n);
    }
    place.git(&["config", "uploadpack.allowFilter", "true"]);
    let whole = place.0.join("whole");
    fs::rename(place.repo(), &whole).unwrap();
    fs::create_dir(place.repo()).unwrap();
    let from = format!("file://{}", whole.display());
    place.git(&["clone", "-q", "--filter=blob:none", &from, "."]);
    let source = || place.whole(&["--rev", "main~1"])["files"][0]["source"].clone();
    assert_eq!(source(), Value::Null);
    let past = place.run("repo", &["--history", "9"]);
    assert!(!past.status.success());
    assert_eq!(source(), Value::Null);
    // Only this makes Git fetch the file.
    place.git(&["checkout", "-q", "HEAD~1"]);
    assert_eq!(source(), "fn a() { 0 }");
}

#[test]
fn what_makes_a_history_hard_to_read() {
    let place = Place::new("hard");
    let day = 86400;
    let start = 1_700_000_000;
    // Diffs for people leave this file out, and the clock of the second
    // commit was years ahead.
    place.write(".gitattributes", "a.rs -diff\n");
    place.write("a.rs", "fn a() {}\n");
    place.commit_at(start);
    place.write("a.rs", "fn a() {}\n\n");
    place.commit_at(4_102_444_800);
    place.write("a.rs", "fn a() {}\n\n\n\n\n\n");
    place.commit_at(start + 30 * day);
    let file = &place.whole(&["--rev", "HEAD"])["files"][0];
    assert_eq!(file["change"]["added"], 5);
    assert_eq!(file["change"]["commits"], 2);
    assert_eq!(file["commits"], 3);
    // A commit whose time cannot be read is a commit all the same.
    let git = |args: &[&str], input: &str| {
        use std::io::Write;
        let mut child = Command::new("git")
            .args(args)
            .current_dir(place.repo())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let written = child.stdin.take().unwrap().write_all(input.as_bytes());
        written.unwrap();
        String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
    };
    place.commit("b.rs", "fn b() {}");
    let commit = git(&["cat-file", "commit", "HEAD"], "");
    let (tree, _) = commit.split_once("author ").unwrap();
    let broken = format!("{tree}author t <t> x\ncommitter t <t> x\n\nbroken\n");
    let made = [
        "hash-object",
        "-t",
        "commit",
        "-w",
        "--literally",
        "--stdin",
    ];
    let name = git(&made, &broken);
    place.git(&["reset", "-q", "--hard", name.trim()]);
    place.commit("c.rs", "fn c() {}");
    place.agmt(&["--rev", "HEAD~1"]);
    place.agmt(&["--rev", "HEAD", "--history", "9"]);
    assert_eq!(place.past()[0]["steps"].as_array().unwrap().len(), 4);
}

#[test]
fn a_file_taken_out_of_the_index_is_not_committed() {
    let place = Place::new("unindexed");
    place.commit("a.rs", "fn a() {}\n");
    place.git(&["rm", "-q", "--cached", "a.rs"]);
    place.agmt(&["--history", "9"]);
    let form = &place.past()[0]["steps"][0]["files"][0][1];
    assert_eq!(form["local"], serde_json::json!([1, 0]));
}

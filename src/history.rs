//! What the history says of each file: when each of its lines was written,
//! when the file was first changed and when last, in how many commits, and
//! how much of it the last two weeks changed.
//!
//! Asking Git who wrote every line of every file, one file at a time, walks
//! the history once for each file. Here the history is walked once for all
//! of them and for all that is asked of it: every commit's changes are read
//! from oldest to newest as the lines they took out and put in, and each
//! file is kept as a list of the times its lines were written. A line put
//! in gets the time of its commit and a line left alone keeps the time it
//! had, through renames too. The same reading says which files a commit
//! changed and by how many lines.
//!
//! The history is read along the first parent of every merge, so that it is
//! one line of commits and each can be laid on the one before. A line that
//! came in by a merge is as old as the merge, not as the commit on the
//! branch that first had it.
//!
//! Most of the time goes to Git working out the changes, which it can do
//! for one stretch of the history without knowing another. So the history
//! is cut into short stretches that several Gits read at the same time,
//! and only the laying of one commit on the next is done in order.
//!
//! What a history comes to at a commit is kept under that commit's name,
//! for a few commits at a time. Whatever commit is asked for next, the
//! reading starts from the nearest one behind it that was kept: the commit
//! after, a branch that left the main line there, or the main line again
//! after a branch was looked at.

use crate::git::{NOTHING, command, quiet, start, text};
use crate::kept::{folder, squeeze, swell};
use crate::languages::SOURCES;
use crate::quick::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};

/// What a commit did to one file.
#[derive(Default, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Edit {
    /// The path the file had, or nothing if it is new.
    from: Option<String>,
    /// The path the file has now, or nothing if it is gone.
    to: Option<String>,
    /// The runs of lines that were changed: how many lines of the old file
    /// stand before the run, how many it takes out and how many it puts in.
    runs: Vec<(u32, u32, u32)>,
}
#[derive(Default, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Commit {
    /// Its name, or nothing for changes that are not committed.
    hash: String,
    time: u32,
    edits: Vec<Edit>,
}

impl Commit {
    /// How many files it changed.
    pub fn files(&self) -> usize {
        self.edits.len()
    }
}

/// Reads a path as Git prints it in a patch: bare, with a tab after it if it
/// has a space in it, or in quotes with its odd bytes escaped.
fn path(mut bytes: &[u8]) -> Option<String> {
    while let [rest @ .., b'\n' | b'\r' | b'\t'] = bytes {
        bytes = rest;
    }
    if bytes == b"/dev/null" {
        return None;
    }
    let [b'"', inner @ .., b'"'] = bytes else {
        return Some(text(bytes.to_vec()));
    };
    let mut out = Vec::with_capacity(inner.len());
    let mut i = 0;
    while i < inner.len() {
        let b = inner[i];
        i += 1;
        if b != b'\\' || i == inner.len() {
            out.push(b);
            continue;
        }
        let e = inner[i];
        i += 1;
        out.push(match e {
            b'n' => b'\n',
            b't' => b'\t',
            b'r' => b'\r',
            b'a' => 7,
            b'b' => 8,
            b'f' => 12,
            b'v' => 11,
            b'0'..=b'7' => {
                let mut value = u32::from(e - b'0');
                for _ in 0..2 {
                    match inner.get(i) {
                        Some(d @ b'0'..=b'7') => {
                            value = value * 8 + u32::from(d - b'0');
                            i += 1;
                        }
                        _ => break,
                    }
                }
                value as u8
            }
            other => other,
        });
    }
    Some(text(out))
}

/// Reads "-12,3" or "-12": where a run starts and how long it is.
fn span(field: &[u8]) -> Option<(u32, u32)> {
    let text = std::str::from_utf8(field.get(1..)?).ok()?;
    match text.split_once(',') {
        Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
        None => Some((text.parse().ok()?, 1)),
    }
}

/// A line that ends every request to a Git that reads commits from its input
/// (`ask`). It names no commit, so Git writes it back as it is after it has
/// answered everything before it.
const DONE: &str = "=\n";

/// Reads commits as `git diff-tree -p -U0 --no-prefix --format=%x01%H %ct`
/// prints them, and says whether the line `DONE` came at their end. The output
/// of `git diff` has no such line and is read as one commit without a name or
/// a time.
///
/// Only the headings are read. The lines of a run are counted and skipped,
/// since a line of code may look like a heading too.
fn parse(reader: &mut impl BufRead) -> (Vec<Commit>, bool) {
    let mut done = false;
    let mut line = Vec::new();
    let mut commits: Vec<Commit> = Vec::new();
    // The path in the heading of the file at hand.
    let mut named = None;
    // How many lines of the run at hand are left to skip.
    let mut skip = 0u32;
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if skip > 0 {
            // "\ No newline at end of file" is no line of the file.
            if line[0] != b'\\' {
                skip -= 1;
            }
            continue;
        }
        if line == DONE.as_bytes() {
            done = true;
            break;
        }
        if line[0] == 1 {
            // Git gives no time where the commit has none that it can read.
            let heading = std::str::from_utf8(&line[1..]).unwrap_or("").trim_end();
            let (hash, time) = heading.split_once(' ').unwrap_or((heading, ""));
            let time = time.parse().unwrap_or(0u64);
            commits.push(Commit {
                hash: hash.to_owned(),
                time: u32::try_from(time).unwrap_or(u32::MAX),
                edits: Vec::new(),
            });
            continue;
        }
        if line.starts_with(b"diff --git ") {
            if commits.is_empty() {
                commits.push(Commit::default());
            }
            commits.last_mut().unwrap().edits.push(Edit::default());
            // This is the same path twice if the file was not renamed. If it
            // was, the lines "rename from" and "rename to" give the paths.
            let names = &line[b"diff --git ".len()..line.len() - 1];
            named = path(&names[..names.len() / 2]);
            continue;
        }
        let Some(edit) = commits.last_mut().and_then(|c| c.edits.last_mut()) else {
            continue;
        };
        if let Some(rest) = line.strip_prefix(b"rename from ") {
            edit.from = path(rest);
        } else if let Some(rest) = line.strip_prefix(b"rename to ") {
            edit.to = path(rest);
        } else if line.starts_with(b"new file mode ") {
            // An empty file has no lines "---" and "+++" to read this from.
            edit.to = named.take();
        } else if line.starts_with(b"deleted file mode ") {
            edit.from = named.take();
        } else if let Some(rest) = line.strip_prefix(b"--- ") {
            edit.from = path(rest);
        } else if let Some(rest) = line.strip_prefix(b"+++ ") {
            edit.to = path(rest);
        } else if line.starts_with(b"@@ -") {
            let mut fields = line.split(|&b| b == b' ');
            fields.next();
            let (Some(old), Some(new)) =
                (fields.next().and_then(span), fields.next().and_then(span))
            else {
                continue;
            };
            // Git gives the first line that is taken out, or if none is, the
            // line after which others are put in.
            let before = if old.1 == 0 {
                old.0
            } else {
                old.0.saturating_sub(1)
            };
            edit.runs.push((before, old.1, new.1));
            skip = old.1 + new.1;
        }
    }
    (commits, done)
}

/// The times of the lines of a file after a commit. The lines that it left
/// alone keep their times, and those that it put in get its own.
fn rebuild(old: Vec<u32>, runs: &[(u32, u32, u32)], time: u32) -> Vec<u32> {
    if runs.is_empty() {
        return old;
    }
    let added: usize = runs.iter().map(|r| r.2 as usize).sum();
    let mut new = Vec::with_capacity(old.len() + added);
    let mut at = 0;
    for &(before, removed, put) in runs {
        // If the run does not fit what is known of the file, it is applied
        // as well as possible: ages that are a little wrong are better than
        // no city.
        let before = (before as usize).clamp(at, old.len());
        new.extend_from_slice(&old[at..before]);
        at = (before + removed as usize).min(old.len());
        new.resize(new.len() + put as usize, time);
    }
    new.extend_from_slice(&old[at..]);
    new
}

impl Edit {
    /// How many lines were put in and how many were taken out.
    fn sizes(&self) -> (u32, u32) {
        self.runs
            .iter()
            .fold((0, 0), |(a, d), r| (a + r.2, d + r.1))
    }
}

/// Changes the times of the lines of each file as the commit changed the
/// files. `time` is the time of the lines it put in.
fn apply(files: &mut HashMap<String, Vec<u32>>, commit: &Commit, time: u32) {
    // All old files are taken out before any new one is put in, since one
    // commit may move a file away and put another in its place.
    let taken: Vec<Vec<u32>> = commit
        .edits
        .iter()
        .map(|e| {
            e.from
                .as_ref()
                .and_then(|p| files.remove(p))
                .unwrap_or_default()
        })
        .collect();
    for (edit, lines) in commit.edits.iter().zip(taken) {
        if let Some(to) = &edit.to {
            files.insert(to.clone(), rebuild(lines, &edit.runs, time));
        }
    }
}

/// How Git is asked for the changes to files. Every call also names the
/// `SOURCES`, since telling the changes to other files too would be about
/// twice the work in a repository that has many of them.
const PATCH: [&str; 9] = [
    "-U0",
    // Nobody asks how long a file was that is gone.
    "--irreversible-delete",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-prefix",
    "-M",
    // Renames are followed even through a commit that moved thousands of
    // files. Beyond this number Git no longer pairs files that were moved
    // and changed at once, since the time for it grows with the square.
    "-l20000",
    "--ignore-submodules",
];

/// The attributes of a repository may call a source file binary, to keep it
/// out of the diffs that people read. Its lines have an age all the same, so
/// Git is asked with `TEXT` first. But then it fails at a file of about a
/// gigabyte, which it otherwise passes over as binary, so where it failed it is
/// asked again with `ANY`.
const TEXT: &[&str] = &["--text"];
const ANY: &[&str] = &[];

/// What is changed in the work tree and not committed, staged or not.
fn uncommitted() -> Vec<Commit> {
    let ask = |how: &[&str]| {
        let mut git = command();
        git.args(["--work-tree=.", "diff"])
            .args(PATCH)
            .args(how)
            .args(["HEAD", "--"])
            .args(SOURCES)
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = start(&mut git).unwrap();
        let (commits, _) = parse(&mut BufReader::new(child.stdout.take().unwrap()));
        (commits, child.wait().is_ok_and(|status| status.success()))
    };
    let (commits, done) = ask(TEXT);
    if done { commits } else { ask(ANY).0 }
}

/// A Git that tells what the commits of a chain did, as many as it is asked
/// about.
struct Teller<'a> {
    chain: &'a [&'a str],
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}
impl<'a> Teller<'a> {
    fn new(chain: &'a [&'a str], how: &[&str]) -> Self {
        let mut git = command();
        // Git looks for every file it compares in the work tree too, and for
        // attributes in all folders above it. What commits did does not depend
        // on either. With an index that does not exist and attributes from an
        // empty tree it does not look, which saves an eighth of its work. The
        // tree has another name where the names of commits are longer.
        git.env("GIT_INDEX_FILE", "there is no index");
        if chain[0].len() == 40 {
            git.env("GIT_ATTR_SOURCE", NOTHING);
        }
        git.args(["diff-tree", "--stdin", "-r"])
            .args(["--root", "-p", "--format=%x01%H %ct"])
            .args(PATCH)
            .args(how)
            .arg("--")
            .args(SOURCES)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = start(&mut git).unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::with_capacity(1 << 20, child.stdout.take().unwrap());
        Teller {
            chain,
            child,
            input,
            output,
        }
    }
    /// What the commits at the places `at` of the chain did, or nothing if this
    /// Git failed. It has ended then.
    fn tell(&mut self, at: &[usize]) -> Option<Vec<Commit>> {
        let mut asked = String::new();
        for &at in at {
            asked += self.chain[at];
            if at > 0 {
                asked.push(' ');
                asked += self.chain[at - 1];
            }
            asked.push('\n');
        }
        asked += DONE;
        self.input.write_all(asked.as_bytes()).ok();
        let (commits, done) = parse(&mut self.output);
        done.then_some(commits)
    }
    fn end(self) {
        let Teller {
            mut child, input, ..
        } = self;
        drop(input);
        child.wait().ok();
    }
}

/// The same after a Git has failed at these commits. They are asked about one
/// by one, so that only the commit with the file that is too large is read
/// without `TEXT`.
fn one_by_one(chain: &[&str], at: &[usize]) -> Option<Vec<Commit>> {
    let mut commits = Vec::new();
    for at in at.chunks(1) {
        let told = [TEXT, ANY].into_iter().find_map(|how| {
            let mut git = Teller::new(chain, how);
            let told = git.tell(at);
            git.end();
            told
        });
        commits.extend(told?);
    }
    Some(commits)
}

/// Whether Git failed to tell what some commit did or what is in some file.
/// This happens where a part of the repository is missing, as in a partial
/// clone. What is known then is good enough to show, but nothing made of it may
/// be kept, or it would still be shown when Git can tell all.
static UNTOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn untold() -> bool {
    UNTOLD.load(std::sync::atomic::Ordering::Relaxed)
}
/// Notes that Git failed to tell something.
pub fn note_untold() {
    UNTOLD.store(true, std::sync::atomic::Ordering::Relaxed);
}
/// Ends the program if Git failed to tell something. The pieces of a past are
/// never made again, so none is made of half a history.
pub fn insist() {
    if untold() {
        eprintln!("Git could not read all of the history, so its past cannot be made.");
        std::process::exit(1)
    }
}

/// Asks Git what the commits at the places `at` of a chain did. A chain is a
/// list of commits, each the first parent of the next.
///
/// The commits are divided into small shares, and several Gits work on them
/// at once. `take` is called for one share after another, in the order of
/// the chain, with the last place of the share and those of its commits
/// that changed a file that is read.
///
/// Each Git is started once and gets one share after another through its
/// input, since on a long history starting them would be most of the work.
/// For each commit it gets the commit and its first parent, so a merge is
/// told as what it did to the main line. Some commits are a thousand times
/// the work of others, so the shares are not given out beforehand: each Git
/// takes the next one when it is done with the last.
///
/// If a Git fails, `take` is not called for its share or any after it, and
/// `UNTOLD` is set.
fn ask(chain: &[&str], at: &[usize], mut take: impl FnMut(usize, Vec<Commit>)) {
    /// The newest commits are often the largest. With more of them in a share,
    /// all would wait at the end for the Git that got the last.
    const TOGETHER: usize = 4;
    let shares: Vec<&[usize]> = at.chunks(TOGETHER).collect();
    let readers = crate::workers::threads().min(16).min(shares.len());
    let next = std::sync::atomic::AtomicUsize::new(0);
    let (send, come) = std::sync::mpsc::channel::<(usize, Vec<Commit>)>();
    std::thread::scope(|scope| {
        for _ in 0..readers {
            let send = send.clone();
            let (next, shares) = (&next, &shares);
            scope.spawn(move || {
                let mut git = Teller::new(chain, TEXT);
                loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(share) = shares.get(i) else { break };
                    let mut told = git.tell(share);
                    if told.is_none() {
                        std::mem::replace(&mut git, Teller::new(chain, TEXT)).end();
                        told = one_by_one(chain, share);
                    }
                    let Some(commits) = told else {
                        note_untold();
                        break;
                    };
                    if send.send((i, commits)).is_err() {
                        break;
                    }
                }
                git.end();
            });
        }
        drop(send);
        // Shares that came before their turn wait here.
        let mut early = HashMap::default();
        let mut due = 0;
        for (i, commits) in come {
            early.insert(i, commits);
            while let Some(commits) = early.remove(&due) {
                take(*shares[due].last().unwrap(), commits);
                due += 1;
            }
        }
    });
}

/// How many seconds before now a change counts as recent.
const RECENT: u32 = 14 * 86400;
/// How many seconds before the newest commit changes are remembered one by
/// one. This is a little longer, since commits are not always in the order
/// of their times.
const REMEMBERED: u32 = RECENT + 2 * 86400;
/// How many of the last changes are remembered however old they are. The clock
/// of some computer may have been years ahead when it made a commit, and all
/// that came after it would be too old otherwise.
const LAST: usize = 4096;

/// What the history comes to at one commit.
#[derive(Default, Debug, PartialEq, Clone)]
struct State {
    /// The time each line of each file was written.
    lines: HashMap<String, Vec<u32>>,
    /// When each path was first changed and when last, and in how many
    /// commits. A file that was renamed is as old as its name.
    touched: HashMap<String, (u32, u32, u32)>,
    /// The changes of the last weeks, one by one: the time, the path, the
    /// lines put in and the lines taken out.
    recent: Vec<(u32, String, u32, u32)>,
    /// The time of the newest commit.
    latest: u32,
}

impl State {
    /// Goes on to the next commit. The `first` commit of all may bring in a
    /// whole project at once, so what it did does not count as recent work.
    fn commit(&mut self, commit: &Commit, first: bool) {
        apply(&mut self.lines, commit, commit.time);
        for edit in &commit.edits {
            let Some(path) = &edit.to else { continue };
            match self.touched.get_mut(path) {
                Some(known) => {
                    known.0 = known.0.min(commit.time);
                    known.1 = known.1.max(commit.time);
                    known.2 += 1;
                }
                None => {
                    self.touched
                        .insert(path.clone(), (commit.time, commit.time, 1));
                }
            }
            let (added, deleted) = edit.sizes();
            if !first && added + deleted > 0 {
                self.recent
                    .push((commit.time, path.clone(), added, deleted));
            }
        }
        self.latest = self.latest.max(commit.time);
    }
    /// Forgets the changes that are too old to be remembered one by one.
    fn forget(&mut self) {
        let since = self.latest.saturating_sub(REMEMBERED);
        let mut others = self.recent.len().saturating_sub(LAST);
        self.recent.retain(|change| {
            let last = others == 0;
            others = others.saturating_sub(1);
            last || change.0 >= since
        });
    }
}

/// What a kept state or commit begins with. The number goes up when the format
/// changes, or what is read of a commit.
const KEPT: &[u8] = b"agmt history 4\n";

/// Where the states of this repository are kept, so that the next time only
/// the commits made since have to be read. Nothing is kept of a shallow
/// clone: when more of it is fetched, the same commits have another past.
fn histories() -> Option<PathBuf> {
    let shallow = quiet(&["rev-parse", "--is-shallow-repository"])?;
    (shallow.trim() != "true").then_some(folder()?.join("history"))
}
fn word(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}
fn name(out: &mut Vec<u8>, path: &str) {
    word(out, path.len() as u32);
    out.extend_from_slice(path.as_bytes());
}
/// Writes a state as bytes. The times of the lines of a file are written as
/// runs of lines with the same time, which are few however long the file is,
/// since lines that were written together mostly stay together.
fn pack(state: &State) -> Vec<u8> {
    let mut out = KEPT.to_vec();
    word(&mut out, state.latest);
    word(&mut out, state.lines.len() as u32);
    for (path, lines) in &state.lines {
        let mut runs: Vec<(u32, u32)> = Vec::new();
        for &time in lines {
            match runs.last_mut() {
                Some(run) if run.0 == time => run.1 += 1,
                _ => runs.push((time, 1)),
            }
        }
        name(&mut out, path);
        word(&mut out, runs.len() as u32);
        for (time, count) in runs {
            word(&mut out, time);
            word(&mut out, count);
        }
    }
    word(&mut out, state.touched.len() as u32);
    for (path, &(first, last, count)) in &state.touched {
        name(&mut out, path);
        for value in [first, last, count] {
            word(&mut out, value);
        }
    }
    word(&mut out, state.recent.len() as u32);
    for (time, path, added, deleted) in &state.recent {
        name(&mut out, path);
        for value in [*time, *added, *deleted] {
            word(&mut out, value);
        }
    }
    out
}
fn unpack(bytes: &[u8]) -> Option<State> {
    let mut rest = bytes.strip_prefix(KEPT)?;
    let word = |rest: &mut &[u8]| {
        let (word, after) = rest.split_first_chunk::<4>()?;
        *rest = after;
        Some(u32::from_le_bytes(*word))
    };
    let name = |rest: &mut &[u8]| {
        let length = word(rest)? as usize;
        let path = std::str::from_utf8(rest.get(..length)?).ok()?.to_owned();
        *rest = &rest[length..];
        Some(path)
    };
    let mut state = State {
        latest: word(&mut rest)?,
        ..State::default()
    };
    for _ in 0..word(&mut rest)? {
        let path = name(&mut rest)?;
        let mut lines = Vec::new();
        for _ in 0..word(&mut rest)? {
            let time = word(&mut rest)?;
            let count = word(&mut rest)? as usize;
            // No file has more lines than this, so the bytes are broken.
            // Without the check they could ask for any amount of memory.
            if lines.len() + count > 1 << 28 {
                return None;
            }
            lines.resize(lines.len() + count, time);
        }
        state.lines.insert(path, lines);
    }
    for _ in 0..word(&mut rest)? {
        let path = name(&mut rest)?;
        let known = (word(&mut rest)?, word(&mut rest)?, word(&mut rest)?);
        state.touched.insert(path, known);
    }
    for _ in 0..word(&mut rest)? {
        let path = name(&mut rest)?;
        let time = word(&mut rest)?;
        state
            .recent
            .push((time, path, word(&mut rest)?, word(&mut rest)?));
    }
    rest.is_empty().then_some(state)
}

/// How many states are kept of commits that were asked for: the one being
/// looked at, the one it is compared with, and a few looked at before.
const ASKED: usize = 6;
/// The state of every so many commits that are passed on the way is kept
/// too, so that no commit is far from one whose state is known.
const EVERY: usize = 256;
/// What comes after the name of the commit in the name of such a state.
const PASSED: &str = ".passed";
/// How many such states are kept.
const PASSES: usize = 48;

/// Keeps a state or a commit under this name. If that fails, it is only made
/// again the next time.
fn keep(dir: &Path, name: &str, content: &[u8]) {
    crate::store::replace(&dir.join(name), &squeeze(content)).ok();
}

/// The files of a folder, the oldest first.
fn by_age(dir: &Path) -> Vec<PathBuf> {
    let mut all: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    all.sort();
    all.into_iter().map(|(_, path)| path).collect()
}

/// The chain of commits that ends at `tip`, the oldest first. It begins at
/// the nearest commit whose state was kept, which is returned with it, or
/// at the first commit of all if there is none. Git lists the newest first
/// and is stopped early, since the kept state is mostly near.
fn chain_to(tip: &str, dir: Option<&Path>) -> (Vec<String>, Option<State>) {
    let known: HashMap<String, PathBuf> = dir
        .and_then(|dir| std::fs::read_dir(dir).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let commit = name.strip_suffix(PASSED).unwrap_or(&name);
            Some((commit.to_owned(), entry.path()))
        })
        .collect();
    let mut chain = Vec::new();
    let mut state = None;
    // The dashes say that `tip` is no path: a folder may have the name of a
    // branch.
    let mut git = command();
    git.args(["rev-list", "--first-parent", tip, "--"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let Ok(mut child) = start(&mut git) else {
        return (chain, state);
    };
    for commit in BufReader::new(child.stdout.take().unwrap()).lines() {
        let Ok(commit) = commit else { break };
        state = known
            .get(&commit)
            .and_then(|path| unpack(&swell(&std::fs::read(path).ok()?)?));
        chain.push(commit);
        if state.is_some() {
            child.kill().ok();
            break;
        }
    }
    child.wait().ok();
    chain.reverse();
    (chain, state)
}

/// Takes the state on along a chain, from its commit at the place `done` to
/// the last. `whole` says that the chain begins at the first commit of all.
/// States passed on the way are kept in `dir`, and `then` is called with
/// each commit after it was applied.
fn advance(
    state: &mut State,
    chain: &[&str],
    done: usize,
    whole: bool,
    dir: Option<&Path>,
    mut then: impl FnMut(Commit),
) {
    let asked: Vec<usize> = (done..chain.len()).collect();
    // States that would be removed again at once are not even written.
    let since = chain.len().saturating_sub(EVERY * PASSES);
    std::thread::scope(|scope| {
        let mut passed = done;
        ask(chain, &asked, |last, commits| {
            for commit in commits {
                // Git leaves out commits that changed no file that is read,
                // so the first one here need not be the first of the chain.
                state.commit(&commit, whole && commit.hash == chain[0]);
                then(commit);
            }
            let reached = last + 1;
            crate::progress::more(reached - passed);
            if reached / EVERY > passed / EVERY
                && reached < chain.len()
                && reached >= since
                && let Some(dir) = dir
            {
                state.forget();
                let (name, packed) = (format!("{}{PASSED}", chain[last]), pack(state));
                scope.spawn(move || keep(dir, &name, &packed));
            }
            passed = reached;
        });
    });
}

/// The state at a commit, or nothing if there is no such commit.
fn state_at(tip: &str) -> Option<State> {
    let dir = histories();
    let (chain, known) = chain_to(tip, dir.as_deref());
    let chain: Vec<&str> = chain.iter().map(String::as_str).collect();
    let tip = *chain.last()?;
    // Where no state was kept, all of the history is read from its first
    // commit. This may happen again after a rebase.
    let whole = known.is_none();
    let done = usize::from(!whole);
    let mut state = known.unwrap_or_default();
    let dir = dir.filter(|dir| std::fs::create_dir_all(dir).is_ok());
    advance(&mut state, &chain, done, whole, dir.as_deref(), |_| ());
    state.forget();
    if untold() {
        return Some(state);
    }
    let Some(dir) = dir else { return Some(state) };
    if done == chain.len() {
        // The state of this very commit was kept. It counts as new again, so
        // that others are removed before it.
        for name in [tip.to_owned(), format!("{tip}{PASSED}")] {
            crate::store::renew(&dir.join(name));
        }
        return Some(state);
    }
    keep(&dir, tip, &pack(&state));
    // The oldest of each kind go when there are too many.
    let all = by_age(&dir);
    let is_passed = |path: &Path| path.to_string_lossy().ends_with(PASSED);
    for (passed, most) in [(true, PASSES), (false, ASKED)] {
        let of_kind = all.iter().rev().filter(|path| is_passed(path) == passed);
        for path in of_kind.skip(most) {
            std::fs::remove_file(path).ok();
        }
    }
    Some(state)
}

/// What changed in a file of late: lines put in and taken out, in how many
/// commits, and whether any of it is not committed.
#[derive(Default, Debug, PartialEq, Clone, Copy)]
pub struct Change {
    pub added: usize,
    pub deleted: usize,
    pub commits: usize,
    pub local: bool,
}

/// When a file was changed.
#[derive(Default, Clone, Copy, PartialEq, Debug)]
pub struct Dates {
    /// How many days ago it was last changed.
    pub age: u64,
    /// How many days ago it was first changed.
    pub born: u64,
    /// In how many commits it was changed.
    pub commits: u64,
    /// The moment it was first changed. The files of a district are laid out
    /// in this order, which must not depend on the day of the analysis.
    pub first: Option<u32>,
}

/// What the page is told of a file when the past is played. It is given in
/// moments and not in days before now, so that it stays true at every later
/// commit that leaves the file alone.
#[derive(Default, Clone, PartialEq, serde::Serialize)]
pub struct Times {
    /// In how many commits the file was changed, and when first and last.
    #[serde(skip_serializing_if = "Option::is_none")]
    commits: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    first: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lines: Option<usize>,
    /// How many lines were put in and taken out that are not committed.
    #[serde(skip_serializing_if = "Option::is_none")]
    local: Option<(usize, usize)>,
    /// When the line in the middle of the file was written.
    #[serde(skip_serializing_if = "Option::is_none")]
    mid: Option<u32>,
    /// The recent changes: the time, the lines put in and the lines taken out.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    recent: Vec<(u32, u32, u32)>,
    /// The file cannot be read, and nothing else is told of it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    unavailable: bool,
}
impl Times {
    pub fn unavailable() -> Times {
        Times {
            unavailable: true,
            ..Times::default()
        }
    }
    /// Leaves out the changes that are no longer recent at the time `now`.
    pub fn forget(&mut self, now: u64) {
        let since = now.saturating_sub(u64::from(REMEMBERED));
        self.recent.retain(|change| u64::from(change.0) >= since);
    }
}

/// The history as it stands at one commit or in the work tree.
#[derive(Default)]
pub struct History {
    state: State,
    /// The recent changes of each file, counted by `settle`.
    changes: HashMap<String, Change>,
    /// The lines put into and taken out of each file that are not
    /// committed.
    locals: HashMap<String, (usize, usize)>,
    /// The changes in `state.recent` by file, for `times`: the time, the
    /// lines put in and the lines taken out.
    late: HashMap<String, Vec<(u32, u32, u32)>>,
    /// The time that ages are counted back from.
    now: u64,
    /// Whether there is any commit at all.
    head: bool,
}

/// The history at a commit, or with `None` in the work tree, where lines that
/// are not committed count as written `now`. Ages are counted back from
/// `now`.
pub fn read(commit: Option<&str>, now: u64) -> History {
    let Some(state) = state_at(commit.unwrap_or("HEAD")) else {
        return History {
            now,
            ..History::default()
        };
    };
    let mut history = History {
        state,
        head: true,
        ..History::default()
    };
    history.settle(now);
    if commit.is_none() {
        history.uncommitted(now);
    }
    history
}

/// What each commit of a short chain after its first did, by the name of the
/// commit. Commits that changed no file that is read are left out. A commit
/// never changes, so Git is asked about it once and the answer is kept.
pub fn stretch(chain: &[&str]) -> HashMap<String, Commit> {
    /// How many commits are kept at most. When there are more, the oldest go
    /// until half as many are left.
    const MOST: usize = 8192;
    let dir = folder().map(|dir| dir.join("commits"));
    let known = crate::workers::each(chain.len(), |at| {
        let bytes = std::fs::read(dir.as_ref()?.join(chain[at])).ok()?;
        serde_json::from_slice::<Commit>(swell(&bytes)?.strip_prefix(KEPT)?).ok()
    });
    let unknown: Vec<usize> = (1..chain.len()).filter(|&at| known[at].is_none()).collect();
    let mut read = HashMap::<String, Commit>::default();
    ask(chain, &unknown, |_, commits| {
        read.extend(commits.into_iter().map(|c| (c.hash.clone(), c)));
    });
    insist();
    if let Some(dir) = dir.filter(|_| !unknown.is_empty()) {
        std::fs::create_dir_all(&dir).ok();
        crate::workers::each(unknown.len(), |at| {
            // Git left out the commits that changed nothing that is read.
            // They are kept as empty, or Git would be asked again.
            let name = chain[unknown[at]];
            let none = Commit::default();
            let commit = read.get(name).unwrap_or(&none);
            let mut packed = KEPT.to_vec();
            serde_json::to_writer(&mut packed, commit).unwrap();
            keep(&dir, name, &packed);
        });
        let all = by_age(&dir);
        if all.len() > MOST {
            for path in &all[..all.len() - MOST / 2] {
                std::fs::remove_file(path).ok();
            }
        }
    }
    let known = chain
        .iter()
        .zip(known)
        .filter_map(|(name, commit)| Some(((*name).to_owned(), commit?)))
        .filter(|(_, commit)| !commit.edits.is_empty());
    read.extend(known);
    read
}

/// The same for a long chain. The commits are not kept one by one. The state
/// at the last of them is kept instead, and makes it quick to read the
/// history at that commit next.
pub fn follow(chain: &[&str]) -> HashMap<String, Commit> {
    let mut state = state_at(chain[0]).unwrap_or_default();
    let mut commits: HashMap<String, Commit> = HashMap::default();
    let dir = histories().filter(|dir| std::fs::create_dir_all(dir).is_ok());
    advance(&mut state, chain, 1, false, dir.as_deref(), |commit| {
        commits.insert(commit.hash.clone(), commit);
    });
    insist();
    state.forget();
    if let Some(dir) = dir {
        keep(&dir, chain[chain.len() - 1], &pack(&state));
    }
    commits
}

/// Goes along a chain once and calls `work` at each of its places `begins`,
/// with the number of the place in that list and the history as it stands
/// there. At most `most` calls run at the same time. Returns their results
/// in order. `commits` is what `stretch` or `follow` returned.
pub fn hand_out<T: Send>(
    chain: &[&str],
    commits: &HashMap<String, Commit>,
    begins: &[usize],
    most: usize,
    work: impl Fn(usize, History) -> T + Sync,
) -> Vec<T> {
    let Some(&first) = begins.first() else {
        return Vec::new();
    };
    let state = state_at(chain[first]).unwrap_or_default();
    insist();
    // The threads share one state. Each takes the next place, brings the
    // state there from the place before, and works with a copy. The copies
    // are large, and this way there are no more of them than threads.
    let shared = std::sync::Mutex::new((first, state, 0));
    crate::workers::some(begins.len(), most, |_| {
        let mut turn = shared.lock().unwrap();
        let (at, state, next) = &mut *turn;
        let mine = *next;
        *next += 1;
        for name in &chain[*at + 1..=begins[mine].max(*at)] {
            if let Some(commit) = commits.get(*name) {
                state.commit(commit, false);
            }
        }
        *at = begins[mine];
        state.forget();
        let mut history = History {
            state: state.clone(),
            head: true,
            ..History::default()
        };
        drop(turn);
        history.sort();
        (mine, work(mine, history))
    })
    // The threads need not have taken their turns in the order in which
    // their results are returned.
    .into_iter()
    .collect::<std::collections::BTreeMap<usize, T>>()
    .into_values()
    .collect()
}

impl History {
    /// Puts the recent changes in order by file, for `times` to find them.
    fn sort(&mut self) {
        self.sort_since(0);
    }
    fn sort_since(&mut self, known: usize) {
        for (time, path, added, deleted) in &self.state.recent[known..] {
            let late = self.late.entry(path.clone()).or_default();
            late.push((*time, *added, *deleted));
        }
    }
    /// Goes on to the next commit. `commit` is what it did, or nothing if it
    /// changed no file that is read, and `now` is its time. `times` follows
    /// at once, but `change` only after a call of `settle`.
    pub fn advance(&mut self, commit: Option<&Commit>, now: u64) {
        if let Some(commit) = commit {
            let known = self.state.recent.len();
            self.state.commit(commit, false);
            self.sort_since(known);
            self.state.forget();
        }
        self.now = now;
    }
    /// Counts the recent changes of every file as they stand at `now`.
    pub fn settle(&mut self, now: u64) {
        self.now = now;
        self.changes.clear();
        let since = now.saturating_sub(u64::from(RECENT));
        for (time, path, added, deleted) in &self.state.recent {
            if u64::from(*time) >= since {
                let change = self.changes.entry(path.clone()).or_default();
                change.added += *added as usize;
                change.deleted += *deleted as usize;
                change.commits += 1;
            }
        }
    }
    /// Goes on from the last commit to the work tree. Lines that are not
    /// committed count as written `now`.
    pub fn uncommitted(&mut self, now: u64) {
        for commit in uncommitted() {
            apply(
                &mut self.state.lines,
                &commit,
                now.min(u64::from(u32::MAX)) as u32,
            );
            for edit in &commit.edits {
                let (added, deleted) = edit.sizes();
                if let Some(path) = &edit.to
                    && added + deleted > 0
                {
                    let change = self.changes.entry(path.clone()).or_default();
                    change.added += added as usize;
                    change.deleted += deleted as usize;
                    change.local = true;
                    let local = self.locals.entry(path.clone()).or_default();
                    local.0 += added as usize;
                    local.1 += deleted as usize;
                }
            }
        }
    }
    /// What the page is told of a file of `rows` lines when the past is played.
    pub fn times(&self, path: &str, unseen: bool, rows: usize) -> Times {
        let mut told = Times {
            lines: Some(rows),
            ..Times::default()
        };
        if unseen || !self.head {
            if rows > 0 {
                told.local = Some((rows, 0));
            }
        } else {
            // `History::forget` does not shorten the lists by file, so the changes
            // that are too old are left out here.
            told.recent = self.late.get(path).cloned().unwrap_or_default();
            told.forget(self.now);
            told.local = self.locals.get(path).copied();
        }
        if let Some(&(first, last, commits)) = self.state.touched.get(path) {
            told.first = Some(first);
            told.last = Some(last);
            told.commits = Some(commits);
        }
        // Lines that the history does not know count as written on the day
        // that is looked at, so they are the youngest. If the line in the
        // middle is one of them, it has no fixed time and none is told.
        let mut times = self.state.lines.get(path).cloned().unwrap_or_default();
        times.truncate(rows);
        if rows > 0 && (rows - 1) / 2 < times.len() {
            let (_, &mut time, _) = times.select_nth_unstable((rows - 1) / 2);
            told.mid = Some(time);
        }
        told
    }
    /// What the last two weeks did to a file. One that Git has never seen
    /// is all new, and not committed: `rows` lines of it.
    pub fn change(&self, path: &str, unseen: bool, rows: usize) -> Option<Change> {
        if unseen || !self.head {
            return (rows > 0).then_some(Change {
                added: rows,
                local: true,
                ..Change::default()
            });
        }
        self.changes.get(path).copied()
    }
    /// When a file was changed. A file that Git has never seen was changed
    /// today, and so was one with changes that are not committed (`local`).
    pub fn dates(&self, path: &str, local: bool) -> Dates {
        let days = |time: u32| self.now.saturating_sub(u64::from(time)) / 86400;
        match self.state.touched.get(path) {
            Some(&(first, last, commits)) => Dates {
                age: if local { 0 } else { days(last) },
                born: days(first),
                commits: u64::from(commits),
                first: Some(first),
            },
            None => Dates::default(),
        }
    }
    /// How many days ago the line in the middle of a file of `rows` lines
    /// was written: half of the lines are at least as old.
    pub fn middle(&self, path: &str, rows: usize) -> u64 {
        middle(self.state.lines.get(path), rows, self.now)
    }
}

/// The same from the `times` that are known of the lines. `count` is how
/// many lines the file has now, and those without a time were written today.
fn middle(times: Option<&Vec<u32>>, count: usize, now: u64) -> u64 {
    let mut times: Vec<u32> = times.cloned().unwrap_or_default();
    times.resize(count, now.min(u64::from(u32::MAX)) as u32);
    if times.is_empty() {
        return 0;
    }
    let at = (times.len() - 1) / 2;
    // The older of the two in the middle, where the count is even.
    let (_, &mut time, _) = times.select_nth_unstable(at);
    now.saturating_sub(u64::from(time)) / 86400
}

#[test]
fn headings_only() {
    // A line of code that looks like a heading is counted past, and so is
    // the note that a file does not end in a newline.
    let log = b"\x01ab1 1000\n\n\
diff --git a.rs a.rs\nnew file mode 100644\nindex 000..111\n--- /dev/null\n+++ a.rs\n\
@@ -0,0 +1,3 @@\n+one\n+++ b.rs\n+@@ -1 +1 @@\n\\ No newline at end of file\n\
\x01ab2 2000\n\n\
diff --git a.rs b c.rs\nsimilarity index 80%\nrename from a.rs\nrename to b c.rs\n\
--- a.rs\n+++ b c.rs\t\n@@ -2 +2,2 @@ fn main() {\n-++ b.rs\n+two\n+three\n\
diff --git \"q\\303\\251.rs\" \"q\\303\\251.rs\"\ndeleted file mode 100644\n--- \"q\\303\\251.rs\"\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n";
    let (commits, done) = parse(&mut &log[..]);
    assert!(!done);
    assert_eq!(commits.len(), 2);
    assert_eq!(
        commits[0],
        Commit {
            hash: "ab1".into(),
            time: 1000,
            edits: vec![Edit {
                from: None,
                to: Some("a.rs".into()),
                runs: vec![(0, 0, 3)]
            }]
        }
    );
    assert_eq!(
        commits[1].edits,
        vec![
            Edit {
                from: Some("a.rs".into()),
                to: Some("b c.rs".into()),
                runs: vec![(1, 1, 2)]
            },
            Edit {
                from: Some("q\u{e9}.rs".into()),
                to: None,
                runs: vec![(0, 1, 0)]
            }
        ]
    );
}

#[test]
fn files_with_no_lines_changed() {
    let log = b"\x011000\n\n\
diff --git a b.py a b.py\nnew file mode 100644\nindex 000..e69\n\
diff --git \"q\\303\\251.rs\" \"q\\303\\251.rs\"\ndeleted file mode 100644\nindex e69..000\n\
diff --git x.rs y.rs\nsimilarity index 100%\nrename from x.rs\nrename to y.rs\n";
    let edits = &parse(&mut &log[..]).0[0].edits;
    let ends = |edit: &Edit| (edit.from.clone(), edit.to.clone());
    assert_eq!(ends(&edits[0]), (None, Some("a b.py".into())));
    assert_eq!(ends(&edits[1]), (Some("q\u{e9}.rs".into()), None));
    // One that is only renamed has no lines to tell of either.
    assert_eq!(ends(&edits[2]), (Some("x.rs".into()), Some("y.rs".into())));
}

#[cfg(test)]
const DAY: u32 = 86400;
/// What a commit did to a file: the path before, the path after and the runs
/// of lines.
#[cfg(test)]
type Told<'a> = (Option<&'a str>, Option<&'a str>, &'a [(u32, u32, u32)]);
#[cfg(test)]
fn commit_of(time: u32, edits: &[Told]) -> Commit {
    let edits = edits.iter().map(|&(from, to, runs)| Edit {
        from: from.map(str::to_owned),
        to: to.map(str::to_owned),
        runs: runs.to_vec(),
    });
    Commit {
        hash: String::new(),
        time,
        edits: edits.collect(),
    }
}

#[test]
fn lines_keep_their_times() {
    let mut files = HashMap::default();
    let mut commit = |time, edits: &[Told]| {
        apply(&mut files, &commit_of(time, edits), time);
        files.clone()
    };
    // Five lines written at 10.
    let files = commit(10, &[(None, Some("a"), &[(0, 0, 5)])]);
    assert_eq!(files["a"], [10; 5]);
    // The second is rewritten, two are put in after the fourth and the
    // last is taken out: the rest keep their times.
    let runs = [(1, 1, 1), (4, 0, 2), (4, 1, 0)];
    let files = commit(20, &[(Some("a"), Some("a"), &runs)]);
    assert_eq!(files["a"], [10, 20, 10, 10, 20, 20]);
    // Moved with one line put in at the top, while a new file takes its
    // old name: each has its own lines, whichever is told first.
    let new = (None, Some("a"), &[(0, 0, 1)][..]);
    let moved = (Some("a"), Some("b"), &[(0, 0, 1)][..]);
    let files = commit(30, &[new, moved]);
    assert_eq!(files["a"], [30]);
    assert_eq!(files["b"], [30, 10, 20, 10, 10, 20, 20]);
    // Removed, and a file changed only in its mode is left as it was.
    let files = commit(40, &[(Some("a"), None, &[(0, 1, 0)]), (None, None, &[])]);
    assert!(!files.contains_key("a"));
    assert_eq!(files["b"].len(), 7);
    // A run that reaches past the end of what is known does no harm.
    let files = commit(50, &[(Some("b"), Some("b"), &[(9, 4, 1)])]);
    assert_eq!(files["b"], [30, 10, 20, 10, 10, 20, 20, 50]);
}

#[test]
fn the_line_in_the_middle() {
    let now = 100 * u64::from(DAY);
    let at = |days: u32| (100 - days) * DAY;
    // Three of five lines are forty days old or more.
    let times = vec![at(1), at(90), at(40), at(2), at(60)];
    assert_eq!(middle(Some(&times), 5, now), 40);
    // Lines Git knows nothing of were written today: two of four.
    assert_eq!(middle(Some(&vec![at(50), at(70)]), 4, now), 50);
    assert_eq!(middle(Some(&vec![at(50)]), 4, now), 0);
    assert_eq!(middle(None, 3, now), 0);
    assert_eq!(middle(None, 0, now), 0);
}

#[test]
fn kept_and_read_back() {
    let mut state = State {
        latest: 77,
        ..State::default()
    };
    state
        .lines
        .insert("a b/\u{e9}.rs".to_owned(), vec![5, 5, 5, 9, 5, 5]);
    state.lines.insert("empty".to_owned(), vec![]);
    state.touched.insert("a b/\u{e9}.rs".to_owned(), (5, 9, 2));
    state.recent.push((9, "a b/\u{e9}.rs".to_owned(), 1, 1));
    let bytes = pack(&state);
    assert_eq!(unpack(&bytes), Some(state));
    // Anything else is not read as something it is not.
    assert_eq!(unpack(&bytes[..bytes.len() - 3]), None);
    assert_eq!(unpack(b"agmt history 1\nabc\n"), None);
    assert_eq!(unpack(b""), None);
}

#[test]
fn what_a_commit_did_to_a_file() {
    let mut state = State::default();
    let new = (None, Some("a"), &[(0, 0, 5)][..]);
    state.commit(&commit_of(DAY, &[new]), false);
    // Renamed and not changed: the new name is first seen now, and nothing
    // was put in or taken out.
    let renamed = (Some("a"), Some("b"), &[][..]);
    let other = (None, Some("c"), &[(0, 0, 2)][..]);
    state.commit(&commit_of(30 * DAY, &[renamed, other]), false);
    let edited = (Some("b"), Some("b"), &[(1, 2, 1)][..]);
    state.commit(&commit_of(40 * DAY, &[edited]), false);
    state.forget();
    assert_eq!(state.touched["a"], (DAY, DAY, 1));
    assert_eq!(state.touched["b"], (30 * DAY, 40 * DAY, 2));
    assert_eq!(state.lines["b"], [DAY, 40 * DAY, DAY, DAY]);
    // The first commit is long before the last, but of so few changes none is
    // forgotten.
    assert_eq!(
        state.recent,
        [
            (DAY, "a".to_owned(), 5, 0),
            (30 * DAY, "c".to_owned(), 2, 0),
            (40 * DAY, "b".to_owned(), 1, 2)
        ]
    );
    // What the first commit of all brought in is no change.
    let mut whole = State::default();
    whole.commit(&commit_of(39 * DAY, &[new]), true);
    assert!(whole.recent.is_empty());
    assert_eq!(whole.touched["a"], (39 * DAY, 39 * DAY, 1));
    assert_eq!(whole.lines["a"].len(), 5);

    let mut history = History {
        state,
        head: true,
        ..History::default()
    };
    // A change counts as recent for two weeks to the second.
    let now = u64::from(44 * DAY);
    history.settle(now);
    assert_eq!(history.change("c", false, 2).unwrap().added, 2);
    history.settle(now + 1);
    assert_eq!(history.change("c", false, 2), None);
    let change = Change {
        added: 1,
        deleted: 2,
        commits: 1,
        local: false,
    };
    assert_eq!(history.change("b", false, 4), Some(change));
    assert_eq!(
        history.dates("b", false),
        Dates {
            age: 4,
            born: 14,
            commits: 2,
            first: Some(30 * DAY),
        }
    );
    assert_eq!(history.dates("b", true).age, 0);
    assert_eq!(history.dates("never", false), Dates::default());
    assert_eq!(history.middle("b", 4), 43);
    // A file Git has not seen is all new.
    let new = history.change("new", true, 3).unwrap();
    assert_eq!((new.added, new.local), (3, true));
    assert_eq!(history.change("new", true, 0), None);
}

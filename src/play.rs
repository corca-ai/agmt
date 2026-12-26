//! The past of a city: the city at each of its commits, written as what
//! every commit changed.
//!
//! The city at the last commit is written whole, as any city is. Of the
//! commits before it only what a city is drawn from is written: how long
//! each file is and when it was written, and which files depend on which.
//! What is in the files at one of those commits is found when someone stops
//! there to look (`/at` in `serve.rs`).
//!
//! The commits are written in pieces of a hundred or so. A piece says how
//! the city stands at its first commit and what each commit after it did.
//! It is named by its commits, which never change, so a piece that is there
//! already is not made again, and a new commit costs only the last piece.

use crate::analyse::{Analysed, BUILD, Options, analyse, now};
use crate::git::quiet;
use crate::link::Link;
use crate::quick::{HashMap, HashSet};
use crate::shelf::{Learnt, Shelf};
use crate::source::Changes;
use crate::workers::threads;
use crate::{history, kept, languages, packages, progress, source, store, town};
use serde_json::{Value, json, value::RawValue};
use std::collections::BTreeMap as Map;
use std::path::Path;

/// A commit that is played.
struct Frame<'a> {
    hash: &'a str,
    time: u64,
    subject: &'a str,
}

/// Some commits that are written together, by their places among all that
/// are played.
#[derive(Clone)]
struct Piece {
    /// The first commit, at which the city is written whole in numbers.
    base: usize,
    /// The last commit. The next piece begins with the same one.
    end: usize,
    /// Whether the work tree follows after the last commit.
    open: bool,
    /// The name it is written under.
    name: String,
}

/// How many lines run from one file to another: calls, what classes extend,
/// and names.
type Counts = [u32; 3];

/// The city while one commit after the other is applied to it.
#[derive(Default)]
struct Laid {
    /// The name of what is in each file at the commit being looked at.
    oids: Map<String, String>,
    /// What the page is told of each file.
    said: Map<String, history::Times>,
    /// The files that depend on each other.
    pairs: Map<(String, String), Counts>,
    town: town::Town,
    /// The keys of all files it has had.
    used: HashSet<kept::Key>,
    /// Whether to compare the links after every commit with those of the
    /// whole city linked at once.
    check: bool,
}

/// What a commit did to the city.
struct Step {
    /// The files that changed, as they are now, or nothing if one is gone.
    files: Vec<(String, Option<history::Times>)>,
    /// The files whose dependencies on each other changed, with the numbers
    /// of lines there are now.
    pairs: Vec<((String, String), Counts)>,
}

/// The files that a commit added, changed and removed, as Git tells them.
type Marks = [Vec<usize>; 3];

/// The paths that occur in a piece. It refers to them by their numbers.
#[derive(Default)]
struct Paths {
    list: Vec<String>,
    numbers: HashMap<String, usize>,
}

impl Paths {
    fn number(&mut self, path: &str) -> usize {
        if let Some(&n) = self.numbers.get(path) {
            return n;
        }
        self.list.push(path.to_owned());
        self.numbers.insert(path.to_owned(), self.list.len() - 1);
        self.list.len() - 1
    }
    /// Pairs of files as one row of numbers, five for each pair.
    fn row<'a>(
        &mut self,
        pairs: impl ExactSizeIterator<Item = (&'a (String, String), &'a Counts)>,
    ) -> Vec<usize> {
        let mut row = Vec::with_capacity(pairs.len() * 5);
        for ((from, to), counts) in pairs {
            row.extend([self.number(from), self.number(to)]);
            row.extend(counts.iter().map(|&n| n as usize));
        }
        row
    }
}

/// The file a declaration is in: every key begins with the path of its file.
/// The name of a folder may have the same two colons in it that end the path.
fn home(key: &str) -> &str {
    let mut ends = key.match_indices("::").map(|(end, _)| &key[..end]);
    ends.find(|path| languages::tongue(path).is_some())
        .unwrap_or(key)
}

impl Laid {
    /// Puts in the files of `entries` as they are now and takes out those in
    /// `gone`. `history` stands at the commit that did this.
    fn lay(
        &mut self,
        entries: Vec<(source::Entry, Link)>,
        gone: Vec<String>,
        history: &history::History,
    ) -> Step {
        let mut files = Vec::new();
        let mut moved = Vec::new();
        for (entry, link) in entries {
            if packages::folder(&entry.path).is_some() {
                self.oids.insert(entry.path.clone(), entry.oid);
                moved.push((entry.path, Some(link)));
                continue;
            }
            let now = if link.unavailable {
                history::Times::unavailable()
            } else {
                history.times(&entry.path, entry.unseen, link.lines)
            };
            self.oids.insert(entry.path.clone(), entry.oid);
            let before = self.said.insert(entry.path.clone(), now.clone());
            if before.as_ref() != Some(&now) {
                files.push((entry.path.clone(), Some(now)));
            }
            moved.push((entry.path, Some(link)));
        }
        for path in gone {
            self.oids.remove(&path);
            if self.said.remove(&path).is_some() {
                files.push((path.clone(), None));
            }
            moved.push((path, None));
        }
        let lines = self.town.change(moved);
        if self.check {
            self.town.check();
        }
        // The counts of the pairs that are touched, as they were before.
        let mut was = Map::<(String, String), Counts>::new();
        for (kind, (removed, added)) in [lines.calls, lines.inheritance, lines.references]
            .into_iter()
            .enumerate()
        {
            for (list, by) in [(removed, -1i64), (added, 1)] {
                for (from, to) in list {
                    let (a, b) = (home(&from), home(&to));
                    if a == b {
                        continue;
                    }
                    let key = (a.to_owned(), b.to_owned());
                    let count = self.pairs.entry(key.clone()).or_default();
                    was.entry(key).or_insert(*count);
                    count[kind] = (i64::from(count[kind]) + by).max(0) as u32;
                }
            }
        }
        let mut pairs = Vec::new();
        for (key, before) in was {
            let now = self.pairs[&key];
            if now == [0; 3] {
                self.pairs.remove(&key);
            }
            if now != before {
                pairs.push((key, now));
            }
        }
        Step { files, pairs }
    }
}

impl Step {
    /// The step as the page reads it.
    fn written(self, marks: Marks, paths: &mut Paths) -> Box<RawValue> {
        #[derive(serde::Serialize)]
        struct Written {
            files: Vec<(usize, Option<history::Times>)>,
            marks: Marks,
            pairs: Vec<usize>,
        }
        let files = self.files.into_iter();
        raw(&Written {
            files: files
                .map(|(path, now)| (paths.number(&path), now))
                .collect(),
            marks,
            pairs: paths.row(self.pairs.iter().map(|(pair, counts)| (pair, counts))),
        })
    }
}

/// A piece as the page reads it. What is finished of it waits as text, which
/// takes a tenth of the memory.
#[derive(serde::Serialize)]
struct Content {
    /// The city at the first commit: its files, marks and pairs.
    files: Box<RawValue>,
    marks: Marks,
    pairs: Vec<usize>,
    paths: Vec<String>,
    steps: Vec<Box<RawValue>>,
}

fn raw(value: &impl serde::Serialize) -> Box<RawValue> {
    serde_json::value::to_raw_value(value).unwrap()
}

/// What is needed to write any piece of a past.
struct Past<'a> {
    frames: &'a [Frame<'a>],
    /// How many commits there are before the first one that is played.
    behind: usize,
    /// What the commits did to the lines of the files.
    commits: &'a HashMap<String, history::Commit>,
    shelf: &'a Shelf,
    now: u64,
    web: &'a Path,
    check: bool,
}
impl Past<'_> {
    /// How many bytes the cities that are laid out at the same time may take.
    const ROOM: usize = 6 << 30;

    /// What the commits of a piece did to the files, and what links every
    /// version of a file that they made.
    fn changed(&self, piece: &Piece) -> (Changes, Learnt) {
        let (base, end) = (piece.base, piece.end);
        // The commit before the first one, so that the first is told too. What
        // the first commit of the repository brought in is no change.
        let parent = if self.behind + base > 0 { "^" } else { "" };
        let before = format!("{}{parent}", self.frames[base].hash);
        let changes = source::changes(&before, self.frames[end].hash);
        // The versions are listed by file and in the order in which they were
        // made, since each is parsed with the help of the one before it.
        let mut versions = Map::<&String, Vec<&String>>::new();
        for frame in &self.frames[base + 1..=end] {
            for change in changes.get(frame.hash).into_iter().flatten() {
                if let Some(oid) = &change.oid {
                    let known = versions.entry(&change.path).or_default();
                    if !known.contains(&oid) {
                        known.push(oid);
                    }
                }
            }
        }
        let entries = versions
            .into_iter()
            .flat_map(|(path, oids)| oids.into_iter().map(move |oid| entry(path, oid)));
        let learnt = self.shelf.learn(entries.collect());
        (changes, learnt)
    }

    /// Finds what links these files, for a city that is being laid out.
    fn learn(&self, laid: &mut Laid, entries: Vec<source::Entry>) -> Vec<(source::Entry, Link)> {
        let (found, keys) = self.shelf.learn(entries);
        laid.used.extend(keys);
        found
    }

    /// Writes some of the pieces, one after the other. `history` stands at
    /// the first commit of the first piece. Returns the city as it is after
    /// the last piece, and a frame for the work tree if one was written.
    fn run(&self, due: &[Piece], mut history: history::History) -> (Laid, Option<Value>) {
        let mut work_tree = None;
        let mut laid = Laid::default();
        // The commit at which the city is laid out.
        let mut at = None;
        std::thread::scope(|scope| {
            let mut ahead: Option<std::thread::ScopedJoinHandle<_>> = None;
            for (place, piece) in due.iter().enumerate() {
                let (base, end) = (piece.base, piece.end);
                // The city is laid out anew at the beginning, and after a
                // piece that was there already and is not made again.
                if at != Some(base) {
                    if let Some(at) = at {
                        for frame in &self.frames[at + 1..=base] {
                            history.advance(self.commits.get(frame.hash), frame.time);
                        }
                    }
                    laid = Laid {
                        check: self.check,
                        ..Laid::default()
                    };
                    history.advance(None, self.frames[base].time);
                    let entries = source::commit(self.frames[base].hash);
                    let entries = self.learn(&mut laid, entries);
                    laid.lay(entries, Vec::new(), &history);
                }
                let mut paths = Paths::default();
                for path in laid.said.keys() {
                    paths.number(path);
                }
                // What a piece says must not depend on whether the city was laid
                // out anew for it or came from the piece before.
                for times in laid.said.values_mut() {
                    times.forget(self.frames[base].time);
                }
                let files = raw(&laid.said.values().collect::<Vec<_>>());
                let pairs = paths.row(laid.pairs.iter());
                // While this piece is laid out, the files of the next one are
                // read.
                let (changes, (found, keys)) = match ahead.take() {
                    Some(ahead) => ahead.join().unwrap(),
                    None => self.changed(piece),
                };
                if let Some(next) = due.get(place + 1) {
                    ahead = Some(scope.spawn(move || self.changed(next)));
                }
                laid.used.extend(keys);
                let mut versions: HashMap<(String, String), (source::Entry, Link)> = found
                    .into_iter()
                    .map(|(entry, link)| ((entry.path.clone(), entry.oid.clone()), (entry, link)))
                    .collect();
                let marks = self.marks(&changes, base, &mut paths);
                let mut steps = Vec::new();
                for commit in base + 1..=end {
                    let frame = &self.frames[commit];
                    history.advance(self.commits.get(frame.hash), frame.time);
                    let mut gone = Vec::new();
                    let mut entries = Vec::new();
                    let mut again = Vec::new();
                    for change in changes.get(frame.hash).into_iter().flatten() {
                        let path = &change.path;
                        let Some(oid) = &change.oid else {
                            gone.push(path.clone());
                            continue;
                        };
                        match versions.remove(&(path.clone(), oid.clone())) {
                            Some(version) => entries.push(version),
                            // The file has become again what it was before,
                            // and that version was used up then.
                            None => again.push(entry(path, oid)),
                        }
                    }
                    if !again.is_empty() {
                        entries.extend(self.learn(&mut laid, again));
                    }
                    let step = laid.lay(entries, gone, &history);
                    let marks = self.marks(&changes, commit, &mut paths);
                    steps.push(step.written(marks, &mut paths));
                    progress::more(1);
                }
                if piece.open
                    && let Some(step) = self.work_tree(&mut laid, &mut history, &mut paths)
                {
                    work_tree = Some(json!({"time": self.now, "subject": "Uncommitted changes"}));
                    steps.push(step);
                }
                let content = Content {
                    files,
                    marks,
                    pairs,
                    paths: paths.list,
                    steps,
                };
                history::insist();
                store::put(self.web, &piece.name, &content);
                self.shelf.clear();
                at = Some(end);
            }
        });
        (laid, work_tree)
    }

    /// The files that a commit is said to have changed.
    fn marks(&self, changes: &Changes, commit: usize, paths: &mut Paths) -> Marks {
        let mut marks = Marks::default();
        let changes = changes.get(self.frames[commit].hash);
        let shown = |change: &&source::Change| packages::folder(&change.path).is_none();
        for change in changes.into_iter().flatten().filter(shown) {
            let kind = match (&change.oid, change.added) {
                (None, _) => 2,
                (Some(_), true) => 0,
                (Some(_), false) => 1,
            };
            marks[kind].push(paths.number(&change.path));
        }
        marks
    }

    /// Goes on from the last commit to the work tree, and returns the step as
    /// the page reads it, or nothing if no file is different.
    fn work_tree(
        &self,
        laid: &mut Laid,
        history: &mut history::History,
        paths: &mut Paths,
    ) -> Option<Box<RawValue>> {
        history.settle(self.now);
        history.uncommitted(self.now);
        let found = source::work_tree();
        let there: HashSet<&str> = found.iter().map(|entry| entry.path.as_str()).collect();
        let gone: Vec<String> = laid
            .oids
            .keys()
            .filter(|path| !there.contains(path.as_str()))
            .cloned()
            .collect();
        let entries: Vec<source::Entry> = found
            .into_iter()
            .filter(|entry| entry.unseen || laid.oids.get(&entry.path) != Some(&entry.oid))
            .collect();
        if entries.is_empty() && gone.is_empty() {
            return None;
        }
        let mut marks = Marks::default();
        let shown = |path: &str| packages::folder(path).is_none();
        for entry in entries.iter().filter(|entry| shown(&entry.path)) {
            let kind = usize::from(laid.oids.contains_key(&entry.path));
            marks[kind].push(paths.number(&entry.path));
        }
        for path in gone.iter().filter(|path| shown(path)) {
            marks[2].push(paths.number(path));
        }
        let entries = self.learn(laid, entries);
        let step = laid.lay(entries, gone, history);
        Some(step.written(marks, paths))
    }
}

/// A file of a commit that has not been read yet.
fn entry(path: &str, oid: &str) -> source::Entry {
    source::Entry {
        path: path.to_owned(),
        oid: oid.to_owned(),
        unseen: false,
        text: None,
    }
}

/// How many commits are written together. A piece of them begins with the
/// whole city in numbers, so the page can begin at any of them. A test can
/// ask for fewer, to have several pieces of few commits.
fn piece_length() -> usize {
    const LENGTH: usize = 128;
    std::env::var("AGMT_SEGMENT")
        .ok()
        .and_then(|n| n.parse().ok())
        .filter(|&n| n > 0)
        .unwrap_or(LENGTH)
}

/// Cuts the commits into pieces. A piece begins where the number of commits
/// since the first one of the repository is round, and not where that of the
/// commits that are played is. So the pieces stay the same when commits are
/// added.
///
/// `behind` is how many commits there are before the first one that is played.
/// The last piece goes on to the work tree as it is `now`, if that is given.
fn pieces(frames: &[Frame], behind: usize, now: Option<u64>) -> Vec<Piece> {
    let length = piece_length();
    let mut bases = vec![0];
    bases.extend((1..frames.len()).filter(|at| (behind + at).is_multiple_of(length)));
    let (length, now) = (length.to_string(), now.map(|now| now.to_string()));
    let piece = |(i, &base): (usize, &usize)| {
        let end = bases.get(i + 1).copied().unwrap_or(frames.len() - 1);
        let now = now.as_ref().filter(|_| i + 1 == bases.len());
        // The number of commits before it changes when more is fetched of a
        // shallow clone, and then the files get other ages.
        let before = (behind + base).to_string();
        let mut parts: Vec<&[u8]> = vec![BUILD.as_bytes(), b"segment", length.as_bytes()];
        parts.push(before.as_bytes());
        parts.extend(frames[base..=end].iter().map(|frame| frame.hash.as_bytes()));
        parts.extend(now.map(|now| now.as_bytes()));
        let name = store::piece_name(&kept::key(&parts));
        Piece {
            base,
            end,
            open: now.is_some(),
            name,
        }
    };
    bases.iter().enumerate().map(piece).collect()
}

/// Divides the pieces into at most `count` runs of neighbours that take about
/// the same time. The number of files that the commits changed is the
/// measure, since some commits change a file or two and some a thousand.
fn runs<'a>(
    due: &'a [Piece],
    count: usize,
    chain: &[&str],
    commits: &HashMap<String, history::Commit>,
) -> Vec<&'a [Piece]> {
    // The work before each piece. Every piece has some work of its own,
    // however little its commits changed.
    let mut all = 0;
    let before: Vec<usize> = due
        .iter()
        .map(|piece| {
            let files = |hash: &&str| commits.get(*hash).map_or(0, |commit| commit.files());
            let before = all;
            all += 512
                + chain[piece.base..=piece.end]
                    .iter()
                    .map(files)
                    .sum::<usize>();
            before
        })
        .collect();
    (0..count)
        .map(|run| {
            let from = |run: usize| before.partition_point(|&before| before * count < run * all);
            &due[from(run)..from(run + 1)]
        })
        .filter(|run| !run.is_empty())
        .collect()
}

/// Remembers what `play` returned, in a folder with a few such files.
fn remember(path: &Path, city: &Analysed, timeline: &str) {
    let dir = path.parent().unwrap();
    if std::fs::read_dir(dir).is_ok_and(|all| all.count() >= 16) {
        std::fs::remove_dir_all(dir).ok();
    }
    std::fs::create_dir_all(dir).ok();
    std::fs::write(path, serde_json::to_vec(&(city, timeline)).unwrap()).ok();
}

/// Panics if the city that was laid out commit by commit has other files than
/// the one that was read whole.
fn compare(laid: &Map<String, String>, whole: &[(String, String)]) {
    let odd: Vec<&str> = whole
        .iter()
        .filter(|(path, oid)| laid.get(path) != Some(oid))
        .map(|(path, _)| path.as_str())
        .take(8)
        .collect();
    assert!(
        odd.is_empty() && whole.len() == laid.len(),
        "the city laid out commit by commit is not the city read whole: {} files against {}; {odd:?}",
        whole.len(),
        laid.len(),
    );
}

/// Whether these files, with the names Git gives their contents, are those of
/// a commit.
fn is_commit(files: &[(String, String)], commit: &str) -> bool {
    let of_commit = source::commit(commit);
    let of_commit = of_commit.iter().map(|entry| (&entry.path, &entry.oid));
    files.iter().map(|(path, oid)| (path, oid)).eq(of_commit)
}

/// Writes the city and its past: the last `count` commits that lead to it
/// along first parents. Returns the city and the name of the piece that lists
/// the commits, if there are any.
pub fn play(options: &Options, web: &Path, count: usize) -> (Analysed, Option<String>) {
    let tip = options.commit.as_deref().unwrap_or("HEAD");
    let log = quiet(&[
        "log",
        "--first-parent",
        &format!("-n{}", count.max(1)),
        "--format=%H%x00%ct%x00%s",
        tip,
        // Says that `tip` is no path, though a file may have its name.
        "--",
    ])
    .unwrap_or_default();
    let mut frames: Vec<Frame> = log
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\0');
            Some(Frame {
                hash: parts.next()?,
                // Git gives no time where the commit has none that it can
                // read. Without the commit, what it did would be missing.
                time: parts.next()?.parse().unwrap_or(0),
                subject: parts.next()?,
            })
        })
        .collect();
    frames.reverse();
    let now = options.now.unwrap_or_else(now);
    let whole = Options {
        commit: options.commit.clone(),
        name: options.name.clone(),
        json: None,
        times: options.times,
        history: None,
        unlisted: false,
        now: Some(now),
    };
    if frames.is_empty() {
        return (analyse(&whole, web), None);
    }
    let start = std::time::Instant::now();
    let lap = |name: &str| {
        if options.times {
            eprintln!("{:>7.1} ms  {name}", start.elapsed().as_secs_f64() * 1e3);
        }
    };
    let chain: Vec<&str> = frames.iter().map(|frame| frame.hash).collect();
    let cache = kept::folder();
    let behind = quiet(&["rev-list", "--first-parent", "--count", tip, "--"])
        .and_then(|count| count.trim().parse::<usize>().ok())
        .map_or(0, |all| all.saturating_sub(frames.len()));
    // Commits never change. If the same ones are asked for again, without a
    // work tree after them, the last answer still holds for as long as its
    // pieces are there.
    let remembered = cache
        .as_ref()
        .filter(|_| options.commit.is_some())
        .map(|dir| {
            let name = options.name.as_deref().unwrap_or("");
            let before = behind.to_string();
            let mut parts: Vec<&[u8]> = vec![BUILD.as_bytes(), name.as_bytes(), before.as_bytes()];
            parts.extend(chain.iter().map(|hash| hash.as_bytes()));
            dir.join("played").join(kept::hex(&kept::key(&parts)))
        });
    // To check every commit, all of them have to be made again.
    let check = std::env::var_os("AGMT_CHECK").is_some();
    let known = remembered
        .as_ref()
        .filter(|_| !check)
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<(Analysed, String)>(&bytes).ok())
        .filter(|(city, _)| {
            let mut pieces = city.packs.iter().chain([&city.main]);
            pieces.all(|piece| store::renew(&web.join(piece)))
        });
    if let Some((city, timeline)) = known {
        lap("known from the last time");
        return (city, Some(timeline));
    }
    let work_tree = options.commit.is_none();
    let mut all = pieces(&frames, behind, work_tree.then_some(now));
    let is_due = |piece: &Piece| piece.open || check || !store::renew(&web.join(&piece.name));
    let mut due: Vec<Piece> = all.iter().filter(|piece| is_due(piece)).cloned().collect();
    // If many pieces are due, their history is read first. It leads up to the
    // last commit, so `analyse` finds it there and does not read it again.
    let many = due.len() > 2;
    let commits = many.then(|| {
        let chain = &chain[due[0].base..];
        progress::begin("read", chain.len());
        let commits = history::follow(chain);
        lap("the past read");
        commits
    });
    let mut city = analyse(&whole, web);
    lap("last commit written whole");
    history::insist();
    // Where the work tree is as its commit, the last piece ends with that, and
    // is mostly there already.
    if work_tree && !city.unseen && is_commit(&city.files, chain[chain.len() - 1]) {
        let last = pieces(&frames, behind, None).pop().unwrap();
        all.pop();
        due.pop();
        if is_due(&last) {
            due.push(last.clone());
        }
        all.push(last);
    }
    let commits = commits.unwrap_or_else(|| {
        due.first().map_or_else(HashMap::default, |first| {
            history::stretch(&chain[first.base..])
        })
    });
    let shelf = Shelf::new(kept::Kept::open(cache.map(|dir| dir.join("facts"))));
    // Many pieces are made in several runs at once. A run holds a whole city
    // in memory, so there are fewer of them if the city is large, and it has
    // to lay that city out first, so it should have a few pieces to make. One
    // run for every three cores is enough: most of the work is reading files,
    // which each run spreads over all cores, and more runs would hardly be
    // faster but take up to half as much memory again.
    let at_once = (Past::ROOM / city.weight.max(1)).clamp(1, threads().div_ceil(3));
    let count = if many {
        (2 * at_once).min(due.len().div_ceil(3))
    } else {
        due.len().min(1)
    };
    progress::begin("lay", due.iter().map(|piece| piece.end - piece.base).sum());
    let runs = runs(&due, count, &chain, &commits);
    let begins: Vec<usize> = runs.iter().map(|run| run[0].base).collect();
    let past = Past {
        frames: &frames,
        behind,
        commits: &commits,
        shelf: &shelf,
        now,
        web,
        check,
    };
    let done = history::hand_out(&chain, &commits, &begins, at_once, |run, history| {
        let done = past.run(runs[run], history);
        let end = runs[run].last().unwrap().end;
        lap(&format!("commits {} to {end} written", begins[run]));
        done
    });
    let mut uncommitted = None;
    if let Some((laid, frame)) = done.into_iter().last() {
        shelf.save(&laid.used);
        uncommitted = frame;
        // A work tree may have changed since it was read, so it is compared
        // only for a check. A commit always has to be the same.
        if (check || !work_tree) && due.last().is_some_and(|last| last.end + 1 == frames.len()) {
            compare(&laid.oids, &city.files);
        }
        // The program ends soon and gives all memory back at once. Freeing
        // the city piece by piece would take longer.
        std::mem::forget(laid);
    }
    lap("the past written");
    let frames: Vec<Value> = frames
        .iter()
        .map(|frame| json!({"revision": frame.hash, "time": frame.time, "subject": frame.subject}))
        .chain(uncommitted)
        .collect();
    let segments: Vec<Value> = all
        .iter()
        .map(|piece| json!({"base": piece.base, "piece": piece.name}))
        .collect();
    let mut timeline = json!({"format": 2, "frames": frames, "segments": segments});
    if work_tree {
        // The city at the end of the past is the one of the work tree, whose
        // ages count back from now and not from its last commit.
        timeline["now"] = json!(now);
    }
    let timeline = store::piece(web, "timeline", &timeline);
    city.packs.extend(all.into_iter().map(|piece| piece.name));
    city.packs.push(timeline.clone());
    if let Some(path) = &remembered {
        remember(path, &city, &timeline);
    }
    (city, Some(timeline))
}

#[test]
fn a_declaration_is_in_the_file_its_key_begins_with() {
    for (key, file) in [
        ("src/a.rs::class A:1:7", "src/a.rs"),
        ("a::b/c.ts::run", "a::b/c.ts"),
    ] {
        assert_eq!(home(key), file);
    }
}

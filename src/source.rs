//! Which files there are to read, and what is in them.
//!
//! A file is known by the name Git gives its content, its `oid`. Two files
//! with the same oid have the same content, in whatever commit or work tree
//! they are found. So what was once made of a file need never be made
//! again, and only a file that is not known yet has to be read at all.
//!
//! A commit's files are read from Git's own store, so any commit can be
//! looked at without being checked out. Of a work tree, the files that are
//! as the index has them are read the same way. Only the few that differ
//! from the index or are not in it are read from the disk.

use crate::git::{command, git, start};
use crate::languages::{SOURCES, foreign, wanted};
use crate::packages;
use crate::quick::HashMap;
use crate::workers::threads;
use std::collections::{BTreeMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::{Condvar, Mutex};

/// The text of a file, or nothing where it does not hold text.
type Text = Option<String>;

pub struct Entry {
    pub path: String,
    /// The name of its content.
    pub oid: String,
    /// Not in the index: Git has never seen it.
    pub unseen: bool,
    /// Its text, once the file has been read. It stays empty if Git does not
    /// have the file, as in a partial clone.
    pub text: Option<Text>,
}

/// What a commit did to one file.
pub struct Change {
    pub path: String,
    /// The name of what is in the file now, or nothing if it is gone.
    pub oid: Option<String>,
    /// Whether the commit added the file.
    pub added: bool,
}
/// What each commit did to the files of the city, by the name of the commit.
pub type Changes = HashMap<String, Vec<Change>>;

/// Whether a file is read: it stands in the city, or tells how its package is
/// called.
fn read(path: &str) -> bool {
    wanted(path) || (packages::folder(path).is_some() && !foreign(path))
}

/// The bytes of a file as text. Old files may be in Latin-1, where each byte is
/// one character, so bytes that are not UTF-8 are read as that. What was in some
/// other encoding shows wrong letters, but mostly in comments only.
fn text(bytes: Vec<u8>) -> Text {
    let text = String::from_utf8(bytes).unwrap_or_else(|error| {
        let mut text = String::new();
        for chunk in error.as_bytes().utf8_chunks() {
            text.push_str(chunk.valid());
            text.extend(chunk.invalid().iter().map(|byte| char::from(*byte)));
        }
        text
    });
    Some(text).filter(|text| !text.contains('\0'))
}

#[test]
fn a_file_in_latin_1_is_text() {
    let read = |bytes: &[u8]| text(bytes.to_vec());
    assert_eq!(
        read(b"// \xe9t\xe9 \xc3\xa9").unwrap(),
        "// \u{e9}t\u{e9} \u{e9}"
    );
    assert_eq!(read(b"\xff\xfea\0"), None);
}

/// The name Git gives a file of these bytes: the SHA-1 of a short heading
/// and the bytes. It is worked out here because starting Git to ask for it
/// would take longer than reading the files.
fn oid(bytes: &[u8]) -> String {
    let mut state: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let head = format!("blob {}\0", bytes.len());
    let length = ((head.len() + bytes.len()) as u64) * 8;
    let mut tail = vec![0x80u8];
    while (head.len() + bytes.len() + tail.len()) % 64 != 56 {
        tail.push(0);
    }
    tail.extend_from_slice(&length.to_be_bytes());
    let mut all = head.as_bytes().iter().chain(bytes).chain(&tail).copied();
    let mut block = [0u8; 64];
    loop {
        let mut filled = 0;
        for slot in block.iter_mut() {
            match all.next() {
                Some(byte) => {
                    *slot = byte;
                    filled += 1;
                }
                None => break,
            }
        }
        if filled < 64 {
            break;
        }
        let mut w = [0u32; 80];
        for (i, word) in block.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = state;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i / 20 {
                0 => ((b & c) | (!b & d), 0x5A827999),
                1 => (b ^ c ^ d, 0x6ED9EBA1),
                2 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let next = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = next;
        }
        for (sum, value) in state.iter_mut().zip([a, b, c, d, e]) {
            *sum = sum.wrapping_add(value);
        }
    }
    state.iter().map(|word| format!("{word:08x}")).collect()
}

/// The files of the work tree: what Git tracks and what it has not been
/// told to ignore.
pub fn work_tree() -> Vec<Entry> {
    let root = std::env::current_dir().unwrap();
    // Files are compared with this form of the root, since Windows writes a
    // canonical path in another way than an ordinary one.
    let canonical_root = root.canonicalize().unwrap();
    // Three questions are asked of Git at the same time: what is in the
    // index, which tracked files differ from it, and which files are not
    // tracked. Git answers the second from the sizes and times it remembers,
    // as `git status` does, and reads no file that looks unchanged.
    let asked = |args: &[&str]| {
        let mut all = args.to_vec();
        all.push("--");
        all.extend(SOURCES);
        all.push("*package.json");
        git(&all)
    };
    let (index, changed, others) = std::thread::scope(|scope| {
        let changed = scope.spawn(|| asked(&["--work-tree=.", "diff-files", "-z", "--name-only"]));
        let others = scope.spawn(|| {
            asked(&[
                "--work-tree=.",
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
            ])
        });
        let index = git(&["ls-files", "-s", "-z"]);
        (index, changed.join().unwrap(), others.join().unwrap())
    });
    let changed: HashSet<&str> = changed.split_terminator('\0').collect();
    // Of each path, its oid if the index has the file as it is, and whether
    // Git has never seen it. Each path is listed once, though a file in an
    // unfinished merge is in the index several times.
    let mut found = BTreeMap::<&str, (Option<&str>, bool)>::new();
    for row in index.split_terminator('\0') {
        let Some((about, path)) = row.split_once('\t') else {
            continue;
        };
        if !read(path) {
            continue;
        }
        let mut about = about.split(' ');
        let (Some(mode), Some(oid), Some(stage)) = (about.next(), about.next(), about.next())
        else {
            continue;
        };
        let clean = stage == "0" && !changed.contains(path);
        // Only modes that begin so are files: the others are symbolic links
        // and submodules.
        if clean && !mode.starts_with("100") {
            continue;
        }
        found.insert(path, (clean.then_some(oid), false));
    }
    for path in others.split_terminator('\0') {
        if read(path) {
            found.entry(path).or_insert((None, true));
        }
    }
    found
        .into_iter()
        .filter_map(|(path, (known, unseen))| {
            if let Some(oid) = known {
                return Some(Entry {
                    path: path.into(),
                    oid: oid.into(),
                    unseen,
                    text: None,
                });
            }
            let file = root.join(path);
            let meta = file.symlink_metadata().ok()?;
            // A folder on the way may be a link that leads out of the
            // repository.
            let within = |path: std::path::PathBuf| path.starts_with(&canonical_root);
            if !meta.is_file() || !file.canonicalize().is_ok_and(within) {
                return None;
            }
            let bytes = std::fs::read(&file).unwrap_or_default();
            Some(Entry {
                path: path.into(),
                oid: oid(&bytes),
                unseen,
                text: Some(text(bytes)),
            })
        })
        .collect()
}

/// The files of a commit.
pub fn commit(commit: &str) -> Vec<Entry> {
    let tree = git(&["ls-tree", "-r", "-z", commit]);
    let mut entries: Vec<Entry> = tree
        .split_terminator('\0')
        .filter_map(|row| {
            let (about, path) = row.split_once('\t')?;
            let mut about = about.split(' ');
            let (mode, kind, oid) = (about.next()?, about.next()?, about.next()?);
            (kind == "blob" && mode.starts_with("100") && read(path)).then(|| Entry {
                path: path.into(),
                oid: oid.into(),
                unseen: false,
                text: None,
            })
        })
        .collect();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    entries
}

/// What each commit after `from` up to `to` did to the files of the city.
/// Only first parents are followed.
pub fn changes(from: &str, to: &str) -> Changes {
    let log = git(&[
        "log",
        "--first-parent",
        "-m",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "-z",
        "--format=%x01%H",
        &format!("{from}..{to}"),
    ]);
    let mut commits = Changes::default();
    let mut current: Option<&mut Vec<Change>> = None;
    let mut parts = log.split('\0');
    while let Some(part) = parts.next() {
        let part = part.trim_start_matches('\n');
        if let Some(hash) = part.strip_prefix('\u{1}') {
            current = Some(commits.entry(hash.trim().to_owned()).or_default());
        } else if let Some(about) = part.strip_prefix(':') {
            let Some(path) = parts.next() else { break };
            // The old mode, the new one, the old oid, the new one and the
            // status.
            let mut about = about.split(' ');
            let (old, new, oid) = (about.next(), about.next(), about.nth(1));
            if let (Some(list), Some(old), Some(new), Some(oid)) = (current.as_mut(), old, new, oid)
                && read(path)
            {
                // Links and submodules are no files of the city. If one takes
                // the place of a file, the file is gone. The mode of what is
                // not there is all zeros.
                let (was, is) = (old.starts_with("100"), new.starts_with("100"));
                if was || is {
                    list.push(Change {
                        path: path.to_owned(),
                        oid: is.then(|| oid.to_owned()),
                        added: !was,
                    });
                }
            }
        }
    }
    commits
}

/// A Git that gives the contents of files, as many as it is asked for.
struct Giver {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}
/// Those that nobody asks at the moment, and how many there are in all. A past
/// reads files thousands of times, and starting a Git for each would take
/// longer than the reading. They end with the program, which closes their input.
static GIVERS: Mutex<(Vec<Giver>, usize)> = Mutex::new((Vec::new(), 0));
/// Told whenever one is given back or has ended.
static FREE: Condvar = Condvar::new();

impl Giver {
    fn new() -> Giver {
        let mut git = command();
        git.args(["cat-file", "--batch"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = start(&mut git).unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::with_capacity(1 << 20, child.stdout.take().unwrap());
        Giver {
            child,
            input,
            output,
        }
    }
    /// The next answer: the text of one file, or nothing in the inner option
    /// if Git does not have it. The outer one is empty if this Git has failed.
    fn next(&mut self) -> Option<Option<Text>> {
        let mut heading = String::new();
        if self.output.read_line(&mut heading).unwrap_or(0) == 0 {
            return None;
        }
        // "<name> blob <size>", or "<name> missing".
        let size = heading.trim_end().rsplit(' ').next();
        let Some(size) = size.and_then(|size| size.parse::<usize>().ok()) else {
            return Some(None);
        };
        let mut bytes = vec![0; size + 1];
        self.output.read_exact(&mut bytes).ok()?;
        bytes.pop();
        Some(Some(text(bytes)))
    }
}

/// Reads the texts of these files from Git's store, with one Git. There is
/// nothing for those that could not be read.
fn batch(oids: &[&str]) -> Vec<Option<Text>> {
    /// How many files are asked for before the answers are read. The names of
    /// so many fit into the pipe. With more, Git might wait for its answers to
    /// be taken while this waits for it to take the names.
    const ASKED: usize = 64;
    // More of them than there are cores would only take memory, and the files
    // that a program may have open.
    let busy = |(idle, all): &mut (Vec<Giver>, usize)| idle.is_empty() && *all >= threads();
    let mut givers = FREE.wait_while(GIVERS.lock().unwrap(), busy).unwrap();
    let idle = givers.0.pop();
    givers.1 += usize::from(idle.is_none());
    drop(givers);
    let mut git = idle.unwrap_or_else(Giver::new);
    let mut texts = Vec::with_capacity(oids.len());
    for asked in oids.chunks(ASKED) {
        git.input
            .write_all((asked.join("\n") + "\n").as_bytes())
            .ok();
        texts.extend(asked.iter().map_while(|_| git.next()));
    }
    if texts.len() == oids.len() {
        GIVERS.lock().unwrap().0.push(git);
    } else {
        git.child.kill().ok();
        git.child.wait().ok();
        GIVERS.lock().unwrap().1 -= 1;
        texts.resize(oids.len(), None);
    }
    FREE.notify_one();
    texts
}

/// Reads those of the entries at `places` whose text is not there yet from
/// Git's store, with a few Gits at once.
pub fn load(entries: &mut [Entry], places: impl IntoIterator<Item = usize>) {
    let missing: Vec<usize> = places
        .into_iter()
        .filter(|&i| entries[i].text.is_none())
        .collect();
    let oids: Vec<&str> = missing.iter().map(|&i| entries[i].oid.as_str()).collect();
    for (i, text) in missing.into_iter().zip(blobs(&oids)) {
        if text.is_none() {
            crate::history::note_untold();
        }
        entries[i].text = text;
    }
}

fn blobs(oids: &[&str]) -> Vec<Option<Text>> {
    // Starting another Git is worth it only for so many more files.
    let readers = threads().min(6).min(oids.len().div_ceil(64)).max(1);
    let share = oids.len().div_ceil(readers).max(1);
    std::thread::scope(|scope| {
        let readers: Vec<_> = oids
            .chunks(share)
            .map(|part| scope.spawn(move || batch(part)))
            .collect();
        readers
            .into_iter()
            .flat_map(|reader| reader.join().unwrap())
            .collect()
    })
}

#[test]
fn named_as_git_names_it() {
    assert_eq!(oid(b""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
    assert_eq!(
        oid(b"what is up, doc?"),
        "bd9dbf5aae1a3862dd1526723246b20206e5fc37"
    );
    // Longer than one block, and a length that leaves no room for its own
    // count in the last.
    let long: Vec<u8> = (0..119u8).collect();
    assert_eq!(oid(&long).len(), 40);
    assert_ne!(oid(&long), oid(&long[..118]));
}

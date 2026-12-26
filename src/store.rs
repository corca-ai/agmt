//! A city as the page reads it: written into `web/` in pieces, each under a
//! name made from what is in it.
//!
//! The files are cut into groups, and a hash of the paths says where, not a
//! count of files. A file that changes then changes its own group and no
//! other, and a file that comes or goes moves no other file into another
//! group. So two commits of one repository share every group they do not
//! differ in. A group that is already there is not read, packed or written
//! again, which is nearly all of them nearly every time, and the page that
//! has one commit has most of the next.
//!
//! The files are grouped twice. The groups of `texts` hold what is in the
//! files, which the page fetches when a file is opened. The groups of
//! `facts` hold what was found in them, which it fetches at the start. One
//! small record describes the city as a whole: its files, where the pieces
//! are, and the lines between its parts. `manifest.json` lists the cities.

use crate::kept::{Key, hex, key};
use crate::link::{Line, Site};
use crate::quick::HashMap;
use crate::references::Named;
use flate2::{Compression, write::GzEncoder};
use serde_json::{Value, json};
use std::io::Write;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// One file, as much of it as is needed to say what group it is in and
/// what the group holds.
pub struct Member<'a> {
    pub path: &'a str,
    pub oid: &'a str,
    /// The size of its text.
    pub bytes: usize,
    /// The size of what is shown of it, as `Kept` holds it.
    pub shown: usize,
}

/// Where the groups begin and end. Of each file the hash of its path and its
/// size are given. A new group begins at about one hash in `every`, and
/// where one more file would make the group larger than `limit`.
fn cuts(files: &[(u64, usize)], every: u64, limit: usize) -> Vec<Range<usize>> {
    let mut groups = Vec::new();
    let (mut start, mut size) = (0, 0);
    for (i, &(hash, bytes)) in files.iter().enumerate() {
        if i > start && ((hash ^ (hash >> 29)) % every == 0 || size + bytes > limit) {
            groups.push(start..i);
            start = i;
            size = 0;
        }
        size += bytes;
    }
    if start < files.len() {
        groups.push(start..files.len());
    }
    groups
}

fn gzip(bytes: &[u8], level: u32) -> Vec<u8> {
    let mut out = GzEncoder::new(Vec::with_capacity(bytes.len() / 4), Compression::new(level));
    out.write_all(bytes).unwrap();
    out.finish().unwrap()
}

/// Where a piece with this key is, seen from `web/`.
pub fn piece_name(key: &Key) -> String {
    format!("packs/{}.bin", hex(key))
}

/// Writes a file beside its place and then moves it there, so that nobody
/// reads half of it.
pub fn replace(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let fresh = file.with_file_name(format!(".{}-{name}", std::process::id()));
    let done = std::fs::write(&fresh, bytes).and_then(|()| std::fs::rename(&fresh, file));
    if done.is_err() {
        std::fs::remove_file(&fresh).ok();
    }
    done
}

/// The same for a file that the page cannot do without. If it cannot be
/// written, as on a full disk, the program ends. Two runs that write the same
/// piece write the same bytes.
fn place(web: &Path, name: &str, bytes: &[u8]) {
    let file = web.join(name);
    replace(&file, bytes).unwrap_or_else(|error| unwritable(&file, error));
}
fn unwritable(file: &Path, error: std::io::Error) -> ! {
    eprintln!("{} could not be written: {error}", file.display());
    std::process::exit(1)
}

/// The groups of texts and of facts: the files of each group and the name of
/// its piece.
pub struct Groups {
    pub texts: Vec<(Range<usize>, String)>,
    pub facts: Vec<(Range<usize>, String)>,
}

/// How the files are grouped, and what the piece of each group is called.
/// `build` names the build of the analyser and goes into the names of the
/// facts, since another build may find other facts in the same file.
pub fn groups(files: &[Member], build: &str) -> Groups {
    let hashes: Vec<u64> = files
        .iter()
        .map(|file| u64::from_le_bytes(key(&[file.path.as_bytes()])[..8].try_into().unwrap()))
        .collect();
    let named = |kind: &str, groups: Vec<Range<usize>>| {
        groups
            .into_iter()
            .map(|group| {
                let mut parts: Vec<&[u8]> = vec![kind.as_bytes()];
                for file in &files[group.clone()] {
                    // The facts of a file contain its path. Its text is the
                    // same under any path.
                    if kind != "texts" {
                        parts.push(file.path.as_bytes());
                    }
                    parts.push(file.oid.as_bytes());
                }
                (group, piece_name(&key(&parts)))
            })
            .collect()
    };
    let sized = |size: fn(&Member) -> usize| -> Vec<(u64, usize)> {
        hashes.iter().copied().zip(files.iter().map(size)).collect()
    };
    // Texts are fetched for one file at a time, so their groups are small.
    // All facts are fetched at the start, in fewer and larger groups.
    Groups {
        texts: named("texts", cuts(&sized(|f| f.bytes), 32, 512 << 10)),
        facts: named(
            &format!("facts {build}"),
            cuts(&sized(|f| f.shown), 192, 1 << 20),
        ),
    }
}

/// A piece that has to be written.
pub struct Lacking<'a> {
    pub group: &'a Range<usize>,
    name: &'a str,
    /// Whether it is a group of texts, and not of facts.
    pub texts: bool,
}

/// The pieces that are not there yet. The others count as written now.
pub fn lacking<'a>(web: &Path, groups: &'a Groups) -> Vec<Lacking<'a>> {
    let of = |groups: &'a [(Range<usize>, String)], texts| {
        groups
            .iter()
            .map(move |(group, name)| Lacking { group, name, texts })
    };
    // Files with the same text may each be a group, and one piece holds both.
    let mut known = std::collections::HashSet::new();
    of(&groups.texts, true)
        .chain(of(&groups.facts, false))
        .filter(|piece| known.insert(piece.name) && !renew(&web.join(piece.name)))
        .collect()
}

/// Writes the pieces that are not there yet. `text` and `shown` give what is
/// in a file and what is shown of it, as JSON.
pub fn write<T, S>(web: &Path, lacking: &[Lacking], text: T, shown: S)
where
    T: Fn(usize) -> Vec<u8> + Sync,
    S: Fn(usize) -> Vec<u8> + Sync,
{
    let packs = web.join("packs");
    std::fs::create_dir_all(&packs).unwrap_or_else(|error| unwritable(&packs, error));
    crate::workers::some(lacking.len(), crate::workers::threads().min(12), |i| {
        let piece = &lacking[i];
        let mut all = vec![b'['];
        for file in piece.group.clone() {
            if all.len() > 1 {
                all.push(b',');
            }
            all.extend(if piece.texts { text(file) } else { shown(file) });
        }
        all.push(b']');
        // A few pieces are each packed by many threads. Many pieces are
        // packed one to a thread.
        let packed = if lacking.len() <= 4 {
            gzip_fast(&all, 5)
        } else {
            gzip(&all, 5)
        };
        place(web, piece.name, &packed);
    });
}

/// The record of a city, as the page reads it. `record` writes the lists
/// that are skipped here.
#[derive(serde::Serialize)]
pub struct City<'a> {
    pub project: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<&'a str>,
    #[serde(skip)]
    pub files: Vec<Value>,
    /// The pieces of the texts.
    pub chunks: Vec<&'a str>,
    /// The pieces of the facts, with the number of files in each.
    pub facts: Vec<(&'a str, usize)>,
    /// The number of every declaration, by its key.
    #[serde(skip)]
    pub numbers: HashMap<&'a str, u32>,
    #[serde(skip)]
    pub references: &'a [Named<'a>],
    #[serde(skip)]
    pub inheritance: &'a [Named<'a>],
    /// The calls.
    #[serde(skip)]
    pub new: &'a [Line<'a, Site>],
}

/// Packs with many threads what unpacks to the same as the result of
/// `gzip`. The bytes are cut into stretches that are packed separately. A
/// flush ends each of them on a whole byte, so they can be joined.
fn gzip_fast(bytes: &[u8], level: u32) -> Vec<u8> {
    use flate2::{Compress, FlushCompress, Status};
    const STRETCH: usize = 1 << 18;
    let count = bytes.len().div_ceil(STRETCH).max(1);
    let parts = crate::workers::each(count, |at| {
        let part = &bytes[at * STRETCH..((at + 1) * STRETCH).min(bytes.len())];
        let mut packer = Compress::new(Compression::new(level), false);
        let mut out = Vec::with_capacity(part.len() / 3 + 256);
        let flush = if at + 1 == count {
            FlushCompress::Finish
        } else {
            FlushCompress::Sync
        };
        loop {
            let taken = packer.total_in() as usize;
            let before = out.len();
            let status = packer
                .compress_vec(&part[taken..], &mut out, flush)
                .unwrap();
            let done = packer.total_in() as usize == part.len();
            match flush {
                FlushCompress::Finish if status == Status::StreamEnd => break,
                // Everything was read and there is room left over, so
                // everything has been written too.
                FlushCompress::Sync if done && out.len() < out.capacity() => break,
                _ => {}
            }
            if out.len() == out.capacity() || out.len() == before {
                out.reserve(out.capacity().max(1 << 16));
            }
        }
        out
    });
    // The heading of a gzip file without a name or a time, and after the
    // bytes their checksum and length.
    let mut out = vec![0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff];
    for part in parts {
        out.extend(part);
    }
    let mut sum = flate2::Crc::new();
    sum.update(bytes);
    out.extend(sum.sum().to_le_bytes());
    out.extend((bytes.len() as u32).to_le_bytes());
    out
}

/// Writes a piece under a name that the caller made.
pub fn put(web: &Path, name: &str, content: &impl serde::Serialize) {
    std::fs::create_dir_all(web.join("packs")).ok();
    let bytes = gzip_fast(&serde_json::to_vec(content).unwrap(), 3);
    place(web, name, &bytes);
}

/// Writes a piece under a name made from its content, if it is not there
/// yet, and returns the name.
pub fn piece(web: &Path, kind: &str, content: &Value) -> String {
    let bytes = gzip_fast(&serde_json::to_vec(content).unwrap(), 3);
    let name = piece_name(&key(&[kind.as_bytes(), &bytes]));
    if !renew(&web.join(&name)) {
        place(web, &name, &bytes);
    }
    name
}

/// Writes the record of the city and returns its name.
pub fn record(web: &Path, city: &City) -> String {
    // The long lists are turned into JSON by many threads and put in before
    // the bracket that closes the record.
    let mut bytes = serde_json::to_vec(city).unwrap();
    assert_eq!(bytes.pop(), Some(b'}'));
    // The files come first, since the page may stop reading after them.
    let lists = [
        (
            "files",
            rows(&city.files, |files| serde_json::to_vec(files).unwrap()),
        ),
        ("references", lines(city.references, &city.numbers)),
        ("inheritance", lines(city.inheritance, &city.numbers)),
        ("new", lines(city.new, &city.numbers)),
    ];
    bytes.reserve(lists.iter().map(|(_, list)| list.len() + 16).sum());
    for (name, list) in lists {
        bytes.extend(format!(",\"{name}\":[").bytes());
        bytes.extend(list);
        bytes.push(b']');
    }
    bytes.push(b'}');
    // Its name too is made by many threads: from the keys of its parts.
    let parts: Vec<&[u8]> = bytes.chunks(1 << 20).collect();
    let keys = crate::workers::each(parts.len(), |at| key(&[parts[at]]));
    let mut named: Vec<&[u8]> = vec![b"city"];
    named.extend(keys.iter().map(|key| key.as_slice()));
    let name = piece_name(&key(&named));
    if !renew(&web.join(&name)) {
        place(web, &name, &gzip_fast(&bytes, 3));
    }
    name
}

/// Lines as one row of numbers, which takes the page a quarter of the memory of
/// a list for each line and each place. A line is the numbers of its two
/// ends, at how many places it is drawn, and the numbers of each place.
fn lines<S: AsRef<[u32]> + Sync>(list: &[Line<S>], numbers: &HashMap<&str, u32>) -> Vec<u8> {
    rows(list, |share| {
        let mut row = Vec::new();
        for (from, to, sites) in share {
            row.extend([numbers[from], numbers[to], sites.len() as u32]);
            row.extend(sites.iter().flat_map(AsRef::as_ref));
        }
        serde_json::to_vec(&row).unwrap()
    })
}

/// A list as JSON, without the brackets around it. `json` writes a share of it,
/// with them.
fn rows<T: Sync>(list: &[T], json: impl Fn(&[T]) -> Vec<u8> + Sync) -> Vec<u8> {
    let shares: Vec<&[T]> = list.chunks(1024).collect();
    let written = crate::workers::each(shares.len(), |at| json(shares[at]));
    let mut all = Vec::with_capacity(written.iter().map(Vec::len).sum());
    for share in written {
        if !all.is_empty() {
            all.push(b',');
        }
        all.extend(&share[1..share.len() - 1]);
    }
    all
}

/// The right to change the files about all cities, `manifest.json` and
/// `.places.json`, for as long as it is held.
pub struct Lock(PathBuf);
impl Drop for Lock {
    fn drop(&mut self) {
        std::fs::remove_file(&self.0).ok();
    }
}
/// Waits for the lock and takes it. Without it, two runs that each read the
/// list and wrote it back would lose one of their cities. A run may have
/// died with the lock, so an old one is removed, and after two seconds of
/// waiting the work goes on without it.
pub fn lock(web: &Path) -> Lock {
    let lock = web.join(".manifest.lock");
    for _ in 0..400 {
        if std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
            .is_ok()
        {
            break;
        }
        if age(std::fs::metadata(&lock)).is_some_and(|age| age.as_secs() >= 5) {
            std::fs::remove_file(&lock).ok();
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    Lock(lock)
}

/// How long ago a file was written, if there is such a file.
pub fn age(meta: std::io::Result<std::fs::Metadata>) -> Option<Duration> {
    meta.ok()?.modified().ok()?.elapsed().ok()
}

/// The file with the list of the cities.
const MANIFEST: &str = "manifest.json";

/// The cities that the page offers, or nothing where there is no list.
fn listed(web: &Path) -> Option<Vec<Value>> {
    let bytes = std::fs::read(web.join(MANIFEST)).ok()?;
    let mut list: Value = serde_json::from_slice(&bytes).ok()?;
    match list["cities"].take() {
        Value::Array(cities) => Some(cities),
        _ => None,
    }
}

/// The pieces of a city on the list.
fn pieces(city: &Value) -> impl Iterator<Item = &str> {
    let packs = city["packs"].as_array().into_iter().flatten();
    let all = packs.chain([&city["main"], &city["timeline"]]);
    all.filter_map(Value::as_str)
}

/// Puts the city on the list of cities the page offers, in the place of
/// the one of its name or after the others, and clears away the pieces that
/// no city on the list needs any longer. The caller holds the `lock`.
pub fn list(
    web: &Path,
    name: &str,
    revision: Option<&str>,
    main: &str,
    packs: &[String],
    timeline: Option<&str>,
) {
    let mut cities = listed(web).unwrap_or_default();
    let mut city = json!({"name": name, "main": main, "packs": packs});
    if let Some(revision) = revision {
        city["revision"] = json!(revision);
    }
    // The city as it was at the commits before this one, if they were made.
    if let Some(timeline) = timeline {
        city["timeline"] = json!(timeline);
    }
    match cities.iter_mut().find(|city| city["name"] == name) {
        Some(known) => {
            // A page may still show the city as it was, so its pieces count as
            // old only from now on.
            for piece in pieces(known) {
                renew(&web.join(piece));
            }
            *known = city;
        }
        None => cities.push(city),
    }
    let list = serde_json::to_vec(&json!({"cities": cities})).unwrap();
    place(web, MANIFEST, &list);
    sweep(web, &cities);
}

/// Says whether a piece is there, and makes it count as written now, so that
/// no other run sweeps it away before the city that needs it is listed.
pub fn renew(piece: &Path) -> bool {
    // Windows changes the time only of a file that may be written.
    let Ok(file) = std::fs::File::options().write(true).open(piece) else {
        return false;
    };
    file.set_modified(std::time::SystemTime::now()).ok();
    true
}

/// Clears away the old pieces that no city on the list needs. These are cities
/// of single commits that someone looked at a while ago.
pub fn tidy(web: &Path) {
    // Without the list nobody can tell what is needed, and nothing goes.
    if let Some(cities) = listed(web) {
        sweep(web, &cities);
    }
}

/// How long a piece stays that no city on the list needs. A page may be left
/// open over a weekend, and it reads the source of a file, or the past, only
/// when someone wants to see it.
const STAY: Duration = Duration::from_secs(3 * 24 * 3600);

/// Removes the pieces that none of the cities lists and that nobody has asked
/// for in a while.
fn sweep(web: &Path, cities: &[Value]) {
    let live: std::collections::HashSet<&str> = cities.iter().flat_map(pieces).collect();
    let Ok(entries) = std::fs::read_dir(web.join("packs")) else {
        return;
    };
    for entry in entries.flatten() {
        // Only files that were written here, which have such names. A run that
        // was killed may have left one with a number before the name (`replace`).
        let file = entry.file_name();
        let file = file.to_string_lossy();
        let key = file.strip_suffix(".bin").unwrap_or("").rsplit('-').next();
        if !key.is_some_and(|key| key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit())) {
            continue;
        }
        let name = format!("packs/{file}");
        let stale = age(entry.metadata()).is_some_and(|age| age > STAY);
        if stale && !live.contains(name.as_str()) {
            std::fs::remove_file(entry.path()).ok();
        }
    }
}

#[test]
fn packed_by_many_as_by_one() {
    use std::io::Read;
    let mut state = 7u32;
    // Text that packs, long enough for several stretches, and none at all.
    let text: Vec<u8> = (0..3_300_000)
        .map(|i| {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            b"call site [12,3,\"if\"] "[(i + (state >> 28) as usize) % 22]
        })
        .collect();
    for bytes in [&text[..], &text[..1 << 20], b"{}", b""] {
        let packed = gzip_fast(bytes, 3);
        let mut back = Vec::new();
        flate2::read::GzDecoder::new(&packed[..])
            .read_to_end(&mut back)
            .unwrap();
        assert!(back == bytes);
        assert!(packed.len() < bytes.len() * 3 / 4 + 64);
    }
}

#[test]
fn a_change_stays_in_its_group() {
    let hash = |path: &str| u64::from_le_bytes(key(&[path.as_bytes()])[..8].try_into().unwrap());
    let paths: Vec<String> = (0..4000).map(|i| format!("src/{:04}/mod.rs", i)).collect();
    let mut files: Vec<(u64, usize)> = paths.iter().map(|p| (hash(p), 1000)).collect();
    let before = cuts(&files, 32, 512 << 10);
    assert!(before.len() > 60 && before.len() < 250, "{}", before.len());
    assert!(before.iter().all(|g| !g.is_empty()));
    assert_eq!(before.iter().map(|g| g.len()).sum::<usize>(), 4000);
    // A file that grows moves no boundary but, at most, its own group's.
    files[2000].1 = 30_000;
    assert_eq!(cuts(&files, 32, 512 << 10), before);
    // A file that goes shifts the groups after it by one and changes none.
    files.remove(2000);
    let after = cuts(&files, 32, 512 << 10);
    let same = after
        .iter()
        .filter(|g| before.contains(g) || before.contains(&(g.start + 1..g.end + 1)))
        .count();
    assert!(after.len() - same <= 2, "{} of {}", same, after.len());
    // No group is larger than the limit unless one file is.
    files[10].1 = 600 << 10;
    for group in cuts(&files, 32, 512 << 10) {
        let size: usize = files[group.clone()].iter().map(|f| f.1).sum();
        assert!(size <= 512 << 10 || group.len() == 1);
    }
}

#[test]
fn files_with_the_same_text_share_a_piece() {
    let web = std::env::temp_dir().join(format!("agmt-twins-{}", std::process::id()));
    let twin = |path| Member {
        path,
        oid: "same",
        bytes: 600 << 10,
        shown: 1,
    };
    let groups = groups(&["a.rs", "b.rs", "c.rs", "d.rs"].map(twin), "");
    assert_eq!(groups.texts.len(), 4);
    assert_eq!(lacking(&web, &groups).len(), 1 + groups.facts.len());
}

#[test]
fn only_old_pieces_that_no_city_lists_are_cleared_away() {
    let web = std::env::temp_dir().join(format!("agmt-sweep-{}", std::process::id()));
    std::fs::create_dir_all(web.join("packs")).unwrap();
    let piece = |letter: &str| format!("packs/{}.bin", letter.repeat(32));
    let [main, pack, timeline, old, young] = ["a", "b", "c", "d", "e"].map(piece);
    // Left by a run that was killed while it wrote a piece.
    let half = format!("packs/.12-{}.bin", "f".repeat(32));
    let other = "packs/notes.bin".to_owned();
    for name in [&main, &pack, &timeline, &old, &young, &half, &other] {
        let minute = Duration::from_secs(60);
        let age = if *name == young {
            STAY - minute
        } else {
            STAY + minute
        };
        let written = std::time::SystemTime::now() - age;
        let file = std::fs::File::create(web.join(name)).unwrap();
        file.set_modified(written).unwrap();
    }
    // Without a list nobody can tell what is needed.
    tidy(&web);
    assert!(web.join(&old).exists());
    let packs = [pack.clone()];
    list(&web, "town", None, &main, &packs, Some(&timeline));
    for name in [&main, &pack, &timeline, &young, &other] {
        assert!(web.join(name).exists(), "{name}");
    }
    assert!(!web.join(&old).exists() && !web.join(&half).exists());
    // A page may still show the city that another takes the place of.
    list(&web, "town", None, &young, &[], None);
    for name in [&main, &pack, &timeline] {
        assert!(web.join(name).exists(), "{name}");
    }
    std::fs::remove_dir_all(&web).ok();
}

#[test]
fn the_lock_is_held_by_one_at_a_time() {
    let web = std::env::temp_dir().join(format!("agmt-lock-{}", std::process::id()));
    std::fs::create_dir_all(&web).unwrap();
    let holders = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for _ in 0..40 {
                    let _lock = lock(&web);
                    let before = holders.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    assert_eq!(before, 0);
                    std::thread::yield_now();
                    holders.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                }
            });
        }
    });
    std::fs::remove_dir_all(&web).ok();
}

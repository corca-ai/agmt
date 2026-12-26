//! What was made of each source file, kept on disk from one run to the next.
//!
//! Two things are kept of every source file, under a key made from its path
//! and content (`shelf::key`): what is needed to link it to the others, and
//! what is shown of it, which is read only when it has to be written out again.
//!
//! `Kept` stores both as the bytes it is given and does not look into them.
//! Its users pack them with `squeeze` before and unpack them with `swell`
//! after.
//!
//! A run writes what it made as new files, called segments, and never changes
//! a segment that is there. So two runs at the same time do each other no
//! harm, and a run that is stopped leaves nothing half done. When there are
//! many segments, the small ones are written together as one. When they
//! hold too much, the oldest go, except for what this run used of them.
//! Segments of another build of this program go at once.

use crate::quick::{HashMap, HashSet};
use crate::store::age;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// Where everything goes that this program keeps. As the rules for
/// `XDG_CACHE_HOME` demand, only a whole path is taken from it. Any other would
/// lead into the repository, where an analysis runs.
pub fn caches() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|base| base.is_absolute())
        .or_else(|| Some(std::env::home_dir()?.join(".cache")))?;
    Some(base.join("agmt"))
}
/// Where what is kept of the repository in the current folder goes. It is
/// named from the folder that Git keeps the repository in, which all of its
/// work trees share.
pub fn folder() -> Option<PathBuf> {
    static FOLDER: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    let find = || {
        let dir = crate::git::quiet(&["rev-parse", "--git-common-dir"])?;
        let dir = std::fs::canonicalize(dir.trim_end_matches('\n')).ok()?;
        Some(folder_of(&caches()?, &dir.to_string_lossy()))
    };
    FOLDER.get_or_init(find).clone()
}

/// The file that is written whenever a run uses the folder of a repository.
/// It holds the path of the repository, for people who look into the cache.
const USED: &str = "used";

/// The folder of one repository, marked as used now. When it is used for the
/// first time, those of others that nobody has used for a month are removed.
/// Most of these repositories are gone. A run that begins to use such a folder
/// at this moment only has to make again what it does not find.
fn folder_of(caches: &Path, repo: &str) -> PathBuf {
    let mut hash = 0xcbf29ce484222325u64;
    for b in repo.bytes() {
        hash = (hash ^ u64::from(b)).wrapping_mul(0x100000001b3);
    }
    let folder = caches.join(format!("{hash:016x}"));
    let known = folder.join(USED).exists();
    std::fs::create_dir_all(&folder).ok();
    std::fs::write(folder.join(USED), repo).ok();
    if !known {
        for other in std::fs::read_dir(caches).into_iter().flatten().flatten() {
            // Beside these folders are those of the cities and of the clones.
            let name = other.file_name();
            let name = name.to_string_lossy();
            let is_ours = name.len() == 16 && name.bytes().all(|b| b.is_ascii_hexdigit());
            // A folder that an old build left may have no mark.
            let mark = Some(other.path().join(USED)).filter(|mark| mark.exists());
            if is_ours && is_old(&mark.unwrap_or(other.path())) {
                std::fs::remove_dir_all(other.path()).ok();
            }
        }
    }
    folder
}

/// Whether a file that is written at every use was last written more than a
/// month ago. What it belongs to is then removed.
pub fn is_old(mark: &Path) -> bool {
    const MONTH: u64 = 30 * 24 * 3600;
    age(std::fs::metadata(mark)).is_some_and(|age| age.as_secs() > MONTH)
}

/// Fills `into` with the bytes that begin at this place of the file. The
/// place is given with every call and not kept in the file, since several
/// threads read the same file at the same time.
#[cfg(unix)]
fn read_at(file: &File, into: &mut [u8], at: u64) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::read_exact_at(file, into, at)
}
#[cfg(windows)]
fn read_at(file: &File, mut into: &mut [u8], mut at: u64) -> std::io::Result<()> {
    while !into.is_empty() {
        let read = std::os::windows::fs::FileExt::seek_read(file, into, at)?;
        if read == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        into = &mut into[read..];
        at += read as u64;
    }
    Ok(())
}

pub type Key = [u8; 16];

/// A name for these parts in this order. The length of each part goes into
/// it, so that the same bytes cut in other places get another name.
pub fn key(parts: &[&[u8]]) -> Key {
    let mut hashes = [0xcbf29ce484222325u64, 0x84222325cbf29ce4];
    let mut feed = |byte: u8| {
        for hash in &mut hashes {
            *hash = (*hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
        }
        // Both hashes take the same steps, so without this the second would
        // tell nothing that the first does not.
        hashes[1] = hashes[1].rotate_left(29) ^ hashes[0];
    };
    for part in parts {
        for byte in (part.len() as u64).to_le_bytes() {
            feed(byte);
        }
        for &byte in *part {
            feed(byte);
        }
    }
    let mut key = [0; 16];
    key[..8].copy_from_slice(&hashes[0].to_le_bytes());
    key[8..].copy_from_slice(&hashes[1].to_le_bytes());
    key
}
pub fn hex(key: &Key) -> String {
    key.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Packs what is to be kept. It is text and shrinks to about a quarter.
/// Unpacking that takes less time than reading four times as much.
pub fn squeeze(bytes: &[u8]) -> Vec<u8> {
    let mut out = flate2::write::DeflateEncoder::new(
        Vec::with_capacity(bytes.len() / 3 + 16),
        flate2::Compression::new(1),
    );
    out.write_all(bytes).unwrap();
    out.finish().unwrap()
}
/// Unpacks what `squeeze` made. Nothing for any other bytes.
pub fn swell(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(bytes.len() * 4);
    flate2::read::DeflateDecoder::new(bytes)
        .read_to_end(&mut out)
        .ok()?;
    Some(out)
}

/// What a segment begins with. The number goes up when the format changes.
/// The build is named because another could find other things in a file.
/// After it come the number of entries, the key and the two lengths of each
/// entry, and then what links and what is shown of one entry after another.
const KEPT: &[u8] = concat!("agmt facts 3 ", env!("AGMT_BUILD"), "\n").as_bytes();
/// How many bytes may be kept, at the least, before the oldest go.
const MOST: u64 = 512 << 20;
/// How many segments there may be before the small ones are made one.
const MANY: usize = 16;
/// How many bytes wait in memory before they are written as a segment. The
/// past of a large repository makes several times as much.
const PART: usize = 64 << 20;

struct Segment {
    path: PathBuf,
    file: File,
    size: u64,
}
/// Where an entry is: what links it, and after that what is shown of it.
#[derive(Clone, Copy)]
struct Place {
    segment: usize,
    /// Where it starts in the file of the segment.
    start: u64,
    /// The two lengths.
    link: usize,
    show: usize,
}
/// What links each file and what is shown of it.
type Entries = HashMap<Key, (Vec<u8>, Vec<u8>)>;

#[derive(Default)]
pub struct Kept {
    dir: Option<PathBuf>,
    /// From the oldest to the newest.
    segments: Vec<Segment>,
    places: HashMap<Key, Place>,
    /// What this run made and has not written yet, and its size.
    fresh: Entries,
    waiting: usize,
}

/// Writes a new segment and returns where it is, if that succeeded.
fn write(dir: &Path, entries: &Entries) -> Option<PathBuf> {
    // Sorted by their names, the segments are in the order of their age.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let name = format!("facts-{stamp:x}-{}", std::process::id());
    let (fresh, path) = (dir.join(format!(".{name}")), dir.join(&name));
    let done = (|| {
        std::fs::create_dir_all(dir)?;
        let mut out = std::io::BufWriter::with_capacity(1 << 20, File::create(&fresh)?);
        out.write_all(KEPT)?;
        out.write_all(&(entries.len() as u32).to_le_bytes())?;
        for (key, (link, show)) in entries {
            out.write_all(key)?;
            out.write_all(&(link.len() as u32).to_le_bytes())?;
            out.write_all(&(show.len() as u32).to_le_bytes())?;
        }
        for (link, show) in entries.values() {
            out.write_all(link)?;
            out.write_all(show)?;
        }
        out.flush()?;
        std::fs::rename(&fresh, &path)
    })();
    if done.is_err() {
        std::fs::remove_file(&fresh).ok();
    }
    done.is_ok().then_some(path)
}

impl Kept {
    pub fn open(dir: Option<PathBuf>) -> Kept {
        let mut kept = Kept {
            dir,
            ..Kept::default()
        };
        let mut paths: Vec<PathBuf> = kept
            .dir
            .as_ref()
            .and_then(|dir| std::fs::read_dir(dir).ok())
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| {
                // A segment that is being written begins with a dot (`write`).
                // After an hour, the run that began it was killed.
                let name = entry.file_name();
                let name = name.to_string_lossy();
                let left = || age(entry.metadata()).is_some_and(|age| age.as_secs() > 3600);
                name.starts_with("facts-") || name.starts_with(".facts-") && left()
            })
            .map(|entry| entry.path())
            .collect();
        paths.sort();
        for path in paths {
            // What is cut short, in an old format or written by another build is of
            // no use. It goes before anything is written, since on a full disk
            // nothing can be written until it is gone.
            if kept.read(&path).is_none() {
                std::fs::remove_file(path).ok();
            }
        }
        kept
    }
    /// Reads where everything is in a segment and adds it as the newest.
    fn read(&mut self, path: &Path) -> Option<()> {
        let mut file = File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        let mut head = [0; KEPT.len() + 4];
        file.read_exact(&mut head).ok()?;
        let count = u32::from_le_bytes(head.strip_prefix(KEPT)?.try_into().ok()?) as usize;
        let mut index = vec![0; count.checked_mul(24)?];
        file.read_exact(&mut index).ok()?;
        let mut start = (head.len() + index.len()) as u64;
        let mut places = Vec::with_capacity(count);
        for row in index.as_chunks::<24>().0 {
            let length = |at| u32::from_le_bytes(row[at..at + 4].try_into().unwrap()) as usize;
            let place = Place {
                segment: self.segments.len(),
                start,
                link: length(16),
                show: length(20),
            };
            places.push((row[..16].try_into().unwrap(), place));
            start += (place.link + place.show) as u64;
        }
        // A segment that was cut short is not read at all.
        if start != size {
            return None;
        }
        self.places.extend(places);
        let path = path.to_owned();
        self.segments.push(Segment { path, file, size });
        Some(())
    }
    /// The bytes of a segment that begin at `start`.
    fn bytes(&self, segment: usize, start: u64, length: usize) -> Option<Vec<u8>> {
        let mut bytes = vec![0; length];
        read_at(&self.segments[segment].file, &mut bytes, start).ok()?;
        Some(bytes)
    }
    /// What links a file to the others, if this run or an earlier one made it.
    pub fn link(&self, key: &Key) -> Option<Vec<u8>> {
        if let Some((link, _)) = self.fresh.get(key) {
            return Some(link.clone());
        }
        let place = self.places.get(key)?;
        self.bytes(place.segment, place.start, place.link)
    }
    /// What is shown of a file.
    fn show(&self, key: &Key) -> Option<Vec<u8>> {
        if let Some((_, show)) = self.fresh.get(key) {
            return Some(show.clone());
        }
        let place = self.places.get(key)?;
        let start = place.start + place.link as u64;
        self.bytes(place.segment, start, place.show)
    }
    /// The same unpacked, for a file that this run needs and so must have. If
    /// the disk has spoilt it, all segments are removed and the program ends,
    /// since every later run would come to the same place.
    pub fn shown(&self, key: &Key) -> Vec<u8> {
        self.show(key)
            .and_then(|show| swell(&show))
            .unwrap_or_else(|| {
                for segment in &self.segments {
                    std::fs::remove_file(&segment.path).ok();
                }
                eprintln!("What was kept of this repository is damaged and was removed. Please run agmt again.");
                std::process::exit(1)
            })
    }
    /// The size of what is shown of a file, as it is kept.
    pub fn shown_size(&self, key: &Key) -> usize {
        match self.fresh.get(key) {
            Some((_, show)) => show.len(),
            None => self.places.get(key).map_or(0, |place| place.show),
        }
    }
    pub fn add(&mut self, key: Key, link: Vec<u8>, show: Vec<u8>) {
        self.waiting += link.len() + show.len();
        self.fresh.insert(key, (link, show));
        if self.waiting >= PART {
            self.flush();
        }
    }
    /// Writes what waits as a segment and says whether that succeeded. If not,
    /// it stays in memory for this run.
    fn flush(&mut self) -> bool {
        self.waiting = 0;
        if self.fresh.is_empty() {
            return true;
        }
        let path = self.dir.as_ref().and_then(|dir| write(dir, &self.fresh));
        let done = path.and_then(|path| self.read(&path)).is_some();
        if done {
            self.fresh = Entries::default();
        }
        done
    }
    /// Writes the rest of what this run made. `used` are the keys that this
    /// run needed. What other runs made stays, for the commits they looked at,
    /// until it is several times what one commit needs. Then the oldest goes.
    pub fn save(&mut self, used: &HashSet<Key>) {
        let size = |link: usize, show: usize| (24 + link + show) as u64;
        let fresh = self.fresh.values().map(|(l, s)| size(l.len(), s.len()));
        let fresh: u64 = fresh.sum();
        let kept: u64 = self.segments.iter().map(|segment| segment.size).sum();
        let of_used = self.places.iter().filter(|(key, _)| used.contains(*key));
        let live = fresh + of_used.map(|(_, p)| size(p.link, p.show)).sum::<u64>();
        let most = (4 * live).max(MOST);
        // The segments to remove. If too much is kept these are the oldest,
        // and only what this run used is taken over from them. Or if there
        // are many segments these are the small ones, and all that is in
        // them is taken over.
        let mut gone = vec![false; self.segments.len()];
        let mut take_all = true;
        if kept + fresh > most {
            take_all = false;
            let mut left = kept + fresh;
            for (at, segment) in self.segments.iter().enumerate() {
                if left <= most / 2 {
                    break;
                }
                gone[at] = true;
                left -= segment.size;
            }
        } else if self.segments.len() >= MANY {
            for (at, segment) in self.segments.iter().enumerate() {
                gone[at] = segment.size < kept / 8;
            }
        }
        let taken_over: Vec<_> = self
            .places
            .iter()
            .filter(|(key, place)| gone[place.segment] && (take_all || used.contains(*key)))
            .filter(|(key, _)| !self.fresh.contains_key(*key))
            .filter_map(|(key, _)| Some((*key, (self.link(key)?, self.show(key)?))))
            .collect();
        self.fresh.extend(taken_over);
        if self.flush() {
            let gone = self.segments.iter().zip(&gone).filter(|(_, gone)| **gone);
            for (segment, _) in gone {
                std::fs::remove_file(&segment.path).ok();
            }
        }
    }
}

#[test]
fn kept_and_found_again() {
    let dir = std::env::temp_dir().join(format!(
        "agmt-kept-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    std::fs::remove_dir_all(&dir).ok();
    let (a, b, c) = (key(&[b"a"]), key(&[b"b"]), key(&[b"a", b""]));
    assert_ne!(a, c);
    assert_ne!(key(&[b"ab", b"c"]), key(&[b"a", b"bc"]));
    let text = b"{\"outline\":[],\"nodes\":{}} ".repeat(40);
    assert!(squeeze(&text).len() < text.len() / 4);
    assert_eq!(swell(&squeeze(&text)).unwrap(), text);
    assert_eq!(swell(&squeeze(b"")).unwrap(), b"");
    assert!(swell(b"not squeezed").is_none());
    let mut kept = Kept::open(Some(dir.clone()));
    assert!(kept.link(&a).is_none());
    kept.add(a, b"link a".to_vec(), b"show a".to_vec());
    kept.add(b, b"link b".to_vec(), b"".to_vec());
    assert_eq!(kept.show(&a).unwrap(), b"show a");
    kept.save(&[a, b].into_iter().collect());
    // Another run finds them, and adds a segment of its own beside them.
    let mut kept = Kept::open(Some(dir.clone()));
    assert_eq!(kept.link(&a).unwrap(), b"link a");
    assert_eq!(kept.link(&b).unwrap(), b"link b");
    assert_eq!(kept.show(&a).unwrap(), b"show a");
    assert_eq!(kept.show(&b).unwrap(), b"");
    kept.add(c, b"link c".to_vec(), b"show c".to_vec());
    // What is written before the run ends is found by the same run, and is
    // not written twice.
    assert!(kept.flush() && kept.fresh.is_empty());
    assert_eq!(kept.link(&c).unwrap(), b"link c");
    assert_eq!(kept.show(&c).unwrap(), b"show c");
    kept.save(&[a, b, c].into_iter().collect());
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
    // A segment that was cut short is not read at all.
    let whole = std::fs::read_dir(&dir).unwrap().next().unwrap().unwrap();
    let bytes = std::fs::read(whole.path()).unwrap();
    std::fs::write(dir.join("facts-zz"), &bytes[..bytes.len() - 1]).unwrap();
    // Nor is one of another build.
    let mut other = bytes.clone();
    other[KEPT.len() - 2] ^= 1;
    std::fs::write(dir.join("facts-zy"), &other).unwrap();
    // Neither is one that a killed run left, but it is removed too.
    let left = dir.join(".facts-1");
    std::fs::write(&left, &bytes[..9]).unwrap();
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
    let file = File::options().write(true).open(&left).unwrap();
    file.set_modified(long_ago).unwrap();
    let mut kept = Kept::open(Some(dir.clone()));
    assert_eq!(kept.segments.len(), 2);
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
    assert_eq!(kept.show(&c).unwrap(), b"show c");
    // When there are many, the small ones are written as one and nothing is
    // lost, not even `b`, which this run did not use.
    for i in 0..MANY {
        std::fs::write(dir.join(format!("facts-y{i}")), &bytes).unwrap();
    }
    let mut many = Kept::open(Some(dir.clone()));
    assert_eq!(many.segments.len(), 2 + MANY);
    many.save(&[a, c].into_iter().collect());
    // Windows may keep a file in its folder for as long as it is open.
    drop((kept, many));
    kept = Kept::open(Some(dir.clone()));
    assert!(kept.segments.len() < MANY, "{}", kept.segments.len());
    assert_eq!(kept.link(&a).unwrap(), b"link a");
    assert_eq!(kept.link(&b).unwrap(), b"link b");
    assert_eq!(kept.show(&c).unwrap(), b"show c");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn what_is_kept_of_a_repository_goes_after_a_month_without_use() {
    let caches = std::env::temp_dir().join(format!("agmt-used-{}", std::process::id()));
    let folder = |repo| folder_of(&caches, repo);
    let [left, before, again] = ["left", "before", "again"].map(folder);
    let clones = caches.join("repositories");
    std::fs::create_dir_all(&clones).unwrap();
    // As an old build may have left it, without the mark.
    std::fs::remove_file(before.join(USED)).unwrap();
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(31 * 86400);
    for mark in [&left, &again].map(|folder| folder.join(USED)) {
        let mark = File::options().write(true).open(mark).unwrap();
        mark.set_modified(long_ago).unwrap();
    }
    // One that is known removes nothing, but counts as used.
    folder("again");
    assert!(left.exists());
    folder("new");
    assert!(!left.exists());
    assert!(before.exists() && again.exists() && clones.exists());
    std::fs::remove_dir_all(&caches).ok();
}

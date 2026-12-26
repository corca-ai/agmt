//! What is made of the files of a city, without reading any file twice:
//! taken from what an earlier run kept where the file is known, and made
//! now where it is not. `read` does this for a single city, and a `Shelf`
//! for the many cities of a past, which share most of their files.

use crate::link::{Link, facts_after};
use crate::quick::{HashMap, HashSet};
use crate::workers::{each, some};
use crate::{kept, source, town};
use std::sync::Arc;

/// Finds what links each file to the others. What had to be made for it is
/// added to `kept` and saved for the next run.
pub fn read(
    entries: Vec<source::Entry>,
    mut kept: kept::Kept,
) -> (Vec<source::Entry>, kept::Kept, Vec<Link>) {
    let (entries, links, keys, made) = find(entries, |key| kept.link(key));
    for (key, link, shown) in made {
        kept.add(key, link, shown);
    }
    kept.save(&keys.into_iter().collect());
    (entries, kept, links)
}

/// The name under which what is made of a file is kept. The path is part of
/// it, since the language and the keys of the functions follow from it.
pub fn key(entry: &source::Entry) -> kept::Key {
    kept::key(&[entry.path.as_bytes(), entry.oid.as_bytes()])
}
/// What was made of a file: its key, what links it and what is shown of it,
/// both squeezed.
type Made = (kept::Key, Vec<u8>, Vec<u8>);

/// Finds what links each file. `known` gives it for the files that were
/// read before, squeezed. Returns the files, their links, their keys, and
/// what had to be made now.
fn find(
    mut entries: Vec<source::Entry>,
    known: impl Fn(&kept::Key) -> Option<Vec<u8>> + Sync,
) -> (Vec<source::Entry>, Vec<Link>, Vec<kept::Key>, Vec<Made>) {
    let keys: Vec<kept::Key> = entries.iter().map(key).collect();
    let mut links: Vec<Option<Link>> = each(entries.len(), |i| {
        serde_json::from_slice(&kept::swell(&known(&keys[i])?)?).ok()
    });
    let unknown: Vec<usize> = (0..entries.len()).filter(|&i| links[i].is_none()).collect();
    source::load(&mut entries, unknown.iter().copied());
    // The versions of one file follow on each other. They are parsed in
    // chains, each version with the help of the one before it (`again.rs`).
    // The chains are kept short, so that the other threads do not have to
    // wait for a file with very many versions. The longest chain is begun
    // first, since all would wait for it if it was begun last.
    const CHAIN: usize = 8;
    let length = |chain: &[usize]| -> usize {
        let text = |&i: &usize| entries[i].text.as_ref().and_then(Option::as_ref);
        chain.iter().filter_map(text).map(String::len).sum()
    };
    let mut chains: Vec<&[usize]> = unknown
        .chunk_by(|&a, &b| entries[a].path == entries[b].path)
        .flat_map(|versions| versions.chunks(CHAIN))
        .collect();
    chains.sort_by_key(|chain| std::cmp::Reverse(length(chain)));
    let found = each(chains.len(), |at| {
        let chain = chains[at];
        let mut before = None;
        let read = |(version, &i): (usize, &usize)| {
            let entry = &entries[i];
            let text = entry.text.as_ref().and_then(Option::as_deref);
            let more = version + 1 < chain.len();
            let (link, shown) = facts_after(&entry.path, text, &mut before, more);
            let linked = kept::squeeze(&serde_json::to_vec(&link).unwrap());
            (i, link, linked, kept::squeeze(&shown))
        };
        chain.iter().enumerate().map(read).collect::<Vec<_>>()
    });
    let mut made = Vec::with_capacity(found.len());
    for (i, link, linked, shown) in found.into_iter().flatten() {
        // A file that Git does not have may be there the next time.
        if entries[i].text.is_some() {
            made.push((keys[i], linked, shown));
        }
        links[i] = Some(link);
    }
    (entries, links.into_iter().flatten().collect(), keys, made)
}

/// Files with what links each, and the key of each.
pub type Learnt = (Vec<(source::Entry, Link)>, Vec<kept::Key>);

/// What is known of the files of a past, shared by the threads that lay out
/// its cities.
pub struct Shelf {
    /// What earlier runs kept and this run adds, and how many bytes it added.
    kept: std::sync::RwLock<(kept::Kept, usize)>,
    held: std::sync::Mutex<Held>,
    /// Told whenever files were added to `held`.
    more: std::sync::Condvar,
}
#[derive(Default)]
struct Held {
    /// What links the files that are in a city now. All cities with the same
    /// file share this one copy.
    links: HashMap<kept::Key, Link>,
    /// The files that some thread is finding now. The cities of a past begin
    /// at the same time and have most of their files in common, so another
    /// thread that needs one of these waits for it.
    sought: HashSet<kept::Key>,
}
impl Shelf {
    /// How many bytes of what this run made are kept. A long past may make
    /// more. The rest is made again if it is needed again.
    const MOST: usize = 384 << 20;

    /// How many files are read at a time. The commits of one piece may
    /// change a large file a hundred times, and the texts of all these
    /// versions together would take too much memory.
    const TOGETHER: usize = 384;

    pub fn new(kept: kept::Kept) -> Shelf {
        Shelf {
            kept: (kept, 0).into(),
            held: Default::default(),
            more: Default::default(),
        }
    }

    /// Saves what this run made for the next one. `used` are the keys that
    /// the newest commits need.
    pub fn save(self, used: &HashSet<kept::Key>) {
        self.kept.into_inner().unwrap().0.save(used);
    }

    /// Finds what links each of these files.
    pub fn learn(&self, entries: Vec<source::Entry>) -> Learnt {
        let mut entries = entries.into_iter();
        let mut batches = Vec::new();
        while !entries.as_slice().is_empty() {
            let batch: Vec<_> = entries.by_ref().take(Self::TOGETHER).collect();
            batches.push(std::sync::Mutex::new(batch));
        }
        // A few batches are read at the same time, so that the others go on
        // while one waits for its longest file.
        let found = some(batches.len(), 3, |at| {
            self.learn_batch(std::mem::take(&mut *batches[at].lock().unwrap()))
        });
        let (found, keys): (Vec<_>, Vec<_>) = found.into_iter().unzip();
        (
            found.into_iter().flatten().collect(),
            keys.into_iter().flatten().collect(),
        )
    }

    /// Lets go of the files that are in no city any longer: those whose
    /// structure nothing but the shelf refers to.
    pub fn clear(&self) {
        let gone: Vec<(kept::Key, Link)> = {
            let mut held = self.held.lock().unwrap();
            held.links
                .extract_if(|_, link| Arc::strong_count(&link.structure) == 1)
                .collect()
        };
        // Only now, when the others can use the shelf again: it takes long.
        drop(gone);
    }

    fn learn_batch(&self, entries: Vec<source::Entry>) -> Learnt {
        let keys: Vec<kept::Key> = entries.iter().map(key).collect();
        let mut links: Vec<Option<Link>> = vec![None; keys.len()];
        let mut all: Vec<Option<source::Entry>> = entries.into_iter().map(Some).collect();
        loop {
            // Files that are held for a city are taken from there. Of the
            // others, those that no other thread is finding are found here.
            let mut held = self.held.lock().unwrap();
            let mut mine = Vec::new();
            for (i, link) in links.iter_mut().enumerate().filter(|(_, l)| l.is_none()) {
                *link = held.links.get(&keys[i]).cloned();
                if link.is_none() && held.sought.insert(keys[i]) {
                    mine.push(i);
                }
            }
            if !mine.is_empty() {
                drop(held);
                let asked = mine.iter().map(|&i| all[i].take().unwrap()).collect();
                let found = self.make(asked);
                let mut held = self.held.lock().unwrap();
                for (i, (entry, link)) in mine.into_iter().zip(found) {
                    held.sought.remove(&keys[i]);
                    held.links.insert(keys[i], link.clone());
                    (all[i], links[i]) = (Some(entry), Some(link));
                }
                self.more.notify_all();
            } else if links.iter().any(Option::is_none) {
                // Nothing is left to do here before another thread is done.
                drop(self.more.wait(held).unwrap());
            } else {
                break;
            }
        }
        let all = all.into_iter().flatten().zip(links.into_iter().flatten());
        (all.collect(), keys)
    }

    /// Finds files that no city holds, from what was made or kept before if
    /// they are there.
    fn make(&self, entries: Vec<source::Entry>) -> Vec<(source::Entry, Link)> {
        let known = |key: &kept::Key| self.kept.read().unwrap().0.link(key);
        let (entries, links, _, made) = find(entries, known);
        let mut shelf = self.kept.write().unwrap();
        let (kept, size) = &mut *shelf;
        for (key, link, shown) in made {
            if *size < Self::MOST {
                *size += link.len() + shown.len();
                kept.add(key, link, shown);
            }
        }
        drop(shelf);
        let asked = each(links.len(), |at| {
            town::Asked::of(&entries[at].path, &links[at])
        });
        let links = links.into_iter().zip(asked).map(|(mut link, asked)| {
            link.asked = Some(asked.into());
            link
        });
        // The texts are not needed any longer, and would fill the memory.
        let without_text = entries.into_iter().map(|entry| source::Entry {
            text: None,
            ..entry
        });
        without_text.zip(links).collect()
    }
}

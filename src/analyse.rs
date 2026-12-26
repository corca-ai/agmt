//! The city of a repository at one commit or in its work tree. `analyse`
//! goes the whole way for one city: it reads the files and the history,
//! links the files to each other and writes the result for the page.

use crate::git::git;
use crate::link::{Files, Function, Link, edges};
use crate::quick::HashMap;
use crate::shelf::{key, read};
use crate::{history, kept, modules, packages, references, source, store};
use serde_json::{Value, json};
use std::collections::BTreeMap as Map;

pub struct Options {
    /// The commit to read, or the work tree.
    pub commit: Option<String>,
    /// The name the city goes by.
    pub name: Option<String>,
    /// Write the whole city as one file here, and nothing into `web/`.
    pub json: Option<std::path::PathBuf>,
    /// Say how long each part took.
    pub times: bool,
    /// How many commits are written to be played, this one included.
    pub history: Option<usize>,
    /// Write the city and print where it is, without putting it on the list
    /// of cities. The server asks for this when someone stops at a commit.
    pub unlisted: bool,
    /// The time to count ages back from in a work tree, if it is not the
    /// present. The ages of a commit are counted back from its own time.
    pub now: Option<u64>,
}
/// What an analysis left in `web/`.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct Analysed {
    /// How many files, functions and pairs of functions with calls between
    /// them there are.
    pub counts: (usize, usize, usize),
    pub project: String,
    pub revision: Option<String>,
    /// The name of the piece with the record of the city.
    pub main: String,
    /// The names of the other pieces.
    pub packs: Vec<String>,
    /// About how many bytes of memory the city takes while it is linked.
    pub weight: usize,
    /// The path of every file and the name Git gives its content.
    pub files: Vec<(String, String)>,
    /// Whether Git does not track some of them.
    pub unseen: bool,
}

/// The name of this build of the program (`build.rs`). It goes into the name
/// of everything that another build could make differently.
pub const BUILD: &str = env!("AGMT_BUILD");

/// The present, in seconds.
pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

pub fn analyse(options: &Options, web: &std::path::Path) -> Analysed {
    let root = std::env::current_dir().unwrap();
    let start = std::time::Instant::now();
    let lap = |name: &str| {
        if options.times {
            eprintln!("{:>7.1} ms  {name}", start.elapsed().as_secs_f64() * 1e3);
        }
    };
    // A commit is shown as it was when it was made, so ages are counted back
    // from its own time.
    let commit = options.commit.as_deref().map(|name| {
        let spec = format!("{name}^{{commit}}");
        let shown = git(&["show", "-s", "--format=%H %ct", &spec]);
        // Git gives no time where the commit has none that it can read.
        let (hash, time) = shown
            .trim_end()
            .split_once(' ')
            .unwrap_or((shown.trim(), ""));
        (hash.to_owned(), time.parse::<u64>().unwrap_or(0))
    });
    let now = match &commit {
        Some((_, time)) => *time,
        None => options.now.unwrap_or_else(now),
    };
    let hash = commit.as_ref().map(|(hash, _)| hash.as_str());
    // The history is read beside all that does not need it, and is mostly the
    // last to be done: it waits for Git.
    let asked = hash.map(str::to_owned);
    let history = std::thread::spawn(move || history::read(asked.as_deref(), now));
    let (mut entries, mut links, kept) = std::thread::scope(|scope| {
        let kept = scope.spawn(|| kept::Kept::open(kept::folder().map(|dir| dir.join("facts"))));
        let entries = match hash {
            Some(hash) => source::commit(hash),
            None => source::work_tree(),
        };
        lap("files listed");
        let kept = kept.join().unwrap();
        lap("what is kept of them opened");
        let (entries, kept, links) = read(entries, kept);
        lap("files read");
        (entries, links, kept)
    });
    // `play` compares this list with the files it arrives at commit by commit, so
    // it also has those that cannot be read or only say how a package is called.
    let all: Vec<(String, String)> = entries
        .iter()
        .map(|entry| (entry.path.clone(), entry.oid.clone()))
        .collect();
    let unseen = entries.iter().any(|entry| entry.unseen);
    // The files are linked by what they call, what their classes extend and
    // what else they name.
    let mut structures = Files::default();
    (entries, links) = entries
        .into_iter()
        .zip(links)
        .filter_map(|(entry, link)| {
            if packages::folder(&entry.path).is_none() {
                return Some((entry, link));
            }
            structures.insert(entry.path, link.structure);
            None
        })
        .unzip();
    let mut functions = Vec::with_capacity(entries.len());
    for (entry, link) in entries.iter().zip(links.iter_mut()) {
        functions.push(std::mem::take(&mut link.calls));
        if !link.unavailable {
            structures.insert(entry.path.clone(), std::mem::take(&mut link.structure));
        }
    }
    let mut nodes: Vec<(&str, &Function)> = entries
        .iter()
        .zip(&functions)
        .flat_map(|(entry, own)| own.iter().map(|function| (entry.path.as_str(), function)))
        .collect();
    nodes.sort_by(|a, b| a.1.0.cmp(&b.1.0));
    let (inheritance, new) = std::thread::scope(|scope| {
        let inheritance = scope.spawn(|| modules::edges(&structures));
        let new = edges(&nodes, &structures);
        (inheritance.join().unwrap(), new)
    });
    let references = references::edges(&structures, &new, &inheritance);
    lap("linked");
    let project = options.name.clone().unwrap_or_else(|| {
        root.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("city")
            .to_owned()
    });
    // The code of a file outside every declaration is linked as a function that
    // has the name of the file, but nobody wrote it as one.
    let written = |(path, function): &&(&str, &Function)| {
        path.rsplit('/').next() != Some(function.1.as_str())
    };
    let counts = (
        entries.len(),
        nodes.iter().filter(written).count(),
        new.len(),
    );
    // What is made of a file takes about this many times the room of its
    // text.
    let weight = 20 * links.iter().map(|link| link.bytes).sum::<usize>();
    let read_history = || {
        let history = history.join().unwrap();
        lap("history read");
        if history::untold() {
            eprintln!(
                "Git could not read all of the repository, so some files or ages are missing."
            );
        }
        history
    };
    if let Some(path) = &options.json {
        let files = with_ages(&entries, &links, &read_history());
        let (files, nodes) = with_contents(files, &mut entries, &links, &kept);
        let mut data = json!({"project": project, "inheritance": inheritance, "references": references, "files": files, "nodes": nodes, "new": new});
        if let Some(hash) = hash {
            data["revision"] = json!(hash);
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).ok();
        }
        if let Err(error) = std::fs::write(path, serde_json::to_vec(&data).unwrap()) {
            eprintln!("{} could not be written: {error}", path.display());
            std::process::exit(1)
        }
        lap("written as one file");
        return Analysed {
            counts,
            project,
            revision: hash.map(str::to_owned),
            main: String::new(),
            packs: Vec::new(),
            weight,
            files: Vec::new(),
            unseen: false,
        };
    }
    // The city is written in pieces. The files that cannot be read are in
    // none of them. `live` are the places of the others in `entries`.
    let live: Vec<usize> = (0..entries.len())
        .filter(|&i| !links[i].unavailable)
        .collect();
    let keyed: Vec<kept::Key> = live.iter().map(|&i| key(&entries[i])).collect();
    let members: Vec<store::Member> = live
        .iter()
        .zip(&keyed)
        .map(|(&i, key)| store::Member {
            path: &entries[i].path,
            oid: &entries[i].oid,
            bytes: links[i].bytes,
            shown: kept.shown_size(key),
        })
        .collect();
    let groups = store::groups(&members, BUILD);
    // Only the texts of pieces that are not there yet are needed.
    let lacking = store::lacking(web, &groups);
    let unread = lacking
        .iter()
        .filter(|piece| piece.texts)
        .flat_map(|piece| piece.group.clone())
        .map(|at| live[at]);
    source::load(&mut entries, unread);
    store::write(
        web,
        &lacking,
        |at| serde_json::to_vec(&entries[live[at]].text.as_ref().and_then(Option::as_ref)).unwrap(),
        |at| kept.shown(&keyed[at]),
    );
    lap(&format!(
        "{} of {} pieces written",
        lacking.len(),
        groups.texts.len() + groups.facts.len()
    ));
    // The texts and what is shown of them are not needed any longer. In their
    // room the record is written.
    drop(kept);
    for entry in &mut entries {
        entry.text = None;
    }
    // The page numbers what is declared in the order in which it reads it: file
    // by file, and in each file the functions by their keys and then all that
    // has a key in the outline (`openCity`). What is in both has two numbers,
    // either of which will do.
    let mut numbers = HashMap::default();
    let declared = live.iter().flat_map(|&i| {
        let own = functions[i].iter().map(|function| function.0.as_str());
        let outline = &structures[&entries[i].path].declared;
        own.chain(outline.iter().filter_map(references::Declared::key))
    });
    for (number, key) in declared.enumerate() {
        numbers.insert(key, number as u32);
    }
    // In which piece the text of each file is, and where in it.
    let mut place = vec![(0, 0); entries.len()];
    for (chunk, (group, _)) in groups.texts.iter().enumerate() {
        for (slot, at) in group.clone().enumerate() {
            place[live[at]] = (chunk, slot);
        }
    }
    let history = read_history();
    let files: Vec<Value> = with_ages(&entries, &links, &history)
        .into_iter()
        .enumerate()
        .map(|(i, mut file)| {
            if !links[i].unavailable {
                file["lines"] = json!(links[i].lines);
                file["chunk"] = json!(place[i].0);
                file["slot"] = json!(place[i].1);
            }
            file
        })
        .collect();
    let main = store::record(
        web,
        &store::City {
            project: &project,
            revision: hash,
            files,
            chunks: groups.texts.iter().map(|(_, name)| name.as_str()).collect(),
            facts: groups
                .facts
                .iter()
                .map(|(group, name)| (name.as_str(), group.len()))
                .collect(),
            numbers,
            references: &references,
            inheritance: &inheritance,
            new: &new,
        },
    );
    lap("city written");
    // Freeing these takes a while in a large repository. The caller does not
    // have to wait for it, and the program may even end before it is done.
    drop((references, inheritance));
    std::thread::spawn(move || drop((structures, functions, history)));
    Analysed {
        counts,
        project,
        revision: hash.map(str::to_owned),
        main,
        packs: groups
            .texts
            .iter()
            .chain(&groups.facts)
            .map(|(_, name)| name.clone())
            .collect(),
        weight,
        files: all,
        unseen,
    }
}

/// The files as the page lists them, with what the history says of each.
fn with_ages(entries: &[source::Entry], links: &[Link], history: &history::History) -> Vec<Value> {
    entries
        .iter()
        .zip(links.iter())
        .map(|(entry, link)| {
            let path = entry.path.as_str();
            if link.unavailable {
                return json!({"path": path, "unavailable": true});
            }
            let mut file = json!({"path": path});
            let change = history.change(path, entry.unseen, link.lines);
            if let Some(c) = change {
                file["change"] = json!({"added": c.added, "deleted": c.deleted, "commits": c.commits, "local": c.local});
            }
            let dates = history.dates(path, change.is_some_and(|c| c.local));
            file["age"] = json!(dates.age);
            file["born"] = json!(dates.born);
            if let Some(first) = dates.first {
                file["first"] = json!(first);
            }
            file["commits"] = json!(dates.commits);
            file["lineAge"] = json!(history.middle(path, link.lines));
            file
        })
        .collect()
}

/// Adds to each file its text and its outline, and collects the functions of
/// all files by their keys. A city in one file has to contain all of this.
fn with_contents(
    files: Vec<Value>,
    entries: &mut [source::Entry],
    links: &[Link],
    kept: &kept::Kept,
) -> (Vec<Value>, Map<String, Value>) {
    source::load(entries, 0..entries.len());
    let mut nodes = Map::new();
    let files = files
        .into_iter()
        .enumerate()
        .map(|(i, mut file)| {
            if links[i].unavailable {
                return file;
            }
            let mut shown: Value = serde_json::from_slice(&kept.shown(&key(&entries[i]))).unwrap();
            let own: Vec<(String, Value)> = serde_json::from_value(shown["nodes"].take()).unwrap();
            nodes.extend(own);
            file["source"] = json!(entries[i].text.clone().flatten());
            file["outline"] = shown["outline"].take();
            file
        })
        .collect();
    (files, nodes)
}

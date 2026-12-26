//! What links the files of a city: what is kept of each file for that
//! (`Link`), all files together (`Files`), and the calls between their
//! functions (`edges`).

use crate::members::Receiver;
use crate::packages::{self, Manifest};
use crate::parse::{FileStructure, Functions, parse_after};
use crate::quick::{HashMap, HashSet};
use crate::workers::each;
use crate::{again, languages, modules, named, town};
use serde_json::json;
use std::collections::BTreeMap as Map;
use std::sync::Arc;

/// Where a call is made (`parse::call_site`). A past holds millions of these,
/// so they are kept in as few bytes as they need.
#[derive(Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Site([u32; 5]);

impl Site {
    pub fn new(site: &[usize; 5]) -> Site {
        Site(site.map(|n| n as u32))
    }
}
impl AsRef<[u32]> for Site {
    fn as_ref(&self) -> &[u32] {
        &self.0
    }
}

/// A call: the name that is called, where, and what it is called on.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Call(pub String, pub Site, pub Receiver);

/// A function of a file: its key, its name, what it is a member of, and
/// the calls in it. It is a member of a type, of `.` where that has no name, or
/// of nothing. `members::INNER` and `members::STATIC` stand there too.
pub type Function = (String, String, String, Vec<Call>);

/// The structure of every file, by its path. The structures are shared: when
/// a past is made, several cities are in memory at once, and a file that is
/// the same in all of them is held only once.
#[derive(Default)]
pub struct Files {
    all: Map<String, Arc<FileStructure>>,
    /// The files that declare something of each name, for the languages in
    /// which files know the types of others by name and not by an import.
    known: HashMap<String, std::collections::BTreeSet<String>>,
    /// The `src/lib.rs` of every crate of Rust, by the name of its folder.
    crates: HashMap<String, std::collections::BTreeSet<String>>,
    /// Every `package.json` by its folder, and the folders by the names of the
    /// packages. These files are not among the others, since nothing is in them
    /// that could be linked.
    manifests: HashMap<String, Arc<FileStructure>>,
    packages: HashMap<String, std::collections::BTreeSet<String>>,
}
impl Files {
    pub fn insert(&mut self, path: String, file: Arc<FileStructure>) {
        self.remove(&path);
        if let Some(folder) = packages::folder(&path) {
            let folders = self.packages.entry(file.manifest.name.clone()).or_default();
            folders.insert(folder.to_owned());
            self.manifests.insert(folder.to_owned(), file);
            return;
        }
        if named::by_name(languages::tongue(&path)) {
            for name in modules::shared(&file) {
                let paths = self.known.entry(name.clone()).or_default();
                paths.insert(path.clone());
            }
        }
        if let Some(folder) = modules::crate_folder(&path) {
            self.crates.entry(folder).or_default().insert(path.clone());
        }
        self.all.insert(path, file);
    }
    pub fn remove(&mut self, path: &str) -> Option<Arc<FileStructure>> {
        if let Some(folder) = packages::folder(path) {
            let file = self.manifests.remove(folder)?;
            if let Some(folders) = self.packages.get_mut(&file.manifest.name) {
                folders.remove(folder);
            }
            return Some(file);
        }
        let file = self.all.remove(path)?;
        if let Some(folder) = modules::crate_folder(path)
            && let Some(paths) = self.crates.get_mut(&folder)
        {
            paths.remove(path);
        }
        if named::by_name(languages::tongue(path)) {
            for name in modules::shared(&file) {
                if let Some(paths) = self.known.get_mut(name) {
                    paths.remove(path);
                    if paths.is_empty() {
                        self.known.remove(name);
                    }
                }
            }
        }
        Some(file)
    }
    /// The `src/lib.rs` in every folder of this name.
    pub fn crates(&self, folder: &str) -> impl Iterator<Item = &String> {
        self.crates.get(folder).into_iter().flatten()
    }
    /// The packages that a file is within, with their folders and the nearest first.
    pub fn around<'a>(&'a self, path: &'a str) -> impl Iterator<Item = (&'a str, &'a Manifest)> {
        let above = modules::above(path).into_iter();
        above.filter_map(|folder| Some((folder, &self.manifests.get(folder)?.manifest)))
    }
    /// The package that a module of TypeScript or JavaScript is in, by its name in
    /// the file at `path`, and the folder of the package. A name that several have
    /// says nothing, and one of the repository may still come from elsewhere: a
    /// package for a test may be called `typescript`.
    pub fn package<'a>(&'a self, path: &'a str, module: &str) -> Option<(&'a str, &'a Manifest)> {
        let name = packages::named(module)?;
        if name == "#" {
            return self.around(path).next();
        }
        let mut folders = self.packages.get(name)?.iter();
        let folder = folders.next().filter(|_| folders.next().is_none())?;
        let manifest = &self.manifests.get(folder)?.manifest;
        let mut around = self.around(path);
        let declined = around.find_map(|(_, around)| around.declines(manifest));
        (declined != Some(true)).then_some((folder, manifest))
    }
    /// The files that declare something of this name that others can use.
    pub fn declaring(&self, name: &str) -> impl Iterator<Item = (&String, &FileStructure)> {
        let paths = self.known.get(name).into_iter().flatten();
        paths.filter_map(|path| Some((path, &**self.all.get(path)?)))
    }
}
/// Reading works as on the map by path. Only `insert` and `remove` may change
/// it, since they keep all tables the same.
impl std::ops::Deref for Files {
    type Target = Map<String, Arc<FileStructure>>;
    fn deref(&self) -> &Self::Target {
        &self.all
    }
}
impl<const N: usize> From<[(String, Arc<FileStructure>); N]> for Files {
    fn from(all: [(String, Arc<FileStructure>); N]) -> Files {
        all.into_iter().collect()
    }
}
impl FromIterator<(String, Arc<FileStructure>)> for Files {
    fn from_iter<T: IntoIterator<Item = (String, Arc<FileStructure>)>>(all: T) -> Files {
        let mut files = Files::default();
        for (path, file) in all {
            files.insert(path, file);
        }
        files
    }
}

/// The two ends of a line, which are the keys of declarations, and the places
/// in the code that it stands for.
pub type Pair<S> = (String, String, Vec<S>);
/// The same with the keys as they stand in the files. A large repository has
/// millions of lines, and a copy of both keys for each would take gigabytes.
pub type Line<'a, S> = (&'a str, &'a str, Vec<S>);

/// Lines that hold their keys themselves, so that they outlive the files.
pub fn held<S>(lines: Vec<Line<S>>) -> Vec<Pair<S>> {
    let own = |(a, b, sites): Line<S>| (a.to_owned(), b.to_owned(), sites);
    lines.into_iter().map(own).collect()
}

/// A function by its name, where all of a city is linked at once.
pub struct Candidate<'f, 'a> {
    key: &'a String,
    file: &'f str,
    of: &'a str,
    tongue: Option<languages::Tongue>,
}
impl languages::Candidate for Candidate<'_, '_> {
    fn key(&self) -> &str {
        self.key
    }
    fn file(&self) -> &str {
        self.file
    }
    fn of(&self) -> &str {
        self.of
    }
    fn tongue(&self) -> Option<languages::Tongue> {
        self.tongue
    }
}

/// The calls between the functions of a city: each function with the file
/// it is in, in the order of their keys.
pub fn edges<'a>(nodes: &[(&str, &'a Function)], files: &Files) -> Vec<Line<'a, Site>> {
    let mut names = HashMap::<&str, Vec<Candidate>>::default();
    // The types that have members: the project's own.
    let mut owners = HashSet::<&str>::default();
    for (file, (key, name, of, _)) in nodes {
        names.entry(name).or_default().push(Candidate {
            key,
            file,
            of,
            tongue: languages::tongue(file),
        });
        owners.insert(of);
    }
    // Each thread takes a share of the functions, which are in the order of
    // their keys. A function that calls is in one share only, so the results
    // are in order too when they are joined.
    const SHARE: usize = 512;
    let shares = each(nodes.len().div_ceil(SHARE), |share| {
        let mut result = Vec::new();
        // The file of the function at hand and what it can see. The functions
        // of a file come one after another.
        let mut at = "";
        let mut reach = std::cell::OnceCell::new();
        let mut scope = std::cell::OnceCell::new();
        // What each kind of call in this file goes to, since a file may call
        // the same thing many times.
        let mut met = HashMap::<(&str, &Receiver), Option<&String>>::default();
        for &(file, (key, _, of, calls)) in nodes.iter().skip(share * SHARE).take(SHARE) {
            if at != file {
                at = file;
                reach = Default::default();
                scope = Default::default();
                met.clear();
            }
            let mut found = Map::<&String, Vec<Site>>::new();
            for Call(name, site, on) in calls {
                let target = *met.entry((name, on)).or_insert_with(|| {
                    languages::callee(
                        file,
                        name,
                        on,
                        names.get(name.as_str())?,
                        |ty| owners.contains(ty),
                        || reach.get_or_init(|| modules::Reach::new(files, file)),
                        |owner, field| {
                            let scope = scope.get_or_init(|| modules::Scope::new(files, file));
                            scope.field(owner, field)
                        },
                    )
                    .map(|found| found.key)
                });
                if let Some(target) = target
                    && (target != key || languages::recurs(file, on, of))
                {
                    // Most pairs have a single call, for which a list would make
                    // room for four.
                    let sites = found.entry(target);
                    let sites = sites.or_insert_with(|| Vec::with_capacity(1));
                    sites.push(site.clone())
                }
            }
            result.extend(
                found
                    .into_iter()
                    .map(|(target, sites)| (key.as_str(), target.as_str(), sites)),
            );
        }
        result
    });
    shares.into_iter().flatten().collect()
}

/// What is known of one file for linking it to the others. Of a file that
/// was read before, nothing else has to be loaded.
#[derive(Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct Link {
    /// The file is not text, or is minified or generated.
    pub unavailable: bool,
    /// How many lines it has. A newline at the end begins no further line.
    pub lines: usize,
    pub bytes: usize,
    /// Its functions, in the order of their keys.
    pub calls: Arc<Vec<Function>>,
    pub structure: Arc<FileStructure>,
    /// What it asks of the others. Only needed when a past is made.
    #[serde(skip)]
    pub asked: Option<Arc<town::Asked>>,
}

/// Reads a file. Returns what links it to the others, and what is shown of
/// it: its outline and its functions as JSON for the page.
#[cfg(test)]
pub fn facts(path: &str, text: Option<&str>) -> (Link, Vec<u8>) {
    facts_after(path, text, &mut None, false)
}
/// The same with the help of the version of the file `before` this one, if
/// it is known (`again.rs`). `more` says that other versions follow.
pub fn facts_after(
    path: &str,
    text: Option<&str>,
    before: &mut Option<again::Before>,
    more: bool,
) -> (Link, Vec<u8>) {
    let Some(text) = text.filter(|text| !languages::machined(text)) else {
        return (
            Link {
                unavailable: true,
                ..Link::default()
            },
            b"null".to_vec(),
        );
    };
    let mut drafts = Functions::new();
    let mut structure = parse_after(path, text, &mut drafts, before, more);
    let mut calls = Vec::with_capacity(drafts.len());
    // Each with its key, in a list. With one object for each file the page would
    // take up to twice as long to lay out a large city: a browser keeps what the
    // first name in an object leads to in one table for all small objects, and
    // thousands of names that are met only once fill it. From then on other
    // small objects, such as the corners of the map, are made in a slow form.
    let mut nodes = Vec::with_capacity(drafts.len());
    for (key, mut draft) in drafts {
        // The list was filled one by one and has room for more.
        draft.calls.shrink_to_fit();
        nodes.push(json!([key, draft.shown]));
        calls.push((key, draft.name, draft.of, draft.calls));
    }
    let outline = structure.finish();
    let shown = serde_json::to_vec(&json!({"outline": outline, "nodes": nodes})).unwrap();
    (
        Link {
            unavailable: false,
            lines: text.lines().count(),
            bytes: text.len(),
            calls: calls.into(),
            structure: structure.into(),
            asked: None,
        },
        shown,
    )
}

/// The calls between these functions, in a form that tests can compare.
#[cfg(test)]
pub fn linked(drafts: &Functions, files: &Files) -> Vec<(String, String, Vec<[usize; 5]>)> {
    let functions: Vec<(&str, Function)> = drafts
        .iter()
        .map(|(key, draft)| {
            let (name, of, calls) = (draft.name.clone(), draft.of.clone(), draft.calls.clone());
            let file = draft.shown["file"].as_str().unwrap();
            (file, (key.clone(), name, of, calls))
        })
        .collect();
    let nodes: Vec<(&str, &Function)> = functions.iter().map(|(f, n)| (*f, n)).collect();
    let site = |site: &Site| site.0.map(|n| n as usize);
    edges(&nodes, files)
        .into_iter()
        .map(|(a, b, sites)| (a.into(), b.into(), sites.iter().map(site).collect()))
        .collect()
}

/// The functions and the structures of some files, given by path and text.
#[cfg(test)]
pub fn parse_files(work: &[(&str, &str)]) -> (Functions, Files) {
    let mut structures = Files::default();
    let mut nodes = Functions::new();
    for (path, s) in work {
        structures.insert(
            path.to_string(),
            crate::parse::parse(path, s, &mut nodes).into(),
        );
    }
    (nodes, structures)
}

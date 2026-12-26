//! The dependencies between the files of a city, kept up to date from commit
//! to commit. When a commit changes a few files, only the lines that this can
//! have moved are found again. A line runs from one declaration to another
//! and is of one of three kinds.
//!
//! - A call goes to a function of its name, in whatever file that is. It is
//!   looked at again when the functions of that name are no longer the same.
//! - What a class extends is found through the imports of its file. It is
//!   looked at again when a file comes, goes or changes at a path where one
//!   of these imports may be found.
//! - The other names that a declaration uses are found in the same way. They
//!   leave out what is a call or an extended class already, so they are also
//!   looked at again when the calls of their own file changed.

use crate::link::{Call, Files, Function, Link, Pair, Site, held};
use crate::members::Receiver;
use crate::modules;
use crate::packages;
use crate::quick::{HashMap, HashSet};
use crate::references;
use crate::workers::first;
use std::cmp::Ordering;
use std::collections::BTreeMap as Map;
use std::sync::{Arc, OnceLock};

/// The paths of the files, and the names and paths that they ask for, are in
/// many of these tables and in the cities of many threads. They share one copy.
#[derive(Default)]
pub struct Town {
    structures: Files,
    /// The functions of each file.
    functions: HashMap<Arc<str>, Arc<Vec<Function>>>,
    /// The functions of each name, in the order of their keys.
    names: HashMap<String, Vec<Named>>,
    /// How many members each type has.
    owners: HashMap<String, usize>,
    /// The files that call something on a value of each type.
    receivers: HashMap<String, HashSet<Arc<str>>>,
    /// The files that call each name, and how each does.
    callers: HashMap<Arc<str>, HashMap<Arc<str>, Arc<Calling>>>,
    /// The files that look for a module at each path.
    seekers: HashMap<Arc<str>, HashSet<Arc<str>>>,
    /// The modules that files name by a package, by the name of the package. One
    /// stays here when no file names it any longer.
    packaged: HashMap<String, HashSet<String>>,
    /// What each file asks of the others.
    asked: HashMap<Arc<str>, Arc<Asked>>,
    /// What the calls of each file go to.
    wired: HashMap<Arc<str>, Wired>,
    /// What each file sees of the others, found when it is first needed.
    reaches: HashMap<Arc<str>, OnceLock<modules::Reach>>,
    /// The lines that begin in each file, by their kinds.
    calls: HashMap<Arc<str>, Vec<Pair<Site>>>,
    inheritance: HashMap<Arc<str>, Vec<Pair<[u32; 3]>>>,
    references: HashMap<Arc<str>, Vec<Pair<[u32; 3]>>>,
}

/// What a file asks of the others, each thing once and in order. It is the
/// same wherever the file is, so it is found once for all the cities that
/// have the file.
#[derive(Default)]
pub struct Asked {
    /// The names it calls, and how.
    names: Vec<(Arc<str>, Arc<Calling>)>,
    /// The types of the values that it calls something on.
    types: Vec<String>,
    /// The paths at which it looks for a module.
    places: Vec<Arc<str>>,
}

impl Asked {
    pub fn of(path: &str, link: &Link) -> Asked {
        let mut names = HashMap::<&str, Calling>::default();
        let mut types = Vec::new();
        let mut places = modules::sought(path, &link.structure);
        for call in link.calls.iter().flat_map(|function| &function.3) {
            names.entry(&call.0).or_default().note(call);
            types.extend_from_slice(call.2.types());
            if let Receiver::Field(owner, _) = &call.2 {
                places.push(modules::sign(owner));
            }
        }
        places.sort();
        places.dedup();
        types.sort();
        types.dedup();
        // Most names are called in one of these two ways only.
        let plain = [(true, false), (false, true)].map(|(bare, unknown)| {
            Arc::new(Calling {
                bare,
                unknown,
                ..Calling::default()
            })
        });
        let mut names: Vec<(Arc<str>, Arc<Calling>)> = names
            .into_iter()
            .map(|(name, mut calling)| {
                for types in [&mut calling.soft, &mut calling.strict] {
                    types.sort();
                    types.dedup();
                }
                let shared = plain.iter().find(|plain| ***plain == calling);
                (
                    name.into(),
                    shared.cloned().unwrap_or_else(|| calling.into()),
                )
            })
            .collect();
        names.sort_by(|a, b| a.0.cmp(&b.0));
        Asked {
            names,
            types,
            places: places.into_iter().map(Arc::from).collect(),
        }
    }
}

/// Goes along two sorted lists at once. Returns what is equal in both side by
/// side, and what is in one of them alone.
fn beside<'a, T>(
    old: &'a [T],
    new: &'a [T],
    order: impl Fn(&T, &T) -> Ordering,
) -> impl Iterator<Item = (Option<&'a T>, Option<&'a T>)> {
    let (mut old, mut new) = (old.iter().peekable(), new.iter().peekable());
    std::iter::from_fn(move || {
        let order = match (old.peek(), new.peek()) {
            (Some(a), Some(b)) => order(a, b),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => return None,
        };
        Some(match order {
            Ordering::Less => (old.next(), None),
            Ordering::Equal => (old.next(), new.next()),
            Ordering::Greater => (None, new.next()),
        })
    })
}

/// A file that comes, goes or changes: what it was and what it is.
struct Turn {
    path: Arc<str>,
    functions: [Arc<Vec<Function>>; 2],
    asked: [Arc<Asked>; 2],
}

/// Brings up to date which files call which names and use which types.
fn ask(
    turns: &[Turn],
    callers: &mut HashMap<Arc<str>, HashMap<Arc<str>, Arc<Calling>>>,
    receivers: &mut HashMap<String, HashSet<Arc<str>>>,
) {
    for Turn {
        path,
        asked: [old, new],
        ..
    } in turns
    {
        for (was, is) in beside(&old.names, &new.names, |a, b| a.0.cmp(&b.0)) {
            match (was, is) {
                (Some(was), Some(is)) if was.1 == is.1 => {}
                (_, Some((name, calling))) => {
                    let files = callers.entry(name.clone()).or_default();
                    files.insert(path.clone(), calling.clone());
                }
                (Some((name, _)), None) => {
                    if let Some(files) = callers.get_mut(name) {
                        files.remove(path);
                    }
                }
                (None, None) => {}
            }
        }
        for pair in beside(&old.types, &new.types, String::cmp) {
            match pair {
                (None, Some(ty)) => {
                    receivers
                        .entry(ty.clone())
                        .or_default()
                        .insert(path.clone());
                }
                (Some(ty), None) => {
                    if let Some(files) = receivers.get_mut(ty) {
                        files.remove(path);
                    }
                }
                _ => {}
            }
        }
    }
}

/// The functions that came or went: the name, the type it is a member of, and
/// the file.
type Renamed = HashSet<(String, String, Arc<str>)>;

/// Brings the functions of each name up to date. Returns those that came or
/// went, and the types that got their first member or lost their last.
fn name(
    turns: &[Turn],
    names: &mut HashMap<String, Vec<Named>>,
    owners: &mut HashMap<String, usize>,
) -> (Renamed, HashSet<String>) {
    let mut renamed = Renamed::default();
    let mut retyped = HashSet::<String>::default();
    let mut come = HashMap::<&String, Vec<Named>>::default();
    for Turn {
        path,
        functions: [old, new],
        ..
    } in turns
    {
        let tongue = crate::languages::tongue(path);
        for (was, is) in beside(old, new, |a, b| a.0.cmp(&b.0)) {
            if let (Some(was), Some(is)) = (was, is)
                && (&was.1, &was.2) == (&is.1, &is.2)
            {
                continue;
            }
            if let Some((key, name, of, _)) = was {
                if let Some(left) = owners.get_mut(of) {
                    *left -= 1;
                    if *left == 0 {
                        owners.remove(of);
                        retyped.insert(of.clone());
                    }
                }
                if let Some(keys) = names.get_mut(name) {
                    if let Ok(at) = keys.binary_search_by(|named| named.key.cmp(key)) {
                        keys.remove(at);
                    }
                    if keys.is_empty() {
                        names.remove(name);
                    }
                }
                renamed.insert((name.clone(), of.clone(), path.clone()));
            }
            if let Some((key, name, of, _)) = is {
                come.entry(name).or_default().push(Named {
                    key: key.clone(),
                    file: path.clone(),
                    of: of.clone(),
                    tongue,
                });
                if !of.is_empty() {
                    let count = owners.entry(of.clone()).or_default();
                    if *count == 0 {
                        retyped.insert(of.clone());
                    }
                    *count += 1;
                }
                renamed.insert((name.clone(), of.clone(), path.clone()));
            }
        }
    }
    for (name, come) in come {
        let keys = names.entry(name.clone()).or_default();
        // A few are put in one by one. For many it is quicker to sort the
        // list once.
        if come.len() > 8 {
            keys.extend(come);
            keys.sort_by(|a, b| a.key.cmp(&b.key));
            continue;
        }
        for named in come {
            let at = keys.partition_point(|known| known.key < named.key);
            keys.insert(at, named);
        }
    }
    (renamed, retyped)
}

/// A function as the calls to its name know it: the file it is in, what
/// it is a member of, and its language.
struct Named {
    key: String,
    file: Arc<str>,
    of: String,
    tongue: Option<crate::languages::Tongue>,
}

impl crate::languages::Candidate for Named {
    fn key(&self) -> &str {
        &self.key
    }
    fn file(&self) -> &str {
        &self.file
    }
    fn of(&self) -> &str {
        &self.of
    }
    fn tongue(&self) -> Option<crate::languages::Tongue> {
        self.tongue
    }
}

/// Where the calls of a file go. A file may call the same thing many times,
/// so what is called is found once for each kind of call.
#[derive(Default, Clone)]
struct Wired {
    /// The kinds of calls: the name, what it is called on, and the key of the
    /// function that is meant.
    kinds: Vec<(String, Receiver, Option<String>)>,
    /// The kind of every call of the file, in their order.
    each: Vec<u32>,
}

/// How one file calls one name. This says which functions of that name can
/// change where the calls go when they come or go.
#[derive(Default, PartialEq)]
struct Calling {
    /// It is called by the name alone, or on a member of a type that another file
    /// declares: any function of the name can.
    bare: bool,
    /// It is called on a value of unknown type: a member can, in a file that
    /// this one sees.
    unknown: bool,
    /// It is called on values of these types: members of the type can. If
    /// no such type has a member of the name, the call counts as one on a
    /// value of unknown type.
    soft: Vec<String>,
    /// The same without that exception.
    strict: Vec<String>,
}

impl Calling {
    fn note(&mut self, call: &Call) {
        match &call.2 {
            Receiver::Nothing
            | Receiver::Package(_)
            | Receiver::Module(_)
            | Receiver::Function(_)
            // The type of the member is not known here, so it may be any.
            | Receiver::Field(..) => self.bare = true,
            Receiver::Unknown => self.unknown = true,
            Receiver::Likely(ty) | Receiver::Within(ty) => self.soft.push(ty.clone()),
            Receiver::Type(_) | Receiver::Abroad(_) | Receiver::Bases(_) => {
                self.strict.extend_from_slice(call.2.types());
            }
            Receiver::Foreign => (),
        }
    }
}

/// The lines that a change removed and added, of each kind. A line whose
/// ends are the same as before is in neither list, or for inheritance in
/// both if it is drawn from another place in the code now.
#[derive(Default)]
pub struct Moved {
    pub calls: Lines,
    pub inheritance: Lines,
    pub references: Lines,
}
type Ends = (String, String);
/// Those that were removed and those that were added.
type Lines = (Vec<Ends>, Vec<Ends>);

/// Adds to `moved` the lines that are in only one of the two lists, and says
/// whether there are any. Both lists are sorted by the ends of the lines, and
/// have no two lines with the same ends.
fn apart<S>(old: Vec<Pair<S>>, new: &[Pair<S>], moved: &mut Lines) -> bool {
    let before = moved.0.len() + moved.1.len();
    let mut new = new.iter().peekable();
    let ends = |line: &Pair<S>| (line.0.clone(), line.1.clone());
    for line in old {
        while let Some(next) = new.next_if(|next| (&next.0, &next.1) < (&line.0, &line.1)) {
            moved.1.push(ends(next));
        }
        if new
            .next_if(|next| (&next.0, &next.1) == (&line.0, &line.1))
            .is_none()
        {
            moved.0.push((line.0, line.1));
        }
    }
    moved.1.extend(new.map(ends));
    moved.0.len() + moved.1.len() > before
}

/// The same for the lines of what classes extend, which are few and not
/// sorted.
fn apart_unsorted<S: PartialEq>(old: Vec<Pair<S>>, new: &[Pair<S>], moved: &mut Lines) {
    let mut left: Vec<&Pair<S>> = new.iter().collect();
    for line in old {
        match left.iter().position(|other| **other == line) {
            Some(at) => drop(left.remove(at)),
            None => moved.0.push((line.0, line.1)),
        }
    }
    let ends = |line: &Pair<S>| (line.0.clone(), line.1.clone());
    moved.1.extend(left.into_iter().map(ends));
}

/// The path of a C file without its extension.
fn stem(path: &str) -> Option<&str> {
    let c = crate::languages::tongue(path) == Some(crate::languages::Tongue::C);
    Some(path.rsplit_once('.').filter(|_| c)?.0)
}

/// Lines as sorted text, to be compared with others.
fn sorted<L: serde::Serialize>(lines: impl IntoIterator<Item = L>) -> Vec<String> {
    let text = |line| serde_json::to_string(&line).unwrap();
    let mut lines: Vec<String> = lines.into_iter().map(text).collect();
    lines.sort();
    lines
}

/// The files that have to be linked again after a change.
#[derive(Default)]
struct Again {
    /// The files whose calls are looked at again: only the calls to these
    /// names, or with `None` all of them.
    calls: HashMap<Arc<str>, Option<HashSet<String>>>,
    /// The files whose declarations are looked at again: what the classes
    /// extend and what else is named.
    declarations: HashSet<Arc<str>>,
}

/// The paths in order. What is written of a commit then does not depend on
/// the order of a hash table.
fn in_order<'a>(paths: impl Iterator<Item = &'a Arc<str>>) -> Vec<Arc<str>> {
    let mut paths: Vec<Arc<str>> = paths.cloned().collect();
    paths.sort();
    paths
}

impl Town {
    /// The function meant by one kind of call in a file.
    fn target<'a>(
        &'a self,
        path: &'a str,
        name: &str,
        on: &Receiver,
        scope: &std::cell::OnceCell<modules::Scope<'a>>,
    ) -> Option<&'a String> {
        crate::languages::callee(
            path,
            name,
            on,
            self.names.get(name)?,
            |ty| self.owners.contains_key(ty),
            || self.reaches[path].get_or_init(|| modules::Reach::new(&self.structures, path)),
            |owner, field| {
                let scope = scope.get_or_init(|| modules::Scope::new(&self.structures, path));
                scope.field(owner, field)
            },
        )
        .map(|found| &found.key)
    }

    /// The calls out of the functions of one file, as `link::edges` finds
    /// them for all files at once. With `names` only the calls to these names
    /// are looked at again and the others stay as they were. Nothing if that
    /// changes none of them.
    fn calls_of(
        &self,
        path: &str,
        names: Option<&HashSet<String>>,
    ) -> Option<(Wired, Vec<Pair<Site>>)> {
        let functions = &self.functions[path];
        let scope = std::cell::OnceCell::new();
        let wired = if let Some(names) = names {
            let old = &self.wired[path];
            let other: Vec<(usize, Option<&String>)> = old
                .kinds
                .iter()
                .enumerate()
                .filter(|(_, (name, _, _))| names.contains(name))
                .map(|(at, (name, on, _))| (at, self.target(path, name, on, &scope)))
                .filter(|(at, target)| *target != old.kinds[*at].2.as_ref())
                .collect();
            if other.is_empty() {
                return None;
            }
            let mut wired = old.clone();
            for (at, target) in other {
                wired.kinds[at].2 = target.cloned();
            }
            wired
        } else {
            let mut wired = Wired::default();
            let mut met = HashMap::<(&str, &Receiver), u32>::default();
            for Call(name, _, on) in functions.iter().flat_map(|function| &function.3) {
                let kind = *met.entry((name, on)).or_insert_with(|| {
                    let target = self.target(path, name, on, &scope).cloned();
                    wired.kinds.push((name.clone(), on.clone(), target));
                    wired.kinds.len() as u32 - 1
                });
                wired.each.push(kind);
            }
            wired
        };
        let mut result = Map::<(&String, &String), Vec<Site>>::new();
        let calls = functions
            .iter()
            .flat_map(|(key, _, of, calls)| calls.iter().map(move |call| (key, of, call)));
        for ((key, of, call), &kind) in calls.zip(&wired.each) {
            let (_, on, target) = &wired.kinds[kind as usize];
            if let Some(target) = target
                && (target != key || crate::languages::recurs(path, on, of))
            {
                result
                    .entry((key, target))
                    .or_default()
                    .push(call.1.clone());
            }
        }
        let pairs = result
            .into_iter()
            .map(|((a, b), sites)| (a.clone(), b.clone(), sites))
            .collect();
        Some((wired, pairs))
    }

    /// Files come, go and change: `None` for one that is gone or cannot be
    /// read. Returns which lines went with that and which came.
    pub fn change(&mut self, files: Vec<(String, Option<Link>)>) -> Moved {
        let mut again = Again::default();
        let turns: Vec<Turn> = files
            .into_iter()
            .map(|(path, link)| self.replace(path, link, &mut again))
            .collect();
        let (callers, receivers) = (&mut self.callers, &mut self.receivers);
        let (names, owners) = (&mut self.names, &mut self.owners);
        // The two touch different tables. With many files it is worth doing
        // them at the same time.
        let (renamed, retyped) = if turns.len() < 64 {
            ask(&turns, callers, receivers);
            name(&turns, names, owners)
        } else {
            std::thread::scope(|scope| {
                scope.spawn(|| ask(&turns, callers, receivers));
                name(&turns, names, owners)
            })
        };
        drop(turns);
        self.note_callers(&renamed, &retyped, &mut again);

        // The calls and what classes extend come first, since the names that a
        // declaration uses are only told if they are neither of these.
        let mut moved = Moved::default();
        let recalled = self.draw_calls(&again, &mut moved.calls);
        self.draw_inheritance(&again, &mut moved.inheritance);
        self.draw_references(&again, &recalled, &mut moved.references);
        moved
    }

    /// Puts one file in the place of what was at its path, and notes in
    /// `again` which files may be linked differently because of that.
    fn replace(&mut self, path: String, link: Option<Link>, again: &mut Again) -> Turn {
        let path: Arc<str> = path.into();
        if packages::folder(&path).is_some() {
            self.rename_package(&path, link, again);
            return Turn {
                path,
                functions: Default::default(),
                asked: Default::default(),
            };
        }
        // If the file comes or goes, the files that import it see more or
        // fewer members than before (`was != is` below).
        let was = self.structures.contains_key(&*path);
        let is = link.as_ref().is_some_and(|link| !link.unavailable);
        let old = self.structures.remove(&path);
        let mut functions = [
            self.functions.remove(&path).unwrap_or_default(),
            Arc::default(),
        ];
        let mut asked = [self.asked.remove(&path).unwrap_or_default(), Arc::default()];
        self.reaches.remove(&path);
        if let Some(link) = link.filter(|link| !link.unavailable) {
            asked[1] = match &link.asked {
                Some(asked) => asked.clone(),
                None => Asked::of(&path, &link).into(),
            };
            functions[1] = link.calls.clone();
            self.asked.insert(path.clone(), asked[1].clone());
            self.functions.insert(path.clone(), link.calls);
            self.structures.insert(path.to_string(), link.structure);
            self.reaches.insert(path.clone(), Default::default());
        }
        for pair in beside(&asked[0].places, &asked[1].places, Arc::cmp) {
            match pair {
                (None, Some(place)) => {
                    if let Some(module) = place.strip_prefix(modules::PACKAGED)
                        && let Some(name) = packages::named(module)
                        && !self.seekers.contains_key(place)
                    {
                        let modules = self.packaged.entry(name.to_owned()).or_default();
                        modules.insert(place.to_string());
                    }
                    let seekers = self.seekers.entry(place.clone()).or_default();
                    seekers.insert(path.clone());
                }
                (Some(place), None) => {
                    if let Some(seekers) = self.seekers.get_mut(place) {
                        seekers.remove(&path);
                    }
                }
                _ => {}
            }
        }
        // Files that name something which came or went with this file see other
        // files than before.
        let new = self.structures.get(&*path).map(|file| &**file);
        for (name, came) in modules::retyped(&path, old.as_deref(), new) {
            for seeker in self
                .seekers
                .get(modules::sign(&name).as_str())
                .into_iter()
                .flatten()
            {
                again.declarations.insert(seeker.clone());
                if came {
                    again.calls.insert(seeker.clone(), None);
                    if let Some(reach) = self.reaches.get_mut(seeker) {
                        *reach = Default::default();
                    }
                }
            }
        }
        // Files that import this one, or are in the same package, may find
        // another module now, or none, or one with other names in it.
        let both = old.zip(self.structures.get(&*path));
        // Whether this file declares a name decides where a call goes that
        // imports the name from here.
        let regiven = both
            .as_ref()
            .filter(|_| crate::languages::tongue(&path) == Some(crate::languages::Tongue::Script))
            .map(|(old, new)| modules::regiven(old, new))
            .unwrap_or_default();
        // Calls are made on the members of a type, and on those of what it embeds,
        // and a package of Go may be found by its name.
        let rebuilt = both.as_ref().is_some_and(|(old, new)| {
            old.fields != new.fields
                || old.heritage.embedding != new.heritage.embedding
                || old.heritage.package != new.heritage.package
        });
        if rebuilt && crate::named::by_name(crate::languages::tongue(&path)) {
            let signs = new.into_iter().flat_map(modules::shared);
            for sign in signs.map(|name| modules::sign(name)) {
                let seekers = self.seekers.get(sign.as_str()).into_iter().flatten();
                again
                    .calls
                    .extend(seekers.map(|seeker| (seeker.clone(), None)));
            }
        }
        let turned = both.and_then(|(old, new)| modules::turned(&path, &old, new));
        let package = modules::package(&path).and_then(|p| self.seekers.get(p.as_str()));
        let signs = modules::crate_signs(&path);
        let crates = signs
            .iter()
            .filter_map(|sign| self.seekers.get(sign.as_str()));
        // If a whole package of Go came or went, a type that embeds one of its
        // types has other members now, also for the files that import that type.
        let built = |file: &&Arc<str>| !file.ends_with("_test.go") && **file != path;
        let alone = was != is
            && package.is_some_and(|files| {
                let mut others = files.iter().filter(built);
                !others.any(|file| modules::package(file) == modules::package(&path))
            });
        let embedding = package.into_iter().flatten().filter(|file| {
            let file = self.structures.get(&***file).filter(|_| alone);
            file.is_some_and(|file| !file.heritage.embedding.is_empty())
        });
        let further = embedding.filter_map(|file| {
            let package = modules::package(file)?;
            self.seekers.get(package.as_str())
        });
        let seekers = self.seekers.get(&path).into_iter().chain(package);
        let by_package = self.by_package(&path).into_iter().flatten();
        let by_package: Vec<Arc<str>> = by_package.cloned().collect();
        let seekers = seekers.chain(crates).chain(further).flatten();
        for seeker in seekers.chain(&by_package) {
            if turned
                .as_ref()
                .is_none_or(|turned| modules::leans(&self.structures, seeker, &path, turned))
            {
                again.declarations.insert(seeker.clone());
            }
            if was != is || rebuilt || modules::leans(&self.structures, seeker, &path, &regiven) {
                again.calls.insert(seeker.clone(), None);
                if let Some(reach) = self.reaches.get_mut(seeker) {
                    *reach = Default::default();
                }
            }
        }
        again.calls.insert(path.clone(), None);
        again.declarations.insert(path.clone());
        Turn {
            path,
            functions,
            asked,
        }
    }

    /// The files that name a module by its package which may be the one at `path`.
    fn by_package(&self, path: &str) -> Vec<&HashSet<Arc<str>>> {
        let mut found = Vec::new();
        for (folder, manifest) in self.structures.around(path) {
            for sign in self.of_packages([manifest.name.as_str(), "#"]) {
                let stems = manifest.stems(folder, &sign[modules::PACKAGED.len()..]);
                let ends = |(stem, ends): &(String, &[&str])| {
                    path.strip_prefix(stem.as_str())
                        .is_some_and(|end| ends.contains(&end))
                };
                if stems.iter().any(ends) {
                    found.extend(self.seekers.get(sign.as_str()));
                }
            }
        }
        found
    }

    /// The signs of all modules that files name by these packages.
    fn of_packages<'a>(
        &'a self,
        names: impl IntoIterator<Item = &'a str>,
    ) -> impl Iterator<Item = &'a String> {
        names
            .into_iter()
            .filter_map(|name| self.packaged.get(name))
            .flatten()
    }

    /// Puts what a package says of itself in the place of what it said, and notes
    /// in `again` the files that name a module by a package this may move.
    fn rename_package(&mut self, path: &str, link: Option<Link>, again: &mut Again) {
        let old = self.structures.remove(path).unwrap_or_default();
        let link = link.filter(|link| !link.unavailable);
        let new = link
            .as_ref()
            .map(|link| link.structure.clone())
            .unwrap_or_default();
        if let Some(link) = link {
            self.structures.insert(path.to_owned(), link.structure);
        }
        let signs = self.of_packages(old.manifest.turned(&new.manifest));
        let seekers = signs.filter_map(|sign| self.seekers.get(sign.as_str()));
        let seekers: Vec<Arc<str>> = seekers.flatten().cloned().collect();
        for seeker in &seekers {
            again.declarations.insert(seeker.clone());
            again.calls.insert(seeker.clone(), None);
            if let Some(reach) = self.reaches.get_mut(seeker) {
                *reach = Default::default();
            }
        }
    }

    /// Notes in `again` which calls may go somewhere else because the
    /// functions of some names, or the types that have members, are others.
    fn note_callers(&self, renamed: &Renamed, retyped: &HashSet<String>, again: &mut Again) {
        let mut by_name = HashMap::<&str, Vec<(&String, &Arc<str>)>>::default();
        for (name, of, file) in renamed {
            by_name.entry(name).or_default().push((of, file));
        }
        for (name, turned) in by_name {
            let Some(callers) = self.callers.get(name) else {
                continue;
            };
            let types: HashSet<&str> = turned.iter().map(|(of, _)| of.as_str()).collect();
            let files: HashSet<&Arc<str>> = turned.iter().map(|(_, file)| *file).collect();
            // A C file sees the files that have its own name with another
            // extension, and those that have the name of a file it includes.
            let stems = std::cell::LazyCell::new(|| -> HashSet<&str> {
                files.iter().filter_map(|file| stem(file)).collect()
            });
            // The files that see one of these files, since they import it or
            // one beside it, or are in the same package.
            let seen = std::cell::LazyCell::new(|| {
                let mut seen: Vec<&HashSet<Arc<str>>> = Vec::new();
                for file in &files {
                    seen.extend(self.seekers.get(*file));
                    seen.extend(self.by_package(file));
                    let signs = modules::crate_signs(file).into_iter();
                    seen.extend(signs.filter_map(|sign| self.seekers.get(sign.as_str())));
                    let package = modules::package(file);
                    seen.extend(package.and_then(|package| self.seekers.get(package.as_str())));
                    // Files may also see it because they name something in it.
                    if crate::named::by_name(crate::languages::tongue(file))
                        && let Some(structure) = self.structures.get(&***file)
                    {
                        let signs = modules::shared(structure).map(|name| modules::sign(name));
                        seen.extend(signs.filter_map(|sign| self.seekers.get(sign.as_str())));
                    }
                }
                for stem in stems.iter() {
                    for end in ["c", "h", "cc", "cpp", "cxx", "hh", "hpp", "hxx"] {
                        seen.extend(self.seekers.get(format!("{stem}.{end}").as_str()));
                    }
                }
                seen
            });
            let sees = |caller: &Arc<str>| {
                files.contains(caller)
                    || seen.iter().any(|by| by.contains(caller))
                    || stem(caller).is_some_and(|stem| stems.contains(stem))
            };
            // The types that have a member of this name, each with its language,
            // since another language may have a type of the same name.
            let members = std::cell::LazyCell::new(|| -> HashSet<_> {
                let named = self.names.get(name).into_iter().flatten();
                named
                    .map(|named| (named.of.as_str(), named.tongue))
                    .collect()
            });
            let one = |among: &[String]| among.iter().any(|ty| types.contains(ty.as_str()));
            for (caller, calling) in callers {
                if again.calls.get(caller).is_some_and(Option::is_none) {
                    continue;
                }
                let concerned = calling.bare
                    // If the type has no such member, the call may go to a
                    // function that is no member of anything, or in C++ to the
                    // one that makes something of the type of this name.
                    || (!calling.soft.is_empty()
                        && (types.contains("") || types.contains(name)))
                    || one(&calling.soft)
                    || one(&calling.strict)
                    // The type may have inherited the member, which is then
                    // found by its name alone, wherever it is.
                    || calling.strict.iter().any(|ty| {
                        !members.contains(&(ty.as_str(), crate::languages::tongue(caller)))
                    })
                    || ((calling.unknown || !calling.soft.is_empty()) && sees(caller));
                if concerned {
                    let names = again.calls.entry(caller.clone());
                    if let Some(names) = names.or_insert_with(|| Some(Default::default())) {
                        names.insert(name.to_owned());
                    }
                }
            }
        }
        for ty in retyped {
            if let Some(files) = self.receivers.get(ty) {
                again
                    .calls
                    .extend(files.iter().map(|file| (file.clone(), None)));
            }
        }
    }

    /// Links the calls of the noted files again. Returns the files in which
    /// that changed something.
    fn draw_calls(&mut self, again: &Again, moved: &mut Lines) -> HashSet<Arc<str>> {
        let paths = in_order(again.calls.keys());
        let paths: Vec<&Arc<str>> = paths.iter().collect();
        let found = first(paths.len(), |at| {
            // The outer option is empty if the file is gone, and the inner one
            // if its calls go where they went before.
            self.functions
                .contains_key(paths[at])
                .then(|| self.calls_of(paths[at], again.calls[paths[at]].as_ref()))
        });
        let mut recalled = HashSet::<Arc<str>>::default();
        for (path, calls) in paths.into_iter().zip(found) {
            let (wired, new) = match calls {
                Some(None) => continue,
                Some(Some(found)) => found,
                None => {
                    self.wired.remove(path);
                    Default::default()
                }
            };
            let old = self.calls.remove(path).unwrap_or_default();
            if apart(old, &new, moved) {
                recalled.insert(path.clone());
            }
            if self.functions.contains_key(path) {
                self.calls.insert(path.clone(), new);
                self.wired.insert(path.clone(), wired);
            }
        }
        recalled
    }

    /// Finds again what the classes of the noted files extend.
    fn draw_inheritance(&mut self, again: &Again, moved: &mut Lines) {
        let paths = in_order(again.declarations.iter());
        let paths: Vec<&Arc<str>> = paths.iter().collect();
        let found = first(paths.len(), |at| {
            self.structures
                .contains_key(&**paths[at])
                .then(|| held(modules::of(&self.structures, paths[at])))
        });
        for (path, extends) in paths.into_iter().zip(found) {
            let old = self.inheritance.remove(path).unwrap_or_default();
            let new = extends.unwrap_or_default();
            apart_unsorted(old, &new, moved);
            if self.structures.contains_key(&**path) {
                self.inheritance.insert(path.clone(), new);
            }
        }
    }

    /// Finds again what the declarations of the noted files name, and of
    /// those in `recalled`, whose calls changed.
    fn draw_references(&mut self, again: &Again, recalled: &HashSet<Arc<str>>, moved: &mut Lines) {
        let paths = in_order(again.declarations.union(recalled));
        let paths: Vec<&Arc<str>> = paths.iter().collect();
        let found = first(paths.len(), |at| {
            let path = paths[at];
            self.structures.contains_key(&**path).then(|| {
                let calls = self.calls.get(path).into_iter().flatten();
                let extends = self.inheritance.get(path).into_iter().flatten();
                let known: HashSet<(&str, &str)> = calls
                    .map(|(a, b, _)| (a.as_str(), b.as_str()))
                    .chain(extends.map(|(a, b, _)| (a.as_str(), b.as_str())))
                    .collect();
                held(references::of(&self.structures, path, &known))
            })
        });
        for (path, names) in paths.into_iter().zip(found) {
            let old = self.references.remove(path).unwrap_or_default();
            let new = names.unwrap_or_default();
            apart(old, &new, moved);
            if self.structures.contains_key(&**path) {
                self.references.insert(path.clone(), new);
            }
        }
    }

    /// Links all files at once, as `analyse` does, and panics if that finds
    /// other lines than those that are kept here.
    pub fn check(&self) {
        let mut nodes: Vec<(&str, &Function)> = self
            .functions
            .iter()
            .flat_map(|(path, own)| own.iter().map(|function| (&**path, function)))
            .collect();
        nodes.sort_by(|a, b| a.1.0.cmp(&b.1.0));
        let calls = crate::link::edges(&nodes, &self.structures);
        let extends = modules::edges(&self.structures);
        let names = references::edges(&self.structures, &calls, &extends);
        let whole = [sorted(calls), sorted(extends), sorted(names)];
        for (kind, (kept, whole)) in ["calls", "inheritance", "references"]
            .iter()
            .zip(self.all().iter().zip(&whole))
        {
            assert!(
                kept == whole,
                "{kind}: {} kept, {} linked whole",
                kept.len(),
                whole.len()
            );
        }
    }

    /// Every line there is, of each kind, as sorted text.
    fn all(&self) -> [Vec<String>; 3] {
        [
            sorted(self.calls.values().flatten()),
            sorted(self.inheritance.values().flatten()),
            sorted(self.references.values().flatten()),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(path: &str, text: &str) -> (String, Option<Link>) {
        (
            path.to_owned(),
            Some(crate::link::facts(path, Some(text)).0),
        )
    }

    /// Within a class of C++, `Options()` may mean what makes an `Options`, so a
    /// caller is looked at again when that comes.
    #[test]
    fn what_makes_a_type_is_found_when_it_comes() {
        let mut town = Town::default();
        town.change(vec![link(
            "a.cc",
            "class Store {\n  void open() { use(Options()); }\n};\n",
        )]);
        town.check();
        let moved = town.change(vec![link(
            "b.cc",
            "class Options {\n  Options() { reset(); }\n};\n",
        )]);
        town.check();
        assert_eq!(moved.calls.1.len(), 1);
    }

    #[test]
    fn linked_commit_by_commit_as_linked_whole() {
        let mut town = Town::default();
        town.change(vec![
            link(
                "src/base.ts",
                "export class Base {}\nexport function clamp(n: number) {\n  return n;\n}\n",
            ),
            link(
                "src/a.ts",
                "import { Base, clamp } from \"./base\";\nexport class A extends Base {}\nexport function a() {\n  return clamp(1);\n}\n",
            ),
            link(
                "src/b.ts",
                "import { clamp } from \"./base\";\nexport function b() {\n  return clamp(2);\n}\n",
            ),
        ]);
        town.check();
        let [calls, extends, _] = town.all();
        assert_eq!(calls.len(), 2);
        assert_eq!(extends.len(), 1);

        // A second function of the name, in a file neither brings in:
        // each still means the one in the file it has the name from.
        let moved = town.change(vec![link(
            "src/other.ts",
            "export function clamp(n: number) {\n  return -n;\n}\n",
        )]);
        town.check();
        assert!(moved.calls.0.is_empty() && moved.calls.1.is_empty());

        // One that has the name by way of a third file cannot say which
        // of the two is meant.
        let moved = town.change(vec![
            link("src/all.ts", "export { clamp } from \"./base\";\n"),
            link(
                "src/c.ts",
                "import { clamp } from \"./all\";\nexport function c() {\n  return clamp(3);\n}\n",
            ),
        ]);
        town.check();
        assert!(moved.calls.1.is_empty());

        // The file two others import is changed: its class moves down a
        // line, and what they extend and name is found again.
        let moved = town.change(vec![link(
            "src/base.ts",
            "// moved\nexport class Base {}\nexport function clamp(n: number) {\n  return n;\n}\n",
        )]);
        town.check();
        assert_eq!(moved.inheritance.0.len(), 1);
        assert_eq!(moved.inheritance.1.len(), 1);
        assert_ne!(moved.inheritance.0, moved.inheritance.1);

        // One of the two goes: the name means one function again, and
        // the caller is looked at again though it did not change.
        let moved = town.change(vec![("src/other.ts".to_owned(), None)]);
        town.check();
        assert_eq!(moved.calls.1.len(), 1);

        // The imported file goes, and comes back under another of the
        // paths it may be found at.
        let moved = town.change(vec![("src/base.ts".to_owned(), None)]);
        town.check();
        assert_eq!(moved.inheritance.0.len(), 1);
        assert!(town.all()[0].is_empty());
        town.change(vec![link(
            "src/base/index.ts",
            "export class Base {}\nexport function clamp(n: number) {\n  return n;\n}\n",
        )]);
        town.check();
        let [calls, extends, _] = town.all();
        assert_eq!(calls.len(), 3);
        assert_eq!(extends.len(), 1);
    }

    // A type of another language with the same name does not have the member
    // that is looked for.
    #[test]
    fn members_of_two_languages_commit_by_commit() {
        let mut town = Town::default();
        town.change(vec![
            link(
                "a.ts",
                "class Store { open() {} }\nfunction a(store: Store) { store.run(); }\n",
            ),
            link("b.rs", "struct Store;\nimpl Store { fn run(&self) {} }\n"),
        ]);
        town.check();
        assert!(town.all()[0].is_empty());
        town.change(vec![link("c.ts", "class Base { run() {} }\n")]);
        town.check();
        assert_eq!(town.all()[0].len(), 1);
    }

    // A C file sees the files that have its own name with another extension,
    // and those that have the name of a file it includes.
    #[test]
    fn files_beside_each_other_commit_by_commit() {
        let mut town = Town::default();
        let call = "void go() { q->drain(); }\n";
        town.change(vec![
            link("a.cpp", call),
            link("b.cpp", &format!("#include \"a.c\"\n{call}")),
            link("a.c", "int x;\n"),
        ]);
        town.check();
        let moved = town.change(vec![link("a.hpp", "struct A { void drain() {} };\n")]);
        town.check();
        assert_eq!(moved.calls.1.len(), 2);
        let moved = town.change(vec![("a.hpp".to_owned(), None)]);
        town.check();
        assert_eq!(moved.calls.0.len(), 2);
    }

    // The same held for the languages whose names are not all brought in
    // by name: the files of a Go package have one another's, a C file has
    // those of its headers, and Python finds a module in more than one
    // place.
    #[test]
    fn other_languages_commit_by_commit() {
        let mut town = Town::default();
        town.change(vec![
            link(
                "go/cmd/main.go",
                "package main\nimport \"example.com/m/util\"\nfunc main() { run(util.Limit) }\n",
            ),
            link(
                "src/main.c",
                "#include \"util.h\"\nint main(void) { point_t p; return MAX; }\n",
            ),
            link(
                "app/main.py",
                "from app.models import Thing\ndef main():\n    return Thing()\n",
            ),
            link(
                "src/main.zig",
                "const util = @import(\"util.zig\");\npub fn main() void { _ = util.Limit; }\n",
            ),
        ]);
        town.check();
        assert!(town.all().iter().all(|lines| lines.is_empty()));

        // What they name comes after them, each where it is looked for.
        let moved = town.change(vec![
            link("go/cmd/run.go", "package main\nfunc run(n int) {}\n"),
            link("go/util/limit.go", "package util\nconst Limit = 3\n"),
            link(
                "src/util.h",
                "#define MAX 10\ntypedef struct { int x; } point_t;\n",
            ),
            link("app/models/__init__.py", "class Thing:\n    pass\n"),
            link("src/util.zig", "pub const Limit = 3;\n"),
        ]);
        town.check();
        assert_eq!(moved.calls.1.len(), 1);
        // Five names, and the three files that are brought in whole: Go
        // brings in a package, which is no one file.
        assert_eq!(moved.references.1.len(), 8);

        // A package is all the files of its folder: the name moves from
        // one of them to another, and whoever names it is looked at again.
        let moved = town.change(vec![
            link("go/util/limit.go", "package util\n"),
            link("go/util/more.go", "package util\n\nconst Limit = 4\n"),
        ]);
        town.check();
        assert_eq!(moved.references.0.len(), 1);
        assert_eq!(moved.references.1.len(), 1);

        // A module that is a folder becomes a file, which comes first.
        let moved = town.change(vec![link("app/models.py", "class Thing:\n    pass\n")]);
        town.check();
        assert_eq!(moved.references.0.len(), 2);
        assert_eq!(moved.references.1.len(), 2);

        // And all of it goes.
        town.change(
            [
                "go/util/limit.go",
                "go/util/more.go",
                "src/util.h",
                "app/models.py",
                "app/models/__init__.py",
                "src/util.zig",
                "go/cmd/run.go",
            ]
            .into_iter()
            .map(|path| (path.to_owned(), None))
            .collect(),
        );
        town.check();
        assert!(town.all().iter().all(|lines| lines.is_empty()));
    }

    /// The files that name a package are looked at again when it says something else
    /// or a file comes that it leads to.
    #[test]
    fn packages_of_scripts_commit_by_commit() {
        let mut town = Town::default();
        let user = "import { open } from '@acme/ui';\nimport '#own';\nfunction go() { open(); }\n";
        town.change(vec![link("app/a.ts", user)]);
        let mut calls = |path: &str, text: Option<&str>| {
            town.change(vec![
                text.map_or((path.to_owned(), None), |text| link(path, text)),
            ]);
            town.check();
            (town.all()[0].len(), town.all()[2].len())
        };
        let (open, own) = (
            "export function open() {}\n",
            "{ \"imports\": { \"#own\": \"./own.ts\" } }",
        );
        assert_eq!(
            calls("ui/package.json", Some("{ \"name\": \"@acme/ui\" }")),
            (0, 0)
        );
        assert_eq!(calls("ui/index.ts", Some(open)), (1, 1));
        assert_eq!(calls("ui/src/index.ts", Some(open)), (1, 1));
        let built = "{ \"name\": \"@acme/ui\", \"main\": \"dist/index.js\" }";
        assert_eq!(calls("ui/package.json", Some(built)), (1, 1));
        assert_eq!(calls("ui/index.ts", None), (1, 1));
        assert_eq!(calls("app/own.ts", Some("")), (1, 1));
        assert_eq!(calls("app/package.json", Some(own)), (1, 2));
        assert_eq!(calls("ui/package.json", None), (0, 1));
    }

    /// Whether a type is private or only a part of a class changes what others
    /// see of it, though its name stays.
    #[test]
    fn types_that_are_shared_or_not_commit_by_commit() {
        let mut town = Town::default();
        let a = "public partial class Store { void Open() {} }\n";
        let b = "public partial class Store { void Refill() {} }\n";
        town.change(vec![
            link("A.cs", a),
            link("B.cs", b),
            link(
                "Use.cs",
                "class Use { void Run(Store[] all) { all[0].Refill(); } }\n",
            ),
            link("One.kt", "private class Node\n"),
            link("Tree.kt", "class Tree(val node: Node)\n"),
        ]);
        town.check();
        let [calls, _, names] = town.all();
        assert_eq!((calls.len(), names.len()), (1, 1));

        let moved = town.change(vec![link("One.kt", "class Node\n")]);
        town.check();
        assert_eq!(moved.references.1.len(), 1);

        let moved = town.change(vec![link("B.cs", &b.replace("partial ", ""))]);
        town.check();
        assert_eq!(moved.calls.0.len(), 1);
        town.change(vec![
            link("One.kt", "private class Node\n"),
            link("B.cs", b),
        ]);
        town.check();
        assert_eq!(town.all()[0].len(), 1);
    }

    /// A call may lean on the package of another file and on the types it gives to
    /// members, neither of which has a name that comes or goes.
    #[test]
    fn packages_and_types_of_members_commit_by_commit() {
        let mut town = Town::default();
        let app = "class App { let log: Log }\n";
        let b = "package b\nfun turn() {}\n";
        town.change(vec![
            link("A.kt", "package a\nfun run() {\n turn()\n}\n"),
            link("B.kt", b),
            link("App.swift", app),
            link(
                "Log.swift",
                "class Log { func save() {} }\nclass Far { func save() {} }\n",
            ),
            link(
                "Run.swift",
                "extension App { func go() { log.save() } }\n",
            ),
            link("a.go", "package a\nfunc run(w writer) { w.Header() }\n"),
            link(
                "b.go",
                "package a\ntype page struct{}\nfunc (p *page) Header() {}\nfunc (w *writer) Reset() {}\n",
            ),
            link("c.go", "package a\ntype writer struct { size int }\n"),
        ]);
        town.check();
        assert_eq!(town.all()[0].len(), 2);
        let moved = town.change(vec![link("B.kt", &b.replace("package b", "package a"))]);
        town.check();
        assert_eq!(moved.calls.1.len(), 1);
        let moved = town.change(vec![link("App.swift", &app.replace("Log", "Far"))]);
        town.check();
        assert_eq!((moved.calls.0.len(), moved.calls.1.len()), (1, 1));
        town.change(vec![
            link("D.kt", "package d\nclass Inner\n"),
            link("E.kt", "package a\n          class Inner\n"),
            link("F.kt", "package a\nimport d.*\nfun use(x: Inner) {}\n"),
        ]);
        let moved = town.change(vec![link("E.kt", "package a\nclass O { class Inner }\n")]);
        town.check();
        assert_eq!((moved.references.0.len(), moved.references.1.len()), (1, 1));
        let moved = town.change(vec![link(
            "c.go",
            "package a\nimport \"net/http\"\ntype writer struct { http.Header }\n",
        )]);
        town.check();
        assert_eq!((moved.calls.0.len(), moved.calls.1.len()), (1, 0));
        // Whether what a type embeds is the project's decides for all who import it.
        town.change(vec![
            link("d.go", "package a\nimport \"x.com/kit/net\"\nfunc get(c *net.Client) { c.Fetch() }\n"),
            link("net/a.go", "package net\nimport \"x.com/kit/lib\"\ntype Client struct { lib.Base }\nfunc (c *Client) Own() {}\n"),
            link("net/b.go", "package net\ntype Other struct {}\nfunc (o *Other) Fetch() {}\n"),
        ]);
        let moved = town.change(vec![link("lib/a.go", "package lib\ntype Base struct {}\n")]);
        town.check();
        assert_eq!((moved.calls.0.len(), moved.calls.1.len()), (0, 1));
        // The package in the folder of the repository is found by its name.
        let root = "package main\ntype Kit struct {}\nfunc (k *Kit) Turn() {}\n";
        town.change(vec![
            link("kit.go", root),
            link(
                "e/e.go",
                "package e\nimport \"x.com/kit\"\nfunc turn(k *kit.Kit) { k.part.Turn() }\n",
            ),
            link("e/f.go", "package e\ntype Far struct {}\n"),
        ]);
        let moved = town.change(vec![link("kit.go", &root.replace("main", "kit"))]);
        town.check();
        assert_eq!((moved.calls.0.len(), moved.calls.1.len()), (0, 1));
    }
}

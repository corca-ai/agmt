//! What the packages of a repository say of themselves in `package.json`: how
//! they are called, and which file is meant by `@app/ui/button` or `#button`.
//! These files are read for this only and do not stand in the city.
//!
//! A package mostly names what is built of it, `dist/button.js`, which is not in
//! the repository. By custom that is made of `src/button.ts`.

use crate::modules::{tidy, without_js};
use serde_json::Value;
use std::collections::BTreeMap as Map;

#[derive(Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Manifest {
    pub name: String,
    /// The first number of its version.
    major: Option<u32>,
    /// The files that others can import, by `.` or `./button`, and those that it
    /// imports itself by `#button`, the likeliest first. One `*` may stand for
    /// anything in both.
    doors: Map<String, Vec<String>>,
    /// The first numbers of the versions it asks for of other packages. Those
    /// that name no number are left out.
    asks: Map<String, Vec<u32>>,
}

/// The folder of a package, if this is the path of its `package.json`. It ends
/// with a `/`, or is empty for the repository itself.
pub fn folder(path: &str) -> Option<&str> {
    let folder = path.strip_suffix("package.json")?;
    (folder.is_empty() || folder.ends_with('/')).then_some(folder)
}

/// The name of the package that a module is in, `@app/ui` of `@app/ui/button`,
/// or `#` where that is the own package of the file. Nothing for what is named by
/// its path or is of the runtime, `node:fs`.
pub fn named(module: &str) -> Option<&str> {
    if module.starts_with('#') {
        return Some("#");
    }
    if module.is_empty() || module.starts_with(['.', '/']) || module.contains(':') {
        return None;
    }
    let parts = if module.starts_with('@') { 2 } else { 1 };
    let end = module.match_indices('/').nth(parts - 1);
    Some(end.map_or(module, |(at, _)| &module[..at]))
}

/// The files that an entry of `exports` leads to. It may tell them apart by who
/// asks. The names that all tools know go before those of a single tool or a
/// special surrounding, what is not built goes first, and what only declares types last.
fn targets(entry: &Value) -> Vec<String> {
    const COMMON: [&str; 6] = ["import", "require", "default", "node", "browser", "module"];
    let mut found: Vec<String> = match entry {
        Value::String(target) => vec![target.clone()],
        Value::Array(all) => all.iter().flat_map(targets).collect(),
        Value::Object(all) => {
            let mut all: Vec<_> = all.iter().collect();
            all.sort_by_key(|(name, _)| !COMMON.contains(&name.as_str()));
            all.into_iter().flat_map(|(_, one)| targets(one)).collect()
        }
        _ => vec![],
    };
    found.sort_by_key(|target| (target.contains(".d."), !target.starts_with("./src/")));
    found
}

/// The first numbers of the versions in `^8.0.0 || ^9.0.0`.
fn majors(versions: &str) -> Vec<u32> {
    let first = |version: &str| {
        let number = version.trim_start_matches(['^', '~', '=', 'v']);
        number.split('.').next()?.parse().ok()
    };
    versions.split([' ', '|']).filter_map(first).collect()
}

impl Manifest {
    pub fn read(text: &str) -> Manifest {
        let all: Value = serde_json::from_str(text).unwrap_or_default();
        let mut doors = Map::new();
        let exports = &all["exports"];
        match exports.as_object() {
            Some(entries) if entries.keys().all(|key| key.starts_with('.')) => {
                doors.extend(entries.iter().map(|(key, to)| (key.clone(), targets(to))));
            }
            _ if !exports.is_null() => drop(doors.insert(".".to_owned(), targets(exports))),
            _ => {
                let main = ["module", "main", "types"].map(|key| targets(&all[key]));
                let mut main = main.concat();
                main.push("index.js".to_owned());
                doors.insert(".".to_owned(), main);
            }
        }
        let imports = all["imports"].as_object().into_iter().flatten();
        doors.extend(imports.map(|(key, to)| (key.clone(), targets(to))));
        let asks = ["devDependencies", "dependencies"].into_iter();
        let asks = asks.filter_map(|kind| all[kind].as_object()).flatten();
        Manifest {
            name: all["name"].as_str().unwrap_or("").to_owned(),
            major: majors(all["version"].as_str().unwrap_or(""))
                .first()
                .copied(),
            doors,
            asks: asks
                .map(|(name, version)| (name.clone(), majors(version.as_str().unwrap_or(""))))
                .filter(|(_, majors)| !majors.is_empty())
                .collect(),
        }
    }

    /// Whether this one asks for a version of `other` that cannot be the one in
    /// the repository, and so gets it from elsewhere. Nothing if it does not say.
    pub fn declines(&self, other: &Manifest) -> Option<bool> {
        let asked = self.asks.get(&other.name)?;
        Some(other.major.is_none_or(|major| !asked.contains(&major)))
    }

    /// The names of the packages whose modules may be found elsewhere, or not at
    /// all, if `new` is said in place of this.
    pub fn turned<'a>(&'a self, new: &'a Manifest) -> Vec<&'a str> {
        let asks = self.asks.keys().chain(new.asks.keys());
        let mut names: Vec<&str> = asks
            .filter(|name| self.asks.get(*name) != new.asks.get(*name))
            .map(String::as_str)
            .collect();
        if (&self.name, self.major, &self.doors) != (&new.name, new.major, &new.doors) {
            names.extend([&self.name, &new.name, "#"]);
        }
        names
    }

    /// The paths at which a module of this package may be, which is in `folder`,
    /// without their endings and with the likeliest first, and the endings that
    /// may follow.
    pub fn stems(&self, folder: &str, module: &str) -> Vec<(String, &'static [&'static str])> {
        let own = module.starts_with('#');
        let inside = module.strip_prefix(&self.name).filter(|_| !own);
        let door = inside.map_or(module.to_owned(), |inside| format!(".{inside}"));
        // Of several with a `*`, the one that says the most before it.
        let fitting = self.doors.iter().filter_map(|(key, to)| {
            let (start, end) = key.split_once('*')?;
            let any = door.strip_prefix(start)?.strip_suffix(end)?;
            Some((
                start.len(),
                to.iter().map(|to| to.replace('*', any)).collect(),
            ))
        });
        let found: Option<Vec<String>> = self.doors.get(&door).cloned();
        let found = found.or_else(|| Some(fitting.max_by_key(|(length, _)| *length)?.1));
        // Even where a package closes itself to others, its own tests may be set up
        // to reach into it.
        let found = found.unwrap_or_else(|| match door.strip_prefix("./") {
            Some(inside) => vec![door.clone(), format!("src/{inside}")],
            None => vec![],
        });
        let mut stems = Vec::new();
        let mut add = |inside: &str| {
            if let Some(place) = tidy(&format!("{folder}{inside}")) {
                let (stem, ends) = without_js(&place);
                stems.push((stem.to_owned(), ends));
            }
        };
        for target in &found {
            // What is built keeps its name but for the folder and the ending.
            const BUILT: [&str; 7] = ["dist", "lib", "build", "out", "es", "esm", "cjs"];
            if let Some((built, rest)) = target.trim_start_matches("./").split_once('/')
                && BUILT.contains(&built)
            {
                if door == "." {
                    add("src/index.js");
                }
                let (folders, file) = rest.rsplit_once('/').unwrap_or(("", rest));
                let ends = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"];
                let bare = ends.iter().find_map(|end| file.strip_suffix(end));
                let bare = bare.unwrap_or(file).trim_end_matches(".d");
                add(&format!("src/{folders}/{bare}.js"));
            }
            add(target);
        }
        stems
    }
}

//! What the page asks about a repository to compare two commits: which
//! branches there are to choose from, and which files differ between them.

use crate::git::{NOTHING, is_commit_name, quiet};
use serde_json::{Value, json};
use std::collections::HashMap;

/// What Git answers in the repository in this folder.
fn git(repo: &str, args: &[&str]) -> Option<String> {
    quiet(&[&["-C", repo], args].concat())
}

/// The local branches and the main branch of each remote, the one with the
/// newest commit first. `main` is the one that the page compares with unless
/// told otherwise. Nothing if Git cannot list them.
pub fn branches(repo: &str) -> Option<Value> {
    let list = git(
        repo,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%09%(objectname)%09%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let rows: Vec<Vec<&str>> = list
        .lines()
        .map(|line| line.split('\t').collect())
        .filter(|row: &Vec<&str>| row.len() == 3)
        .collect();
    // `refs/remotes/origin/HEAD` points at the main branch of the remote. Some
    // clones do not have it.
    let mut mains: Vec<&str> = rows
        .iter()
        .filter(|row| row[0].ends_with("/HEAD") && !row[2].is_empty())
        .map(|row| row[2])
        .collect();
    if mains.is_empty() {
        mains = rows
            .iter()
            .map(|row| row[0])
            .filter(|name| {
                matches!(
                    *name,
                    "refs/remotes/origin/main" | "refs/remotes/origin/master"
                )
            })
            .collect();
    }
    let mut branches = Vec::new();
    for row in &rows {
        let name = if let Some(name) = row[0].strip_prefix("refs/heads/") {
            name
        } else if mains.contains(&row[0]) {
            row[0].trim_start_matches("refs/remotes/")
        } else {
            continue;
        };
        branches.push(json!({"name": name, "rev": row[1]}));
    }
    let named = |name: &str| branches.iter().any(|b| b["name"] == name);
    let main = mains
        .first()
        .map(|name| name.trim_start_matches("refs/remotes/").to_owned())
        .or_else(|| {
            ["main", "master"]
                .into_iter()
                .find(|name| named(name))
                .map(str::to_owned)
        })
        .or_else(|| {
            // The branch that is checked out.
            let head = git(repo, &["symbolic-ref", "-q", "HEAD"])?;
            Some(head.trim().strip_prefix("refs/heads/")?.to_owned())
        });
    Some(json!({"main": main, "branches": branches}))
}

/// The changed files as the page reads them, from what `git diff` prints with
/// `--name-status` and `--numstat`. Each has a letter for what was done to it
/// (`A`dded, `M`odified, `D`eleted, `R`enamed), its path, the lines put in
/// and taken out, and its old path if it was renamed.
fn changes(status: &str, counts: &str) -> Vec<Value> {
    // The lines put in and taken out, by the path a file has now.
    let mut lines: HashMap<&str, (u64, u64)> = HashMap::new();
    let mut fields = counts.split('\0');
    while let Some(field) = fields.next() {
        let mut parts = field.splitn(3, '\t');
        let (Some(put), Some(taken), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        // For a renamed file the path is empty, and the old and the new one
        // follow as two more fields.
        let path = if path.is_empty() {
            fields.next();
            fields.next().unwrap_or("")
        } else {
            path
        };
        // For a file that is not text Git writes dashes instead of numbers.
        lines.insert(path, (put.parse().unwrap_or(0), taken.parse().unwrap_or(0)));
    }
    let mut files = Vec::new();
    let mut fields = status.split('\0');
    while let Some(what) = fields.next() {
        let Some(kind) = what.chars().next() else {
            continue;
        };
        let Some(first) = fields.next() else {
            break;
        };
        let (path, was) = if matches!(kind, 'R' | 'C') {
            (fields.next().unwrap_or(""), Some(first))
        } else {
            (first, None)
        };
        let (put, taken) = lines.get(path).copied().unwrap_or((0, 0));
        // To the page a copy is a new file like any other.
        let (kind, was) = if kind == 'C' {
            ('A', None)
        } else {
            (kind, was)
        };
        files.push(json!([kind.to_string(), path, put, taken, was]));
    }
    files
}

/// What the commit `to` changed since it parted from `from`: a branch against
/// the branch it was cut from, or a commit against the one before it. `base`
/// is the commit where the two parted. The files are compared between `base`
/// and `to`, so that later work on `from` does not show up. Nothing if there
/// are no such commits.
pub fn between(repo: &str, from: &str, to: &str) -> Option<Value> {
    // Two commits without a common past are compared directly.
    let base = git(repo, &["merge-base", from, to])
        .map(|base| base.trim().to_owned())
        .filter(|base| is_commit_name(base))
        .unwrap_or_else(|| from.to_owned());
    let count = |a: &str, b: &str| {
        git(repo, &["rev-list", "--count", &format!("{a}..{b}")])
            .and_then(|n| n.trim().parse::<u64>().ok())
            .unwrap_or(0)
    };
    // The attributes of a repository may call a source file binary, to keep it
    // out of the diffs that people read, and Git would not count its lines then.
    // So the attributes are read from a tree with nothing in it. A Git from
    // before 2.41 cannot do that and is asked without.
    let diff = |how: &str| {
        let ask = ["diff", "-M", "-l20000", "-z", how, &base, to];
        let bare = [&["--attr-source", NOTHING], &ask[..]].concat();
        git(repo, &bare).or_else(|| git(repo, &ask))
    };
    let (status, counts) = (diff("--name-status")?, diff("--numstat")?);
    Some(json!({
        "to": to,
        "base": base,
        "ahead": count(&base, to),
        "behind": count(&base, from),
        "files": changes(&status, &counts),
    }))
}

#[test]
fn what_lies_between_two_commits() {
    let status =
        "M\0src/a.rs\0A\0src/new file.rs\0D\0src/gone.rs\0R087\0src/old.rs\0src/moved.rs\0";
    let counts = "3\t1\tsrc/a.rs\x0040\t0\tsrc/new file.rs\x000\t12\tsrc/gone.rs\x002\t5\t\0src/old.rs\0src/moved.rs\0-\t-\tlogo.png\0";
    assert_eq!(
        changes(status, counts),
        vec![
            json!(["M", "src/a.rs", 3, 1, null]),
            json!(["A", "src/new file.rs", 40, 0, null]),
            json!(["D", "src/gone.rs", 0, 12, null]),
            json!(["R", "src/moved.rs", 2, 5, "src/old.rs"]),
        ]
    );
}

//! Parsing a version of a file with the help of the version before it.
//!
//! Playing the past needs every version that a file ever had, and most
//! commits change only a few lines of it. Tree-sitter can start from the
//! syntax tree of the version before. It is told which lines were replaced,
//! and then parses only what they touch.
//!
//! For code without syntax errors this gives the same tree as parsing the
//! whole text. Where there is an error the parser guesses how to go on, and
//! the guess may depend on the tree it started from. So a version with an
//! error is parsed from the beginning, and so is the one after it.

use std::hash::{Hash, Hasher};
use tree_sitter::{InputEdit, ParseOptions, ParseState, Parser, Point, Tree};

/// A version that was read: its text, as the parser was given it.
pub struct Before {
    text: Vec<u8>,
    tree: Tree,
}

/// The syntax tree of a text, found with the help of the version `before` it
/// if there is one, or nothing if the parser gave it up. If `more` versions
/// follow, this one is put in its place.
pub fn parse(
    parser: &mut Parser,
    text: &[u8],
    before: &mut Option<Before>,
    more: bool,
) -> Option<Tree> {
    let sound = |tree: &Tree| !tree.root_node().has_error();
    let known = before.take().filter(|before| {
        parser
            .language()
            .is_some_and(|by| *by == *before.tree.language())
    });
    let tree = known
        .and_then(
            |Before {
                 text: old,
                 mut tree,
             }| {
                for edit in edits(&old, text)? {
                    tree.edit(&edit);
                }
                within_reason(parser, text, Some(&tree))
            },
        )
        .filter(sound)
        .or_else(|| within_reason(parser, text, None))?;
    if more && sound(&tree) {
        *before = Some(Before {
            text: text.to_vec(),
            tree: tree.clone(),
        });
    }
    Some(tree)
}

/// Parses a text, or gives it up. Where it has errors, a parser follows many
/// guesses at once, and a few lines of Kotlin can keep it busy for hours. Its
/// steps are counted and not its time, so that the same text always gives the
/// same city. The files of real projects take up to 3 steps for each byte.
fn within_reason(parser: &mut Parser, text: &[u8], before: Option<&Tree>) -> Option<Tree> {
    // The parser reports after every 100 steps.
    let mut left = 1_000 + text.len() / 10;
    let mut enough = |_: &ParseState| {
        left -= 1;
        left == 0
    };
    let tree = parser.parse_with_options(
        &mut |at, _| text.get(at..).unwrap_or_default(),
        before,
        Some(ParseOptions::new().progress_callback(&mut enough)),
    );
    if tree.is_none() {
        // Otherwise it would go on with this text when it is given the next.
        parser.reset();
    }
    tree
}

/// Where each line begins, and the end of the last.
fn lines(text: &[u8]) -> Vec<usize> {
    let mut at = vec![0];
    at.extend(memchr::memchr_iter(b'\n', text).map(|i| i + 1));
    if at.last() != Some(&text.len()) {
        at.push(text.len());
    }
    at
}

/// The edits that turn the old text into the new one, from the last place to
/// the first, so that none of them moves the place of one still to come.
/// Nothing if so much is different that the file is better parsed whole.
fn edits(old: &[u8], new: &[u8]) -> Option<Vec<InputEdit>> {
    // Where the lines of the old text begin, and those of the new one.
    let (a, b) = (lines(old), lines(new));
    let hashes = |text: &[u8], at: &[usize]| -> Vec<u64> {
        let line = |ends: &[usize]| {
            let mut hasher = crate::quick::Quick::default();
            text[ends[0]..ends[1]].hash(&mut hasher);
            hasher.finish()
        };
        at.windows(2).map(line).collect()
    };
    let runs = runs(&hashes(old, &a), &hashes(new, &b))?;
    let edit = |&(from, to, start, end): &(usize, usize, usize, usize)| {
        // The end of a text is on a line of its own only if a newline comes
        // before it.
        let point = |text: &[u8], ends: &[usize], line: usize| {
            let at = ends[line];
            if line > 0 && at == text.len() && text[at - 1] != b'\n' {
                return Point::new(line - 1, at - ends[line - 1]);
            }
            Point::new(line, 0)
        };
        let begin = point(old, &a, from);
        let stop = point(new, &b, end);
        // Edits are applied from the end, so everything before this place is
        // still old, and the new lines begin at the old position.
        let more = stop.row - point(new, &b, start).row;
        InputEdit {
            start_byte: a[from],
            old_end_byte: a[to],
            new_end_byte: a[from] + (b[end] - b[start]),
            start_position: begin,
            old_end_position: point(old, &a, to),
            new_end_position: Point::new(
                begin.row + more,
                if more == 0 {
                    begin.column + (b[end] - b[start])
                } else {
                    stop.column
                },
            ),
        }
    };
    Some(runs.iter().rev().map(edit).collect())
}

/// How many lines may be taken out and put in together. With more of them
/// the file is parsed from the beginning.
const MOST: usize = 400;

/// The runs of lines in which two lists differ: from where to where in `a`,
/// and what stands there in `b`. This is the algorithm of Myers, which `diff`
/// uses too, and it finds the fewest lines that can be taken out and put in.
///
/// A way through both lists takes a line out of `a`, puts one of `b` in, or
/// passes a line that is the same in both. Ways are told apart by their `k`:
/// how many more lines of `a` than of `b` they have passed. For a growing
/// number `d` of changes, the search notes how far into `a` the best way of
/// each `k` has come, until one of them is at the end of both lists.
fn runs(a: &[u64], b: &[u64]) -> Option<Vec<(usize, usize, usize, usize)>> {
    // Lines that are the same at both ends are left out of the search.
    let same =
        |pairs: &mut dyn Iterator<Item = (&u64, &u64)>| pairs.take_while(|(a, b)| a == b).count();
    let head = same(&mut a.iter().zip(b));
    let (a, b) = (&a[head..], &b[head..]);
    let tail = same(&mut a.iter().rev().zip(b.iter().rev()));
    let (a, b) = (&a[..a.len() - tail], &b[..b.len() - tail]);
    let (n, m) = (a.len() as isize, b.len() as isize);
    if n.abs_diff(m) > MOST {
        return None;
    }
    /// Stands for a way that does not exist.
    const NONE: isize = isize::MIN / 2;
    // The way of `k` goes on from one of its two neighbours, by taking a line
    // out from the one with a smaller `k` or by putting a line in from the
    // one with a larger. Returns how far the better one comes, and whether
    // that puts a line in.
    let step = |k: isize, smaller: isize, larger: isize| {
        let within = |x: isize| if x > n || x - k > m || x < 0 { NONE } else { x };
        let (out, put) = (within(smaller + 1), within(larger));
        if put > out { (put, true) } else { (out, false) }
    };
    // How far the way of each `k` has come. `k` may be negative, so its place
    // is counted from the middle.
    let middle = MOST as isize + 1;
    let mut far = vec![NONE; 2 * MOST + 3];
    // What `far` was before each `d`, to find the way back.
    let mut passed: Vec<Vec<isize>> = Vec::new();
    'found: {
        for d in 0..=MOST as isize {
            passed.push(far[(middle - d) as usize..=(middle + d) as usize].to_vec());
            for k in (-d..=d).step_by(2) {
                let at = (middle + k) as usize;
                let mut x = match d {
                    0 => 0,
                    _ => step(k, far[at - 1], far[at + 1]).0,
                };
                while x >= 0 && x < n && x - k < m && a[x as usize] == b[(x - k) as usize] {
                    x += 1;
                }
                far[at] = x;
                if x == n && x - k == m {
                    break 'found;
                }
            }
        }
        return None;
    }
    // The way that came to the end is followed back to its beginning. Changes
    // that touch each other become one run.
    let mut runs: Vec<(usize, usize, usize, usize)> = Vec::new();
    let (mut x, mut y) = (n, m);
    for d in (1..passed.len() as isize).rev() {
        let before = &passed[d as usize];
        let far = |k: isize| before.get((k + d) as usize).copied().unwrap_or(NONE);
        let k = x - y;
        let (_, put) = step(k, far(k - 1), far(k + 1));
        let from = if put { k + 1 } else { k - 1 };
        // Where the change began and where it ended.
        let (px, py) = (far(from), far(from) - from);
        let (ex, ey) = if put { (px, py + 1) } else { (px + 1, py) };
        let run = [px, ex, py, ey].map(|at| at as usize + head);
        match runs.last_mut() {
            Some(last) if last.0 == run[1] && last.2 == run[3] => {
                (last.0, last.2) = (run[0], run[2])
            }
            _ => runs.push((run[0], run[1], run[2], run[3])),
        }
        (x, y) = (px, py);
    }
    runs.reverse();
    Some(runs)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Without a limit this short text would take hours.
    #[test]
    fn a_text_that_leads_the_parser_astray_is_given_up() {
        let mut parser = Parser::new();
        parser
            .set_language(&tree_sitter_kotlin_ng::LANGUAGE.into())
            .unwrap();
        let member = "  override val a: List<A>\n    get() = this@o.b.map { l.get(it) }\n\n";
        let astray = format!("{{a()\na\n$ }}\n\n{}", member.repeat(20));
        assert!(parse(&mut parser, astray.as_bytes(), &mut None, false).is_none());
        // The parser is as good as new after it.
        let tree = parse(&mut parser, b"fun run() {}", &mut None, false).unwrap();
        assert!(!tree.root_node().has_error());
    }

    /// A text is changed at random again and again. The edits turn the old
    /// text into the new one, and the tree is the same as that of parsing the
    /// new text whole.
    #[test]
    fn parsed_after_another_version_as_parsed_whole() {
        let line = |n: u32| match n % 7 {
            0 => format!("export function f{n}(a: number) {{ return a + {n}; }}\n"),
            1 => format!("const c{n} = `a${{f{n}(2)}}\nb`;\n"),
            2 => format!("class K{n} extends B {{ m() {{ this.x.y({n}); }} }}\n"),
            3 => "\n".to_owned(),
            4 => format!("/* {n}\n */ x{n}(() => {{ y(); }});\n"),
            5 => format!("let v{n}: Map<string, number>\n"),
            _ => format!("if (a < b) {{ go({n}) }} else {{ stop() }}\n"),
        };
        let mut seed = 7u32;
        let mut next = |below: usize| {
            seed = seed.wrapping_mul(1103515245).wrapping_add(12345);
            (seed >> 16) as usize % below
        };
        let mut parser = Parser::new();
        let grammar = tree_sitter_typescript::LANGUAGE_TYPESCRIPT;
        parser.set_language(&grammar.into()).unwrap();
        let mut all: Vec<String> = (0..60).map(line).collect();
        let mut before = None;
        let mut taken = 0;
        for round in 0..200u32 {
            for _ in 0..next(5) {
                let at = next(all.len() + 1);
                match next(3) {
                    0 => all.insert(at, line(1000 + round)),
                    1 if at < all.len() && all.len() > 9 => drop(all.remove(at)),
                    _ if at < all.len() => all[at] = line(9000 + round * 3),
                    _ => {}
                }
            }
            let mut text = all.concat();
            if round % 3 == 0 {
                text = text.trim_end().to_owned();
            }
            if let Some(Before { text: old, .. }) = &before {
                // The place of an edit in the new text is moved by the edits
                // that come before it in the text.
                let edits = edits(old, text.as_bytes()).unwrap();
                taken += edits.len();
                let mut made = old.clone();
                let mut moved: isize = edits
                    .iter()
                    .map(|edit| edit.new_end_byte as isize - edit.old_end_byte as isize)
                    .sum();
                for edit in &edits {
                    moved -= edit.new_end_byte as isize - edit.old_end_byte as isize;
                    let at = |byte: usize| (byte as isize + moved) as usize;
                    let put = &text.as_bytes()[at(edit.start_byte)..at(edit.new_end_byte)];
                    made.splice(edit.start_byte..edit.old_end_byte, put.iter().copied());
                }
                assert_eq!(String::from_utf8(made).unwrap(), text);
            }
            let tree = parse(&mut parser, text.as_bytes(), &mut before, true).unwrap();
            let whole = parser.parse(&text, None).unwrap();
            assert!(!whole.root_node().has_error());
            let mut ways = (tree.walk(), whole.walk());
            loop {
                let (a, b) = (ways.0.node(), ways.1.node());
                assert_eq!((a.kind(), a.range()), (b.kind(), b.range()));
                if ways.0.goto_first_child() {
                    assert!(ways.1.goto_first_child());
                    continue;
                }
                assert!(!ways.1.goto_first_child());
                let on = loop {
                    let on = ways.0.goto_next_sibling();
                    assert_eq!(on, ways.1.goto_next_sibling());
                    if on || !ways.0.goto_parent() {
                        break on;
                    }
                    ways.1.goto_parent();
                };
                if !on {
                    break;
                }
            }
        }
        assert!(taken > 100);
    }
}

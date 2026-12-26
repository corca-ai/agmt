//! What the grammar of Kotlin does not know yet, written so that it does.
//!
//! One such place can cost the outline of a whole file. Only bytes are replaced,
//! so everything keeps its place, and all names are read from the text as it is.

/// What may follow the `context(...)` of a declaration. After a call of a
/// function `context` something else follows, mostly a brace.
const DECLARES: [&str; 18] = [
    "fun",
    "val",
    "var",
    "class",
    "interface",
    "suspend",
    "inline",
    "infix",
    "operator",
    "override",
    "public",
    "private",
    "internal",
    "protected",
    "abstract",
    "open",
    "tailrec",
    "context",
];

/// The text as the parser is given it.
pub fn known(s: &str) -> Vec<u8> {
    let mut result = s.as_bytes().to_vec();
    let word = |c: char| c.is_alphanumeric() || c == '_';
    // `context(raise: Raise<E>) fun run()`, and the same before the type of a function.
    // A function may be called `context` itself, and be declared or called in front of
    // another declaration: `fun context(name: String)` or `context(name)`.
    for (at, name) in s.match_indices("context(") {
        let Some(length) = closing(&s[at + name.len()..]) else {
            continue;
        };
        let end = at + name.len() + length + 1;
        let before = s[..at].trim_end();
        let declared =
            before.ends_with("fun") || (before.ends_with('>') && !before.ends_with("->"));
        let given = s[at + name.len()..].trim_start();
        let parameter = given.starts_with(char::is_uppercase)
            || given.trim_start_matches(word).trim_start().starts_with(':');
        let rest = s[end..].trim_start();
        let next = rest.split(|c| !word(c)).next().unwrap_or("");
        let typed = s[end..].starts_with(' ') && next.starts_with(char::is_uppercase);
        if !s[..at].ends_with(|c| word(c) || c == '.')
            && !declared
            && parameter
            && (rest.starts_with(['@', '(']) || typed || DECLARES.contains(&next))
        {
            blank(&mut result[at..end]);
        }
    }
    // `is Circle if x.round ->` in a `when`. With a comma it has two conditions,
    // and after `else` only the second is left.
    for (at, _) in s.match_indices(" if ") {
        let line = s[..at].rfind('\n').map_or(0, |end| end + 1);
        let before = s[line..at].trim();
        let rest = s[at + 4..].lines().next().unwrap_or("");
        let Some((guard, _)) = rest.split_once("->") else {
            continue;
        };
        let whole = guard.matches('(').count() == guard.matches(')').count();
        let other = before.is_empty() || before.contains(['=', '{']) || before.contains("->");
        if other || guard.contains('{') || !whole {
            continue;
        }
        if before == "else" {
            blank(&mut result[at - 4..at + 3]);
        } else {
            result[at..at + 3].copy_from_slice(b" , ");
        }
    }
    // `{ [key, value] -> ... }` and `val [key, value] = ...` take apart what
    // `(key, value)` does. In front of a comma it may also be a list that is given to
    // an annotation: `@A(1, [B, C], 2)`.
    let before = ["{", ",", "val", "for ("];
    let after = |rest: &str| {
        [" ->", " =", " in "]
            .iter()
            .any(|next| rest.starts_with(next))
            || (rest.starts_with(',') && rest.lines().next().is_some_and(|l| l.contains("->")))
    };
    for (at, _) in s.match_indices(']') {
        let names = |c| word(c) || " ,:".contains(c);
        if let Some(head) = s[..at].trim_end_matches(names).strip_suffix('[')
            && before.iter().any(|end| head.trim_end().ends_with(end))
            && after(&s[at + 1..])
        {
            result[head.len()] = b'(';
            result[at] = b')';
        }
    }
    // `suspend { ... }` is a call of a function to the grammar, and a `get` between
    // two values the beginning of a getter.
    for (at, _) in s.match_indices("suspend {") {
        blank(&mut result[at..at + 7]);
    }
    // After an annotation this keeps `open class Store protected constructor()` from
    // being read as a class.
    for (at, _) in s.match_indices("protected constructor(") {
        blank(&mut result[at..at + 9]);
    }
    for (at, _) in s.match_indices("} get ") {
        result[at + 2] = b'_';
    }
    dollars(s, &mut result);
    ended(s, &mut result);
    result
}

/// Blanks the `$$` before a string, `$$"{ "$ref": 1 }"`, and every `$` in it that
/// does not begin a value there, for which it takes as many as before the string.
fn dollars(s: &str, result: &mut [u8]) {
    let mut from = 0;
    while let Some(at) = s[from..].find("$$").map(|at| from + at) {
        let count = s[at..].bytes().take_while(|b| *b == b'$').count();
        from = at + count;
        let quote = if s[from..].starts_with("\"\"\"") {
            "\"\"\""
        } else {
            "\""
        };
        if !s[from..].starts_with(quote) {
            continue;
        }
        let start = from + quote.len();
        let ends = |(end, _): &(usize, &str)| quote.len() > 1 || !s[..start + end].ends_with('\\');
        let Some((length, _)) = s[start..].match_indices(quote).find(ends) else {
            return;
        };
        blank(&mut result[at..from]);
        from = start + length + quote.len();
        for run in result[start..start + length].chunk_by_mut(|a, b| a == b) {
            if run[0] == b'$' && run.len() < count {
                blank(run);
            }
        }
    }
}

/// Blanks an annotation that the text breaks off at, as `@Test` without a newline
/// after it. To see what is annotated, the grammar looks for the space after it
/// and never stops at the end of the text.
fn ended(s: &str, result: &mut [u8]) {
    let line = s.rfind('\n').map_or(0, |at| at + 1);
    for (at, _) in s[line..].match_indices('@') {
        let begins = !matches!(s[..line + at].chars().next_back(), Some(c) if !c.is_whitespace());
        // Spaces between its parentheses belong to it.
        let mut within = false;
        let ends = s[line + at..].bytes().any(|byte| {
            within = byte == b'(' || (within && byte != b')');
            !within && byte.is_ascii_whitespace()
        });
        if begins && !ends {
            blank(&mut result[line + at..]);
            break;
        }
    }
}

/// Where the parenthesis is closed in which this text stands, if that is near. In a
/// broken file with many that are never closed, all of it would be read for each.
fn closing(s: &str) -> Option<usize> {
    let mut depth = 1;
    s.bytes().take(1_000).position(|b| {
        depth += i32::from(b == b'(') - i32::from(b == b')');
        depth == 0
    })
}

/// Replaces everything but the ends of lines by spaces.
fn blank(bytes: &mut [u8]) {
    for byte in bytes.iter_mut().filter(|byte| **byte != b'\n') {
        *byte = b' ';
    }
}

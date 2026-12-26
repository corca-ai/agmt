//! The local server. It hands out the page and the pieces of its cities, and
//! answers these questions about the repositories they were made from:
//!
//! - `/at`: the city as it was at a commit. The commits that a city is played
//!   through are written in numbers only. When someone stops at one of them
//!   to look into the files, its city is made here.
//! - `/refs`: the branches that can be compared (`compare.rs`).
//! - `/between`: what differs between two commits (`compare.rs`).
//! - `/past`: how far the making of the past has come. `POST` begins it.
//!
//! Source code leaves through this server, so requests are checked in
//! `answer_to` before anything is read for them.

use crate::compare;
use crate::git::is_commit_name;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Error, ErrorKind, Write},
    net::{IpAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

// The files of the page as `build.rs` put them into the program. They are
// served from there when the folder has only cities in it.
include!(concat!(env!("OUT_DIR"), "/page.rs"));

pub struct State {
    web: PathBuf,
    /// The answers of `/at` since the server began, by city and commit.
    made: Mutex<HashMap<(String, String), String>>,
    /// Held while a city is made. One is made at a time, since that takes
    /// every core there is.
    busy: Mutex<()>,
    /// The past of the city, if it can be asked for.
    past: Mutex<Option<Past>>,
}

/// The past of a city, which is made when someone asks for it.
pub struct Past {
    /// How many commits it would have.
    pub commits: usize,
    pub stage: Stage,
    /// Begins to make it and returns at once. It reports how that goes with
    /// `State::set_stage`.
    pub maker: Arc<dyn Fn(Arc<State>) + Send + Sync>,
}
#[derive(Clone, PartialEq)]
pub enum Stage {
    Unasked,
    /// What is being done, for how many commits it is done, and how many
    /// there are.
    Making(String, usize, usize),
    Made,
    Failed,
}
impl State {
    pub fn new(web: &Path, past: Option<Past>) -> Arc<State> {
        Arc::new(State {
            web: web.to_owned(),
            made: Mutex::new(HashMap::new()),
            busy: Mutex::new(()),
            past: Mutex::new(past),
        })
    }
    pub fn set_stage(&self, stage: Stage) {
        if let Some(past) = &mut *self.past.lock().unwrap() {
            past.stage = stage;
        }
    }
    /// Begins to make the past, unless it is made or being made already.
    pub fn make_past(self: &Arc<Self>) {
        let maker = {
            let mut past = self.past.lock().unwrap();
            let Some(past) = &mut *past else { return };
            if !matches!(past.stage, Stage::Unasked | Stage::Failed) {
                return;
            }
            past.stage = Stage::Making("read".into(), 0, past.commits);
            past.maker.clone()
        };
        maker(self.clone());
    }
}

/// The file that says where the repository of each city is. It lies beside
/// the list of cities and is not served, since its name begins with a dot.
fn places_file(web: &Path) -> PathBuf {
    web.join(".places.json")
}
fn places(web: &Path) -> Value {
    std::fs::read(places_file(web))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

/// Writes down where the repository of a city is, for `/at` to make the city
/// at another commit. The caller holds the `store::lock`.
pub fn note_place(web: &Path, name: &str, repo: &Path) {
    let mut all = places(web);
    let place = json!({"repo": repo});
    if all[name] == place {
        return;
    }
    all[name] = place;
    crate::store::replace(&places_file(web), &serde_json::to_vec(&all).unwrap()).ok();
}

/// Listens at an address of this computer, or says why that is not possible
/// and ends the program.
pub fn listen(bind: &str, port: u16) -> TcpListener {
    TcpListener::bind((bind, port)).unwrap_or_else(|error| {
        eprintln!("Could not listen at {bind}:{port}: {error}");
        std::process::exit(1)
    })
}

/// The address to open in a browser on this computer. Browsers draw with WebGPU
/// only at an address they trust, which `0.0.0.0` is not, though it stands for
/// all addresses of this computer.
pub fn address(bind: &str, listener: &TcpListener) -> String {
    let port = listener.local_addr().map_or(0, |at| at.port());
    let everywhere = bind.parse::<IpAddr>().is_ok_and(|at| at.is_unspecified());
    if everywhere {
        format!("http://localhost:{port}/")
    } else if bind.contains(':') {
        format!("http://[{bind}]:{port}/")
    } else {
        format!("http://{bind}:{port}/")
    }
}

/// Serves the cities in `web` until the program is stopped.
pub fn run(web: &Path, bind: &str, port: u16) -> ! {
    let listener = listen(bind, port);
    eprintln!("Serving {} at {}", web.display(), address(bind, &listener));
    answer(listener, State::new(web, None), false)
}

/// Whether a host is one of the names that only this computer has for itself.
/// A page of another site is never addressed by one of them.
pub fn is_this_computer(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<IpAddr>()
            .is_ok_and(|address| address.to_canonical().is_loopback())
}

/// How many connections are open at a time. A browser opens a few. Each takes
/// a thread and two open files, of which macOS gives a program 256.
const CONNECTIONS: usize = 100;

/// Answers all requests. With `local_only`, those are refused that do not
/// address this computer by one of its own names. Another site could
/// otherwise point its own domain at this computer, and its page would be
/// allowed to read what the server answers.
pub fn answer(listener: TcpListener, state: Arc<State>, local_only: bool) -> ! {
    let port = listener.local_addr().map_or(0, |at| at.port());
    let local_port = local_only.then_some(port);
    // Every connection holds a copy, so that the copies count them.
    let open = Arc::new(());
    for stream in listener.incoming() {
        let Ok(stream) = stream else {
            // Too many files are open, for example. The next try would fail
            // at once too, and keep a processor busy.
            std::thread::sleep(Duration::from_millis(20));
            continue;
        };
        if Arc::strong_count(&open) > CONNECTIONS {
            continue;
        }
        let (state, open) = (state.clone(), open.clone());
        std::thread::spawn(move || {
            let _open = open;
            // An error means that the browser is gone, and nobody is left to
            // be told.
            let _ = talk(stream, &state, local_port);
        });
    }
    std::process::exit(0)
}

struct Request {
    method: String,
    path: String,
    query: String,
    host: Option<String>,
    origin: Option<String>,
    /// Whether the connection ends after the answer.
    last: bool,
}

/// How long a request may take to arrive, and how long a connection may be
/// idle. It is closed then, so that its thread ends.
const PATIENCE: Duration = Duration::from_secs(20);

/// The most bytes a request may have before its body. All programs on this
/// computer share the cookies of `localhost`, which can be some hundred
/// thousand bytes.
const LONGEST: usize = 1 << 20;

/// Reads a request up to its body. Nothing if the connection ends before.
fn head(reader: &mut impl BufRead) -> std::io::Result<Option<String>> {
    let mut head = Vec::new();
    let mut began = None;
    loop {
        let new = reader.fill_buf()?;
        if new.is_empty() {
            return Ok(None);
        }
        let began = began.get_or_insert_with(Instant::now);
        let end = memchr::memchr(b'\n', new).map_or(new.len(), |at| at + 1);
        head.extend_from_slice(&new[..end]);
        reader.consume(end);
        if head.ends_with(b"\n\r\n") || head.ends_with(b"\n\n") {
            // A cookie may be any bytes.
            return Ok(Some(String::from_utf8_lossy(&head).into_owned()));
        }
        if head.len() > LONGEST || began.elapsed() > PATIENCE {
            return Err(Error::from(ErrorKind::InvalidData));
        }
    }
}
impl Request {
    fn new(head: &str) -> Request {
        let mut lines = head.lines();
        let first = lines.next().unwrap_or("");
        let mut words = first.split_whitespace();
        let (method, target) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let mut request = Request {
            method: method.to_owned(),
            path: path.to_owned(),
            query: query.to_owned(),
            host: None,
            origin: None,
            last: words.next() == Some("HTTP/1.0"),
        };
        for line in lines {
            let line = line.to_ascii_lowercase();
            let Some((name, value)) = line.split_once(':') else {
                continue;
            };
            let value = value.trim();
            match name {
                "host" => request.host = Some(value.to_owned()),
                "origin" => request.origin = Some(value.to_owned()),
                "connection" => request.last |= value == "close",
                // The body of a request is not read. The next request would
                // begin somewhere after it, so the connection ends.
                "content-length" => request.last |= value != "0",
                "transfer-encoding" => request.last = true,
                _ => {}
            }
        }
        request
    }
    /// Whether it addresses this computer by one of its own names.
    fn is_local(&self, port: u16) -> bool {
        let Some(host) = &self.host else { return false };
        let name = match host.strip_suffix(&format!(":{port}")) {
            Some(name) => name,
            // Browsers leave out the port if it is the usual one.
            None if port == 80 => host,
            None => return false,
        };
        let bare = name
            .strip_prefix('[')
            .and_then(|name| name.strip_suffix(']'));
        is_this_computer(bare.unwrap_or(name))
    }
    /// Whether no page of another origin sent it. Browsers name the origin
    /// with every `POST`.
    fn is_same_origin(&self) -> bool {
        let Some(origin) = &self.origin else {
            return true;
        };
        let from = origin.split_once("://").map(|(_, from)| from);
        from == Some(self.host.as_deref().unwrap_or(""))
    }
    /// The values in the query, by their names. The page writes a space in them
    /// as a plus.
    fn values(&self) -> HashMap<&str, String> {
        self.query
            .split('&')
            .filter_map(|pair| pair.split_once('='))
            .map(|(name, value)| (name, decoded(&value.replace('+', " ")).unwrap_or_default()))
            .collect()
    }
}

/// Replaces `%41` and the like by what they stand for. Nothing if the result
/// is not text.
fn decoded(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let digit = |at: usize| char::from(*bytes.get(at)?).to_digit(16);
            out.push((digit(i + 1)? * 16 + digit(i + 2)?) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

struct Answer {
    status: &'static str,
    kind: &'static str,
    /// Whether the browser may keep it for ever.
    keep: bool,
    body: Vec<u8>,
}
impl Answer {
    fn error(status: &'static str, why: &str) -> Answer {
        Answer {
            status,
            kind: "text/plain; charset=utf-8",
            keep: false,
            body: why.as_bytes().to_vec(),
        }
    }
    fn json(json: String) -> Answer {
        Answer {
            status: "200 OK",
            kind: "application/json",
            keep: false,
            body: json.into_bytes(),
        }
    }
}

/// Answers the requests of one connection, one after the other.
fn talk(mut stream: TcpStream, state: &Arc<State>, local_port: Option<u16>) -> std::io::Result<()> {
    stream.set_read_timeout(Some(PATIENCE))?;
    // A browser that is busy may leave an answer waiting for a while.
    stream.set_write_timeout(Some(3 * PATIENCE))?;
    stream.set_nodelay(true).ok();
    let mut reader = BufReader::new(stream.try_clone()?);
    while let Some(head) = head(&mut reader)? {
        let request = Request::new(&head);
        let answer = answer_to(&request, state, local_port);
        let cache = if answer.keep {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        let connection = if request.last { "close" } else { "keep-alive" };
        // The two headers for cross-origin isolation allow the page to share
        // memory with its workers. The worker that finds the streets needs
        // that to wait for its helpers (`ui/cityFarm.ts`).
        let head = format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: {cache}\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Opener-Policy: same-origin\r\nCross-Origin-Embedder-Policy: require-corp\r\nConnection: {connection}\r\n\r\n",
            answer.status,
            answer.kind,
            answer.body.len(),
        );
        stream.write_all(head.as_bytes())?;
        if request.method != "HEAD" {
            stream.write_all(&answer.body)?;
        }
        stream.flush()?;
        if request.last {
            break;
        }
    }
    Ok(())
}

/// Checks who asks, and then chooses what answers. `local_port` is the port
/// of the server if it answers only requests that address this computer.
fn answer_to(request: &Request, state: &Arc<State>, local_port: Option<u16>) -> Answer {
    let allowed = local_port.is_none_or(|port| request.is_local(port));
    let (method, path) = (request.method.as_str(), request.path.as_str());
    let make = method == "POST" && path == "/past" && allowed && request.is_same_origin();
    if !make && method != "GET" && method != "HEAD" {
        return Answer::error("405 Method Not Allowed", "only GET");
    }
    if !allowed {
        return Answer::error(
            "403 Forbidden",
            "not asked for by a name of this computer, such as localhost",
        );
    }
    if !["/past", "/at", "/refs", "/between"].contains(&path) {
        return file(state, path, &request.query);
    }
    // Only cities that were made here have a repository, so no other folder
    // can be asked for. A page may also still show the city of another server
    // that was at this address before.
    let values = request.values();
    let city = values.get("city").map_or("", String::as_str);
    let places = places(&state.web);
    let Some(repo) = places[city]["repo"].as_str() else {
        return Answer::error("404 Not Found", "no such city");
    };
    let commit = |name| values.get(name).filter(|value| is_commit_name(value));
    match (path, commit("rev"), commit("from"), commit("to")) {
        ("/past", ..) => past(state, make),
        ("/refs", ..) => refs(repo),
        ("/at", Some(rev), ..) => at(state, repo, city, rev),
        ("/between", _, Some(from), Some(to)) => between(repo, from, to),
        _ => Answer::error(
            "400 Bad Request",
            "a commit is asked for by its name of 40 digits",
        ),
    }
}

/// How far the past of the city has come. With `make` it is begun.
fn past(state: &Arc<State>, make: bool) -> Answer {
    if make {
        state.make_past();
    }
    let past = state.past.lock().unwrap();
    let Some(past) = &*past else {
        return Answer::error("404 Not Found", "no past can be asked for");
    };
    let (stage, what, done, all) = match &past.stage {
        Stage::Unasked => ("unasked", "", 0, 0),
        Stage::Making(what, done, all) => ("making", what.as_str(), *done, *all),
        Stage::Made => ("made", "", 0, 0),
        Stage::Failed => ("failed", "", 0, 0),
    };
    let told = json!({
        "commits": past.commits,
        "stage": stage,
        "what": what,
        "done": done,
        "all": all,
    });
    Answer::json(told.to_string())
}

fn refs(repo: &str) -> Answer {
    match compare::branches(repo) {
        Some(branches) => Answer::json(branches.to_string()),
        None => Answer::error(
            "500 Internal Server Error",
            "the branches could not be read",
        ),
    }
}

fn between(repo: &str, from: &str, to: &str) -> Answer {
    match compare::between(repo, from, to) {
        Some(changes) => Answer::json(changes.to_string()),
        None => Answer::error("404 Not Found", "the commits could not be compared"),
    }
}

/// The city as it was at a commit: where its record and its pieces are.
fn at(state: &State, repo: &str, city: &str, rev: &str) -> Answer {
    let key = (city.to_owned(), rev.to_owned());
    let known = || {
        let made = state.made.lock().unwrap().get(&key).cloned();
        made.filter(|made| renewed(&state.web, made))
    };
    if let Some(made) = known() {
        return Answer::json(made);
    }
    let _one = state.busy.lock().unwrap();
    // Another request may have made the same city while this one waited.
    if let Some(made) = known() {
        return Answer::json(made);
    }
    let Some(made) = make_city(&state.web, repo, city, rev) else {
        return Answer::error("500 Internal Server Error", "the city could not be made");
    };
    // The cities of commits that nobody has looked at for a few days go.
    crate::store::tidy(&state.web);
    // The answers are small, but a server may run for weeks.
    let mut all = state.made.lock().unwrap();
    if all.len() > 256 {
        all.clear();
    }
    all.insert(key, made.clone());
    Answer::json(made)
}

/// Whether all pieces of a city that was made before are still there. They
/// count as new from now on, so that none of them is cleared away while the
/// page loads the others.
fn renewed(web: &Path, made: &str) -> bool {
    let Ok(made) = serde_json::from_str::<Value>(made) else {
        return false;
    };
    let packs = made["packs"].as_array().into_iter().flatten();
    packs
        .chain([&made["main"]])
        .filter_map(Value::as_str)
        .all(|piece| crate::store::renew(&web.join(piece)))
}

/// Runs this program once more to make the city of a commit, and returns what
/// it prints about it. Only the memory of that process grows, and it ends.
fn make_city(web: &Path, repo: &str, city: &str, rev: &str) -> Option<String> {
    let run = std::process::Command::new(std::env::current_exe().ok()?)
        .arg(repo)
        .args(["--rev", rev, "--name", city, "--unlisted"])
        .current_dir(web.parent()?)
        .output();
    let out = match run {
        Ok(out) => out,
        Err(error) => {
            eprintln!("{city} at {rev}: {error}");
            return None;
        }
    };
    let made = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if !out.status.success() || !renewed(web, &made) {
        let why = String::from_utf8_lossy(&out.stderr);
        eprintln!("{city} at {rev}: {}", why.trim());
        return None;
    }
    Some(made)
}

/// A file of the page or a piece of a city.
fn file(state: &State, path: &str, query: &str) -> Answer {
    let Some(path) = decoded(path) else {
        return Answer::error("400 Bad Request", "bad path");
    };
    let mut found = state.web.clone();
    for part in path.split('/').filter(|part| !part.is_empty()) {
        // Nothing outside the folder is served, and no hidden file in it. A
        // backslash separates folders on Windows, `C:` begins a path on another
        // disk there, and `PLACES~1` can be a short name of a hidden file.
        if part.starts_with('.') || part.contains(['\\', ':', '~']) {
            return Answer::error("404 Not Found", "not found");
        }
        found.push(part);
    }
    if found.is_dir() {
        found.push("index.html");
    }
    let body = match std::fs::read(&found) {
        Ok(body) => body,
        Err(_) => {
            let name = match path.trim_matches('/') {
                "" => "index.html",
                name => name,
            };
            let Some((name, body)) = PAGE.iter().find(|(own, _)| *own == name) else {
                return Answer::error("404 Not Found", "not found");
            };
            found = PathBuf::from(name);
            body.to_vec()
        }
    };
    // The name of a piece is made from its content, and the page asks for its
    // own script with a hash of it. Neither ever changes under its name.
    let keep = path.trim_start_matches('/').starts_with("packs/") || query.starts_with("v=");
    Answer {
        status: "200 OK",
        kind: kind(&found),
        keep,
        body,
    }
}

/// The type of content that a file has by its extension.
fn kind(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "txt" => "text/plain; charset=utf-8",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

#[test]
fn values_are_read_as_the_page_writes_them() {
    // The page writes some with `URLSearchParams` and some with
    // `encodeURIComponent`.
    let request = Request::new("GET /refs?city=old+c%2B%2B&rev=a%20b HTTP/1.1\r\n\r\n");
    let values = request.values();
    assert_eq!(values["city"], "old c++");
    assert_eq!(values["rev"], "a b");
}

#[test]
fn a_browser_is_sent_to_an_address_it_trusts() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    for (bind, host) in [
        ("0.0.0.0", "localhost"),
        ("::", "localhost"),
        ("::1", "[::1]"),
        ("127.0.0.1", "127.0.0.1"),
    ] {
        assert_eq!(address(bind, &listener), format!("http://{host}:{port}/"));
    }
}

#[test]
fn names_of_this_computer() {
    for host in ["localhost", "LOCALHOST", "127.0.0.1", "127.0.0.2", "::1"] {
        assert!(is_this_computer(host), "{host}");
    }
    for host in ["0.0.0.0", "::", "192.168.0.1", "127.0.0.1.example", ""] {
        assert!(!is_this_computer(host), "{host}");
    }
}

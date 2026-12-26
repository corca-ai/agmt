//! Source code leaves through the server, so these tests run the real program
//! and send it the requests that it has to refuse, and those that it answers.

use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Error, ErrorKind::*, Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

struct Server {
    run: Child,
    root: PathBuf,
    port: u16,
    commits: Vec<String>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.run.kill().ok();
        self.run.wait().ok();
        fs::remove_dir_all(&self.root).ok();
    }
}

fn git(repo: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .current_dir(repo)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}: {out:?}");
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

/// A repository of two commits, and the program showing it.
fn server(name: &str) -> Server {
    let root = std::env::temp_dir().join(format!("agmt-server-{}-{name}", std::process::id()));
    let repo = root.join("town");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    let mut commits = Vec::new();
    for (path, text) in [("a.rs", "fn a() { b(); } fn b() {}"), ("b.rs", "fn c() {}")] {
        fs::write(repo.join(path), text).unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", path]);
        commits.push(git(&repo, &["rev-parse", "HEAD"]));
    }
    let (run, port) = start(&root, &["--no-open"]);
    Server {
        run,
        root,
        port,
        commits,
    }
}

/// Starts the program in the repository, and says at which port it answers.
fn start(root: &Path, how: &[&str]) -> (Child, u16) {
    let mut run = Command::new(env!("CARGO_BIN_EXE_agmt"))
        .args(how)
        .args(["--port", "0"])
        .env("XDG_CACHE_HOME", root.join("cache"))
        .current_dir(root.join("town"))
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // It prints its address as soon as it can answer.
    let mut said = BufReader::new(run.stderr.take().unwrap());
    let port = loop {
        let mut line = String::new();
        assert!(said.read_line(&mut line).unwrap() > 0, "it ended");
        if let Some((_, rest)) = line.split_once("http://127.0.0.1:") {
            break rest.split('/').next().unwrap().parse().unwrap();
        }
    };
    // What it prints later has to be read too. Otherwise it would stop when
    // the pipe is full.
    std::thread::spawn(move || std::io::copy(&mut said, &mut std::io::sink()));
    (run, port)
}

impl Server {
    /// Sends these lines as a request. Returns the status, the headers and the
    /// body of the answer.
    fn send(&self, lines: &[&str]) -> (u16, String, Vec<u8>) {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        write!(stream, "{}\r\n\r\n", lines.join("\r\n")).unwrap();
        let mut reader = BufReader::new(stream);
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut head).unwrap() > 0, "{lines:?}");
        }
        let length = head
            .lines()
            .find_map(|line| line.strip_prefix("Content-Length: "))
            .unwrap()
            .parse()
            .unwrap();
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        (head[9..12].parse().unwrap(), head, body)
    }
    fn get(&self, target: &str) -> (u16, String, Vec<u8>) {
        let host = format!("Host: 127.0.0.1:{}", self.port);
        self.send(&[&format!("GET {target} HTTP/1.1"), &host])
    }
    fn told(&self, target: &str) -> Value {
        let (status, _, body) = self.get(target);
        assert_eq!(status, 200, "{target}");
        serde_json::from_slice(&body).unwrap()
    }
    /// Commits a file and returns the name of the commit.
    fn commit(&self, path: &str, text: &str) -> String {
        let repo = self.root.join("town");
        fs::write(repo.join(path), text).unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", path]);
        git(&repo, &["rev-parse", "HEAD"])
    }
    /// The folder that its city is kept in.
    fn home(&self) -> PathBuf {
        let mut cities = fs::read_dir(self.root.join("cache/agmt/cities")).unwrap();
        cities.next().unwrap().unwrap().path()
    }
}

#[test]
fn only_requests_by_a_name_of_this_computer_are_answered() {
    let server = server("names");
    let port = server.port;
    for host in ["127.0.0.1", "localhost", "LOCALHOST", "[::1]"] {
        let host = format!("Host: {host}:{port}");
        assert_eq!(server.send(&["GET / HTTP/1.1", &host]).0, 200, "{host}");
    }
    let between = format!(
        "/between?city=town&from={}&to={}",
        server.commits[0], server.commits[1]
    );
    // Another site can point its own name at this computer.
    for host in [
        format!("Host: evil.example:{port}"),
        "Host: evil.example".into(),
        format!("Host: 127.0.0.1.evil.example:{port}"),
        format!("Host: localhost:{}", port ^ 1),
        "Host: localhost".into(),
        "X-Nothing: here".into(),
    ] {
        for target in [
            "/",
            "/manifest.json",
            "/refs?city=town",
            "/past?city=town",
            &between,
        ] {
            let (status, head, body) = server.send(&[&format!("GET {target} HTTP/1.1"), &host]);
            assert_eq!(status, 403, "{host} {target}");
            assert!(!head.contains("application/json"));
            assert!(!String::from_utf8_lossy(&body).contains("town"));
        }
    }
    // A page of another origin may send a request, but no header allows it to
    // read the answer.
    let host = format!("Host: localhost:{port}");
    let (_, head, _) = server.send(&[
        "GET /manifest.json HTTP/1.1",
        &host,
        "Origin: http://evil.example",
    ]);
    let head = head.to_lowercase();
    assert!(!head.contains("access-control-allow"));
    assert!(head.contains("cross-origin-opener-policy: same-origin"));
    assert!(head.contains("x-content-type-options: nosniff"));
}

#[test]
fn the_cities_in_web_are_served_under_any_name_with_the_page_beside_them() {
    let mut server = server("collected");
    server.run.kill().unwrap();
    server.run.wait().unwrap();
    let web = server.root.join("town/web");
    fs::create_dir(&web).unwrap();
    fs::write(web.join("app.js"), "// built later").unwrap();
    fs::write(web.join(".places.json"), "{}").unwrap();
    (server.run, server.port) = start(&server.root, &["--serve"]);
    let get = |path: &str| server.send(&[&format!("GET {path} HTTP/1.1"), "Host: city.example"]);
    // The page in the folder goes before that in the program, which has the
    // rest of it.
    assert_eq!(get("/app.js").2, b"// built later");
    assert_eq!(get("/").0, 200);
    assert_eq!(get("/.places.json").0, 404);
    // No past can be asked for here.
    assert_eq!(get("/past?city=town").0, 404);
}

#[test]
fn files_outside_the_page_and_hidden_ones_are_not_served() {
    let server = server("files");
    assert_eq!(server.get("/manifest.json").0, 200);
    for target in [
        "/.places.json",
        "/%2eplaces.json",
        "/%2Eplaces.json",
        "/packs/../.places.json",
        "/../build",
        "/%2e%2e/build",
        "/..%2fbuild",
        "/packs/%2e%2e/%2e%2e/build",
        "/..\\build",
        "//etc/passwd",
        // On Windows this would be another disk.
        "/C:/build",
        "/nothing.js",
    ] {
        let (status, _, body) = server.get(target);
        assert_eq!(status, 404, "{target}");
        assert_eq!(body, b"not found", "{target}");
    }
    for odd in ["/%zz", "/%+1", "/%4"] {
        assert_eq!(server.get(odd).0, 400, "{odd}");
    }
}

#[test]
fn a_request_may_have_any_bytes_but_not_without_end() {
    let server = server("bytes");
    let connect = || {
        let stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream
    };
    // Another program on this computer may have set such a cookie.
    let mut stream = connect();
    write!(stream, "GET /past?city=town HTTP/1.1\r\nCookie: a=").unwrap();
    stream.write_all(b"\xe9\r\n").unwrap();
    write!(
        stream,
        "Host: localhost:{}\r\nConnection: close\r\n\r\n",
        server.port
    )
    .unwrap();
    // It is closed when it was answered, as it asked.
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    // More than so many connections are not kept open.
    let mut open: Vec<TcpStream> = (0..101).map(|_| connect()).collect();
    let refused = open.pop().unwrap().read(&mut [0]);
    // It is closed at once, which some systems call an error.
    let waited = |error: &Error| matches!(error.kind(), WouldBlock | TimedOut);
    assert!(!refused.as_ref().is_err_and(waited), "{refused:?}");
    assert_eq!(refused.unwrap_or(0), 0);
    write!(
        open[99],
        "GET / HTTP/1.0\r\nHost: localhost:{}\r\n\r\n",
        server.port
    )
    .unwrap();
    assert_eq!(open[99].read(&mut [0]).unwrap(), 1);
    drop(open);
    // Otherwise a line that never ends would fill the memory.
    let mut stream = connect();
    let block = [b'a'; 1 << 16];
    assert!((0..1000).any(|_| stream.write_all(&block).is_err()));
}

#[test]
fn a_commit_is_asked_for_by_its_whole_name_alone() {
    let server = server("commits");
    let (first, last) = (&server.commits[0], &server.commits[1]);
    let odd = format!("-{}", &first[1..]);
    for rev in [
        "HEAD",
        "main",
        &first[..12],
        "--output=x",
        "",
        &odd,
        &format!("{first}%0a"),
        &format!("{first}~1"),
    ] {
        for target in [
            format!("/at?city=town&rev={rev}"),
            format!("/between?city=town&from={rev}&to={last}"),
            format!("/between?city=town&from={first}&to={rev}"),
        ] {
            assert_eq!(server.get(&target).0, 400, "{target}");
        }
    }
    // Only the cities that are listed have a repository to ask.
    for target in [
        format!("/at?city=/etc&rev={first}"),
        format!("/between?city=other&from={first}&to={last}"),
        "/refs?city=..".into(),
    ] {
        assert_eq!(server.get(&target).0, 404, "{target}");
    }
    let refs = server.told("/refs?city=town");
    assert_eq!(refs["main"], "main");
    assert_eq!(refs["branches"][0]["rev"], **last);
    let between = server.told(&format!("/between?city=town&from={first}&to={last}"));
    assert_eq!(
        between["files"],
        serde_json::json!([["A", "b.rs", 1, 0, null]])
    );
    // The city of a commit is made, and its pieces are served.
    let listed = server.told("/manifest.json");
    let at = server.told(&format!("/at?city=town&rev={first}"));
    assert_eq!(at["revision"], **first);
    assert_eq!(server.told("/manifest.json"), listed);
    let (status, head, _) = server.get(&format!("/{}", at["main"].as_str().unwrap()));
    assert_eq!(status, 200);
    assert!(head.contains("immutable"));
}

#[test]
fn two_commits_of_a_repository_can_be_open_side_by_side() {
    let server = server("beside");
    let before = server.told("/manifest.json");
    let (mut other, _) = start(&server.root, &["--no-open", "--rev", "HEAD~1"]);
    let after = server.told("/manifest.json");
    other.kill().unwrap();
    other.wait().unwrap();
    assert_eq!(after, before);
}

#[test]
fn a_piece_that_two_commits_share_is_not_cleared_away() {
    let server = server("shared");
    let first = server.commit("c.rs", "fn d() {}");
    // This changes nothing that is in the city.
    let second = server.commit("notes.txt", "none");
    let before = server.told(&format!("/at?city=town&rev={first}"));
    let long_ago = std::time::SystemTime::now() - Duration::from_secs(4 * 86400);
    for piece in fs::read_dir(server.home().join("web/packs")).unwrap() {
        // Windows changes the time only of a file that may be written.
        let piece = fs::File::options().write(true).open(piece.unwrap().path());
        piece.unwrap().set_modified(long_ago).unwrap();
    }
    let at = server.told(&format!("/at?city=town&rev={second}"));
    for piece in at["packs"].as_array().unwrap() {
        let piece = format!("/{}", piece.as_str().unwrap());
        assert_eq!(server.get(&piece).0, 200, "{piece}");
    }
    // What is only of the first, which nobody has asked for since, is gone.
    let alone = format!("/{}", before["main"].as_str().unwrap());
    assert_eq!(server.get(&alone).0, 404);
}

#[test]
fn a_branch_is_named_whole_beside_a_tag_of_its_name() {
    let server = server("tag");
    let repo = server.root.join("town");
    git(&repo, &["branch", "-m", "trunk"]);
    git(&repo, &["tag", "trunk"]);
    assert_eq!(server.told("/refs?city=town")["main"], "trunk");
}

#[test]
fn of_a_remote_only_its_main_branch_is_offered() {
    let server = server("remote");
    let repo = server.root.join("town");
    for name in ["dev", "other"] {
        git(
            &repo,
            &["update-ref", &format!("refs/remotes/origin/{name}"), "HEAD"],
        );
    }
    let names = || {
        let refs = server.told("/refs?city=town");
        let branches = refs["branches"].as_array().unwrap().iter();
        let names: Vec<Value> = branches.map(|branch| branch["name"].clone()).collect();
        (refs["main"].clone(), names)
    };
    // Nothing says yet which of the two is the main one.
    assert_eq!(names(), ("main".into(), vec!["main".into()]));
    let head = ["refs/remotes/origin/HEAD", "refs/remotes/origin/dev"];
    git(&repo, &["symbolic-ref", head[0], head[1]]);
    let (main, names) = names();
    assert_eq!(main, "origin/dev");
    assert_eq!(names, ["main", "origin/dev"]);
}

#[test]
fn a_branch_is_compared_with_the_commit_where_it_left() {
    let server = server("parted");
    let repo = server.root.join("town");
    let parted = &server.commits[1];
    git(&repo, &["checkout", "-qb", "work"]);
    server.commit("c.rs", "fn d() {}");
    let work = server.commit("b.rs", "fn e() {}");
    git(&repo, &["checkout", "-q", "main"]);
    let main = server.commit("a.rs", "fn a() {}");
    let between = server.told(&format!("/between?city=town&from={main}&to={work}"));
    // What `main` has done since is not the work of the branch.
    let files = serde_json::json!([["M", "b.rs", 1, 1, null], ["A", "c.rs", 1, 0, null]]);
    assert_eq!(between["files"], files);
    assert_eq!(between["base"], **parted);
    assert_eq!(
        (&between["ahead"], &between["behind"]),
        (&2.into(), &1.into())
    );
}

#[test]
fn lines_are_counted_in_a_file_that_diffs_leave_out() {
    let server = server("attributes");
    let first = server.commit(".gitattributes", "*.rs -diff\n");
    let last = server.commit("b.rs", "fn c() {}\nfn d() {}\n");
    let target = format!("/between?city=town&from={first}&to={last}");
    assert_eq!(
        server.told(&target)["files"],
        serde_json::json!([["M", "b.rs", 2, 1, null]])
    );
}

#[test]
fn only_the_page_itself_has_the_past_made() {
    let mut server = server("past");
    let host = format!("Host: 127.0.0.1:{}", server.port);
    let post = |target: &str, more: &[&str]| {
        let mut lines = vec![format!("POST {target} HTTP/1.1"), host.clone()];
        lines.extend(more.iter().map(|line| line.to_string()));
        let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
        server.send(&lines).0
    };
    for from in [
        "Origin: http://evil.example",
        "Origin: null",
        "Origin: http://127.0.0.1:1",
    ] {
        assert_eq!(post("/past?city=town", &[from]), 405, "{from}");
    }
    assert_eq!(
        server
            .send(&["POST /past?city=town HTTP/1.1", "Host: evil.example"])
            .0,
        405
    );
    for target in ["/", "/refs?city=town", "/at?city=town"] {
        assert_eq!(post(target, &[]), 405, "{target}");
    }
    // The page of another city may still be open, from when another server was
    // at this address.
    assert_eq!(post("/past?city=village", &[]), 404);
    let past = server.told("/past?city=town");
    assert_eq!(past["stage"], "unasked");
    assert_eq!(past["commits"], 2);

    let itself = format!("Origin: http://127.0.0.1:{}", server.port);
    assert_eq!(post("/past?city=town", &[&itself]), 200);
    let began = Instant::now();
    loop {
        let stage = server.told("/past?city=town")["stage"].clone();
        if stage == "made" {
            break;
        }
        assert_eq!(stage, "making");
        assert!(began.elapsed() < Duration::from_secs(30));
        std::thread::sleep(Duration::from_millis(20));
    }
    let timeline = |server: &Server| server.told("/manifest.json")["cities"][0]["timeline"].clone();
    let before = timeline(&server);
    assert!(before.is_string());

    // Opened again, the city has its past at once, with the new commit in it,
    // even if the program was ended as soon as the past was made.
    server.run.kill().unwrap();
    server.run.wait().unwrap();
    server.commit("c.rs", "fn d() {}");
    (server.run, server.port) = start(&server.root, &["--no-open"]);
    assert_eq!(server.get("/past?city=town").0, 404);
    assert!(timeline(&server).is_string());
    assert_ne!(timeline(&server), before);
    // None of all this has left anything in the repository.
    let repo = server.root.join("town");
    assert_eq!(git(&repo, &["status", "--porcelain", "--ignored"]), "");
}

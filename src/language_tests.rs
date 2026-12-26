//! Tests of the links between small files in every language: the source goes
//! in, and the calls, the references and the inheritance come out. They cover
//! the readers of the languages, `members`, `references` and `modules`
//! together.

use crate::{modules, references};

/// Each file as its path and its text, `a.ts: const a = 1;`.
type Sources<'a> = &'a [&'a str];

const NOTHING: [&str; 0] = [];

/// The links between these files, each as `kind from -> to`.
fn lines(input: Sources) -> Vec<String> {
    let files: Vec<_> = input
        .iter()
        .map(|file| file.split_once(": ").unwrap())
        .collect();
    come_and_go(&files);
    let (nodes, files) = crate::link::parse_files(&files);
    let calls = crate::link::linked(&nodes, &files);
    let extends = modules::edges(&files);
    let names = references::edges(&files, &calls, &extends);
    let mut found: Vec<String> = calls
        .iter()
        .map(|(a, b, _)| format!("calls {a} -> {b}"))
        .chain(
            extends
                .iter()
                .map(|e| format!("extends {} -> {}", e.0, e.1)),
        )
        .chain(names.iter().map(|e| format!("names {} -> {}", e.0, e.1)))
        .collect();
    found.sort();
    found
}

/// Lets the files come one by one, and each of them go and come again. The links
/// that are kept up to date meanwhile have to be those that are found at once.
fn come_and_go(files: &[(&str, &str)]) {
    let mut town = crate::town::Town::default();
    let mut turn = |(path, text): (&str, Option<&str>)| {
        let link = text.map(|text| crate::link::facts(path, Some(text)).0);
        town.change(vec![(path.to_owned(), link)]);
        town.check();
    };
    // With the hundreds of files of one test this would take a minute.
    let few = &files[..files.len().min(20)];
    let come = few.iter().map(|&(path, text)| (path, Some(text)));
    come.clone().for_each(&mut turn);
    for file in come {
        turn((file.0, None));
        turn(file);
    }
}

/// Only the calls between these files.
fn calls(input: Sources) -> Vec<String> {
    of_kind("calls", input)
}

/// Only the links of this kind between these files.
fn of_kind(kind: &str, input: Sources) -> Vec<String> {
    let mut found = lines(input);
    found.retain(|line| line.split(' ').next() == Some(kind));
    found
}

/// The declarations in a file, each as `kind name`.
fn outline(path: &str, source: &str) -> Vec<String> {
    crate::parse::parse(path, source, &mut crate::parse::Functions::new())
        .outline
        .iter()
        // The file itself comes first in every outline.
        .skip(1)
        .map(|item| {
            format!(
                "{} {}",
                item["kind"].as_str().unwrap(),
                item["name"].as_str().unwrap()
            )
        })
        .collect()
}

#[test]
fn declarations_in_the_outline() {
    let files: [(&str, &str, &[&str]); 19] = [
        (
            "pkg/a.py",
            "import os\nLIMIT = 3\nclass Child(Base):\n    size: int = 0\n    def run(self, n):\n        def inner(): pass\n        return n\n@dec\ndef top(a, *b, c=1, **d): pass\n",
            &[
                "value LIMIT",
                "class Child",
                "field size",
                "method run",
                "function inner",
                "function top",
            ],
        ),
        (
            "a.go",
            "package a\nimport \"fmt\"\nconst (\n\tA = 1\n\tB = 2\n)\nvar x, y int\ntype P struct { X int }\ntype S interface { Area() float64 }\ntype ID = string\nfunc (p P) M() {}\nfunc F[T any](v T) { fmt.Println(v) }\n",
            &[
                "value A",
                "value B",
                "value x",
                "value y",
                "struct P",
                "field X",
                "interface S",
                "method Area",
                "type ID",
                "method M",
                "function F",
            ],
        ),
        (
            "src/util.h",
            "#define MAX 10\n#define SQ(x) ((x)*(x))\ntypedef struct point { int x; int y; } point_t;\nenum color { RED, GREEN };\nstatic int counter = 0;\nint helper(int v);\nint helper(int v) { int local = 1; return local; }\n",
            &[
                "macro MAX",
                "macro SQ",
                "type point_t",
                "struct point",
                "field x",
                "field y",
                "enum color",
                "value counter",
                "function helper",
                "function helper",
            ],
        ),
        (
            "include/env.h",
            "class EXPORT Wrapper : public Env {\n public:\n  Status NewFile(const std::string& f);\n private:\n  Env* target_;\n};\n",
            &["class Wrapper", "method NewFile", "field target_"],
        ),
        (
            "inc/circle.hpp",
            "#include \"shape.hpp\"\nnamespace geo {\nclass Circle : public Shape {\npublic:\n    explicit Circle(double r) : r_(r) {}\n    double area() const override;\n    static Circle unit();\nprivate:\n    double r_;\n};\nenum class Kind { A, B };\nusing Id = int;\n}\n",
            &[
                "module geo",
                "class Circle",
                "method Circle",
                "method area",
                "method unit",
                "field r_",
                "enum Kind",
                "type Id",
            ],
        ),
        (
            "a.zig",
            "const std = @import(\"std\");\npub const Point = struct {\n    x: i32,\n    const Self = @This();\n    pub fn len(self: Point) i32 { return self.x; }\n};\nconst Color = enum { red, green };\npub var counter: u32 = 0;\nfn helper(v: i32) i32 { const p = v; return p; }\ntest \"t\" {}\n",
            &[
                "struct Point",
                "field x",
                "value Self",
                "method len",
                "enum Color",
                "field red",
                "field green",
                "value counter",
                "function helper",
                "function t",
            ],
        ),
        (
            "lib/view.js",
            "function View(name) { this.name = name; }\nView.prototype.render = function () { return this.name; };\nexports.one = () => 1;\n",
            &["function View", "method render", "function one"],
        ),
        (
            "a.cs",
            "class P { public static P operator +(P a, P b) => a; int this[int i] { get { return i; } } }",
            &["class P", "method operator", "method this"],
        ),
        (
            "a.swift",
            "class P { subscript(i: Int) -> Int { i } }",
            &["class P", "method subscript"],
        ),
        // A pointer to a function is a type or a field, not a function.
        (
            "a.h",
            "typedef void (*callback)(int);\nstruct s { int (*run)(void); };\n",
            &["type callback", "struct s", "field run"],
        ),
        (
            "iterator.h",
            "class EXPORT Iterator {\n public:\n  class EXPORT Inner final { public: int size() { return 1; } };\n  int left_;\n};\nclass PLAIN final {};\nstruct Last FINAL : Plain {};\nstruct limit most{1};\n",
            &[
                "class Iterator",
                "class Inner",
                "method size",
                "field left_",
                "class PLAIN",
                "struct Last",
                "value most",
            ],
        ),
        // The first word is a macro that the grammar takes for a type.
        (
            "a.cc",
            "SPACE template <> struct Box<int> { int size() { return 1; } };",
            &["struct Box", "method size"],
        ),
        (
            "a.kt",
            "enum class Hue { RED }\nobject One\ninterface Shape",
            &["enum Hue", "class One", "interface Shape"],
        ),
        // What the grammar does not know must not cost what stands around it.
        (
            "b.kt",
            "context(_: Raise<E>)\nfun run() {}\nclass Tests { init { context(\"a\") { } } }",
            &["function run", "class Tests", "method init"],
        ),
        (
            "c.kt",
            "class A {\n fun a() = when (x) {\n  is B if x.c() -> 1\n  is C -> if (y) 1 else 2 // ->\n  else if d(x) -> 2\n  else -> 3\n }\n fun b() {}\n}",
            &["class A", "method a", "method b"],
        ),
        // Nor must a function that is called `context`, or a list.
        (
            "e.kt",
            "@A(1, [B, C], 2)\ninterface D {\n fun context(a: A)\n fun run() {\n  context(a)\n  val b = 1\n }\n}",
            &["interface D", "method context", "method run"],
        ),
        (
            "d.kt",
            "class A {\n val a = $$\"\"\"{\"$ref\": \"$$b\"}\"\"\"\n fun b() = c.map { [d, e], f -> d }\n fun g() = h(suspend { i(); j() })\n fun k() {\n  val l = m { 1 } get (n)\n }\n fun o() {}\n}",
            &[
                "class A", "field a", "method b", "method g", "method k", "method o",
            ],
        ),
        (
            "b.swift",
            "extension Shape { func area() {} }\nstruct Box {}",
            &["impl Shape", "method area", "struct Box"],
        ),
        (
            "a.rb",
            "module Outer\n  module Kit\n    def self.go\n    end\n  end\nend",
            &["module Outer", "class Kit", "method go"],
        ),
    ];
    for (path, source, expected) in files {
        assert_eq!(outline(path, source), expected, "{path}");
    }
}

#[test]
fn links_of_python() {
    let found = lines(&[
        "pkg/base.py: LIMIT = 3\nclass Base:\n    def run(self):\n        return LIMIT\ndef helper(x):\n    return x\n",
        "pkg/util.py: def go(n):\n    return n\n",
        "pkg/__init__.py: ",
        "pkg/a.py: import pkg.util as u\nfrom .base import Base, helper as h\nfrom . import util\nfrom pkg import base\nclass Child(Base):\n    def run(self, n):\n        x = h(n)\n        return u.go(x) + util.go(base.LIMIT)\ndef top(helper):\n    return helper(Child())\nclass More(base.Base): pass\n",
    ]);
    assert_eq!(
        found,
        [
            "extends pkg/a.py::class Child:5:7 -> pkg/base.py::class Base:2:7",
            "extends pkg/a.py::class More:11:7 -> pkg/base.py::class Base:2:7",
            "names pkg/a.py::a.py -> pkg/__init__.py::__init__.py",
            "names pkg/a.py::a.py -> pkg/base.py::base.py",
            "names pkg/a.py::a.py -> pkg/util.py::util.py",
            "names pkg/a.py::run -> pkg/base.py::helper",
            "names pkg/a.py::run -> pkg/base.py::value LIMIT:1:1",
            "names pkg/a.py::run -> pkg/util.py::go",
            "names pkg/a.py::top -> pkg/a.py::class Child:5:7",
            "names pkg/base.py::run -> pkg/base.py::value LIMIT:1:1",
        ]
    );
}

#[test]
fn links_of_go() {
    let found = lines(&[
        "go/util/math.go: package util\nfunc Abs(v int) int { return clamp(v) }\ntype Number interface{}\nconst Limit = 3\n",
        "go/util/clamp.go: package util\nfunc clamp(v int) int { if v > Limit { return Limit }; return v }\n",
        "go/model/point.go: package model\nimport \"example.com/m/util\"\ntype Base struct{ ID int }\ntype Point struct {\n\tBase\n\tX, Y int\n}\nfunc (p *Point) Len() int { return util.Abs(p.X) + util.Limit }\nfunc New() *Point { return &Point{X: 1} }\n",
        "go/cmd/main.go: package main\nimport (\n\t\"fmt\"\n\t\"net/http\"\n\tm \"example.com/m/model\"\n\t\"example.com/m/util\"\n)\nfunc main() {\n\tvar p m.Point\n\tq := m.New()\n\tvar n util.Number\n\tfmt.Println(p, q.Len(), n, http.StatusOK)\n}\n",
        // `net/http` is Go's own, although a folder here ends the same.
        "go/http/status.go: package http\nconst StatusOK = 200\n",
    ]);
    assert_eq!(
        found,
        [
            "calls go/util/math.go::Abs -> go/util/clamp.go::clamp",
            "names go/cmd/main.go::main -> go/model/point.go::New",
            "names go/cmd/main.go::main -> go/model/point.go::struct Point:4:6",
            "names go/cmd/main.go::main -> go/util/math.go::interface Number:3:6",
            "names go/model/point.go::Len -> go/model/point.go::struct Point:4:6",
            "names go/model/point.go::Len -> go/util/math.go::Abs",
            "names go/model/point.go::Len -> go/util/math.go::value Limit:4:7",
            "names go/model/point.go::New -> go/model/point.go::struct Point:4:6",
            "names go/model/point.go::struct Point:4:6 -> go/model/point.go::struct Base:3:6",
            "names go/util/clamp.go::clamp -> go/util/math.go::value Limit:4:7",
        ]
    );
}

#[test]
fn links_of_c() {
    let found = lines(&[
        "src/util.h: #ifndef UTIL_H\n#define UTIL_H\n#define MAX 10\ntypedef struct point { int x; int y; } point_t;\nenum color { RED, GREEN };\npoint_t *util_copy(point_t *p);\n#endif\n",
        "src/util.c: #include \"util.h\"\nstatic int twice(int v) { return v * 2; }\npoint_t *util_copy(point_t *p) { p->x = twice(MAX); return p; }\n",
        "src/main.c: #include <stdio.h>\n#include \"util.h\"\nstatic int twice(int v) { return v + v; }\nint main(void) { point_t p = { 1, MAX }; enum color c = RED; printf(\"%d\", twice(c)); return util_copy(&p)->x; }\nint unused;\nint late(void) { int p __attribute__((unused, cleanup(twice))); return p; }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls src/main.c::main -> src/main.c::twice",
            "calls src/main.c::main -> src/util.c::util_copy",
            "calls src/util.c::util_copy -> src/util.c::twice",
            "names src/main.c::late -> src/main.c::twice",
            "names src/main.c::main -> src/util.h::enum color:5:6",
            "names src/main.c::main -> src/util.h::function util_copy:6:10",
            "names src/main.c::main -> src/util.h::macro MAX:3:9",
            "names src/main.c::main -> src/util.h::type point_t:4:40",
            "names src/main.c::main.c -> src/util.h::util.h",
            "names src/util.c::util.c -> src/util.h::util.h",
            "names src/util.c::util_copy -> src/util.h::macro MAX:3:9",
            "names src/util.c::util_copy -> src/util.h::type point_t:4:40",
            "names src/util.h::function util_copy:6:10 -> src/util.h::type point_t:4:40",
        ]
    );
}

#[test]
fn links_of_cplusplus() {
    let found = lines(&[
        "include/geo/shape.hpp: #pragma once\nnamespace geo {\nclass Shape { public: virtual double area() const = 0; };\nstruct Box { int w; };\nconstexpr int LIMIT = 4;\ntemplate <typename T> T sq(T v) { return v * v; }\n}\n",
        "include/geo/circle.hpp: #pragma once\n#include \"shape.hpp\"\nnamespace geo {\nclass Circle : public Shape {\npublic:\n    explicit Circle(double r) : r_(r) {}\n    double area() const override;\n    static Circle unit();\nprivate:\n    double r_;\n    Box box_;\n};\n}\n",
        "src/circle.cpp: #include <geo/circle.hpp>\n#include <geo/shape.hpp>\nnamespace geo {\ndouble Circle::area() const { return sq(r_) * LIMIT; }\nCircle Circle::unit() { return Circle(1.0); }\n}\n",
        "src/main.cpp: #include <vector>\n#include \"geo/circle.hpp\"\n#include \"geo/shape.hpp\"\nint main() { Circle(1); geo::Circle c(2); std::vector<geo::Box> v; return (int)c.area() + geo::sq<int>(3); }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls src/circle.cpp::area -> include/geo/shape.hpp::sq",
            "calls src/circle.cpp::unit -> include/geo/circle.hpp::Circle",
            "calls src/main.cpp::main -> include/geo/circle.hpp::Circle",
            "calls src/main.cpp::main -> include/geo/shape.hpp::sq",
            "calls src/main.cpp::main -> src/circle.cpp::area",
            "extends include/geo/circle.hpp::class Circle:4:7 -> include/geo/shape.hpp::class Shape:3:7",
            "names include/geo/circle.hpp::circle.hpp -> include/geo/shape.hpp::shape.hpp",
            "names include/geo/circle.hpp::class Circle:4:7 -> include/geo/shape.hpp::struct Box:4:8",
            "names src/circle.cpp::area -> include/geo/shape.hpp::value LIMIT:5:15",
            "names src/circle.cpp::circle.cpp -> include/geo/circle.hpp::circle.hpp",
            "names src/circle.cpp::circle.cpp -> include/geo/shape.hpp::shape.hpp",
            "names src/circle.cpp::unit -> include/geo/circle.hpp::class Circle:4:7",
            "names src/main.cpp::main -> include/geo/circle.hpp::class Circle:4:7",
            "names src/main.cpp::main -> include/geo/shape.hpp::struct Box:4:8",
            "names src/main.cpp::main.cpp -> include/geo/circle.hpp::circle.hpp",
            "names src/main.cpp::main.cpp -> include/geo/shape.hpp::shape.hpp",
        ],
    );
}

#[test]
fn links_of_zig() {
    let found = lines(&[
        "src/util.zig: pub fn abs(v: i32) i32 { return if (v < 0) -v else v; }\npub const Limit = 3;\npub const Point = struct {\n    x: i32,\n    pub fn len(self: Point) i32 { return abs(self.x); }\n};\nfn each(all: anytype) void { for (all) |abs| abs(1); }\n",
        "src/main.zig: const std = @import(\"std\");\nconst util = @import(\"util.zig\");\nconst Point = @import(\"util.zig\").Point;\nfn helper(v: i32) i32 {\n    const p = Point{ .x = v };\n    return util.abs(p.x) + util.Limit;\n}\npub fn main() void { _ = helper(3); }\ntest \"helper works\" { _ = helper(1); }\ntest \"helper\" {}\nconst same = helper;\n",
        "src/all.zig: pub const util = @import(\"util.zig\");\nconst Limit = util.Limit;\nconst builtin = @import(\"builtin\");\nconst kit = @import(\"kit\");\nfn a(all: anytype) void { for (all) |abs| abs(1); }\nfn b() u8 { return Limit; }\nconst Error = error{Limit};\n",
        "src/main_test.zig: const all = @import(\"all.zig\");\nconst kept = all.util;\ntest { _ = @import(\"kit.zig\"); }\n",
        "src/kit.zig: ",
        "src/builtin.zig: ",
    ]);
    assert_eq!(
        found,
        [
            "calls src/main.zig::helper works -> src/main.zig::helper",
            "calls src/main.zig::main -> src/main.zig::helper",
            "calls src/util.zig::len -> src/util.zig::abs",
            "names src/all.zig::all.zig -> src/kit.zig::kit.zig",
            "names src/all.zig::all.zig -> src/util.zig::util.zig",
            "names src/all.zig::b -> src/util.zig::value Limit:2:11",
            "names src/all.zig::value Limit:2:7 -> src/util.zig::value Limit:2:11",
            "names src/main.zig::helper -> src/util.zig::abs",
            "names src/main.zig::helper -> src/util.zig::struct Point:3:11",
            "names src/main.zig::helper -> src/util.zig::value Limit:2:11",
            "names src/main.zig::main.zig -> src/util.zig::util.zig",
            "names src/main.zig::value same:11:7 -> src/main.zig::helper",
            "names src/main_test.zig::main_test.zig -> src/all.zig::all.zig",
            "names src/main_test.zig::main_test.zig -> src/kit.zig::kit.zig",
            "names src/main_test.zig::value kept:2:7 -> src/all.zig::value util:1:11",
            "names src/util.zig::len -> src/util.zig::struct Point:3:11",
        ]
    );
}

#[test]
fn links_of_javascript() {
    let found = lines(&[
        "lib/a.js: function one() { return 1; }\nconst two = () => one();\nmodule.exports = { one, two };\n",
        "lib/b.jsx: export const Limit = 3;\nexport function View() { return <div>{Limit}</div>; }\n",
        "lib/main.js: const a = require('./a');\nconst { two: second } = require('./a.js');\nimport { View, Limit } from './b';\nfunction run() { return a.one() + second() + Limit; }\nexport const App = () => <View />;\nexport const Page = () => <View>1</View>;\n",
    ]);
    assert_eq!(
        found,
        [
            "calls lib/a.js::two -> lib/a.js::one",
            // `second` is called `two` where it is declared.
            "calls lib/main.js::run -> lib/a.js::two",
            "names lib/a.js::a.js -> lib/a.js::one",
            "names lib/a.js::a.js -> lib/a.js::two",
            "names lib/b.jsx::View -> lib/b.jsx::value Limit:1:14",
            "names lib/main.js::App -> lib/b.jsx::View",
            "names lib/main.js::Page -> lib/b.jsx::View",
            "names lib/main.js::main.js -> lib/a.js::a.js",
            "names lib/main.js::main.js -> lib/b.jsx::b.jsx",
            "names lib/main.js::run -> lib/a.js::one",
            "names lib/main.js::run -> lib/b.jsx::value Limit:1:14",
        ]
    );
}

/// A function takes its name from what it is assigned to, and a file exports what
/// it assigns to `exports`, or a single thing as `module.exports`.
#[test]
fn links_of_javascript_from_before_it_had_modules() {
    let found = lines(&[
        "lib/app.js: var app = exports = module.exports = {};\napp.init = function init() { return 1; };\nexports.start = function () { return app.init(); };\n",
        "lib/view.js: function View(name) { this.name = name; }\nView.prototype.render = function () { return this.name; };\nmodule.exports = View;\n",
        "index.js: var app = require('./lib/app');\nvar View = require('./lib/view');\nmodule.exports = function create() { app.start(); return new View('a'); };\n",
        "test/create.js: const create = require('..');\nconst handlers = { ready: function () { return create(); } };\n",
    ]);
    assert_eq!(
        found,
        [
            // `app.init()`, where `init` was assigned to `app`.
            "calls lib/app.js::start -> lib/app.js::init",
            "calls test/create.js::ready -> index.js::create",
            "names index.js::create -> lib/app.js::start",
            "names index.js::create -> lib/view.js::View",
            "names index.js::index.js -> lib/app.js::app.js",
            "names index.js::index.js -> lib/view.js::view.js",
            "names lib/app.js::init -> lib/app.js::value app:1:5",
            "names lib/app.js::start -> lib/app.js::value app:1:5",
            "names lib/view.js::render -> lib/view.js::View",
            "names lib/view.js::view.js -> lib/view.js::View",
            "names test/create.js::create.js -> index.js::index.js",
        ]
    );
}

#[test]
fn what_is_assigned_to_no_name_belongs_to_the_file() {
    let found = lines(&["a.go: package a\ntype T struct{}\nvar _ = T{}\nvar _, kept = T{}, T{}\n"]);
    assert_eq!(
        found,
        [
            "names a.go::a.go -> a.go::struct T:2:6",
            "names a.go::value kept:4:8 -> a.go::struct T:2:6"
        ]
    );
    let found = lines(&["a.zig: const T = struct {};\nconst _ = T{};\n"]);
    assert_eq!(found, ["names a.zig::a.zig -> a.zig::struct T:1:7"]);
}

#[test]
fn a_call_on_something_goes_to_the_member_of_its_type() {
    // TypeScript: `this`, a declared type that was imported under another name,
    // what `new` makes, a member of the class, and a base class's member found
    // by its name.
    let found = calls(&[
        "src/store.ts: export class Base { load() {} }\nexport class Store extends Base {\n  save() { this.flush(); this.load(); }\n  flush() {}\n}\nexport class Other { save() {} }\n",
        "src/other.ts: export class Store { flush() {} }\n",
        "src/pen.ts: export default class Pen { static draw() {} }\n",
        "src/app.ts: import Pen from './pen';\nimport { Store as Kept } from './store';\nfunction go() { Pen.draw(); }\nclass App {\n  constructor(private store: Kept) {}\n  run(extra: Kept) { this.store!.save(); extra.flush(); const made = new Kept(); made.load(); }\n}\n",
    ]);
    assert_eq!(
        found,
        [
            "calls src/app.ts::go -> src/pen.ts::draw",
            "calls src/app.ts::run -> src/store.ts::flush",
            "calls src/app.ts::run -> src/store.ts::load",
            "calls src/app.ts::run -> src/store.ts::save",
            "calls src/store.ts::save -> src/store.ts::flush",
            "calls src/store.ts::save -> src/store.ts::load",
        ]
    );
    // Rust: `self` and `Self`, a parameter, what a constructor makes, a field.
    let found = calls(&[
        "src/store.rs: pub struct Store { n: u8 }\nimpl Store {\n    pub fn open() -> Self { Store { n: 0 } }\n    pub fn save(&self) { self.flush() }\n    fn flush(&self) {}\n    fn join(self, other: Self) { other.close(); }\n    fn close(self) {}\n}\nstruct Other;\nimpl Other { fn save(&self) {} fn close(self) {} }\n",
        "src/main.rs: use crate::store::Store;\nstruct App { store: Store }\nimpl App {\n    fn run(&self, other: &Store) { self.store.save(); other.save(); let made = Arc::new(Store::open()); made.close(); }\n}\n",
    ]);
    assert_eq!(
        found,
        [
            "calls src/main.rs::run -> src/store.rs::close",
            "calls src/main.rs::run -> src/store.rs::open",
            "calls src/main.rs::run -> src/store.rs::save",
            "calls src/store.rs::join -> src/store.rs::close",
            "calls src/store.rs::save -> src/store.rs::flush",
        ]
    );
    // Python: `self`, what a class makes, a member set from a typed argument or
    // with its type in the class. What a library makes is of none of these.
    let found = calls(&[
        "app/store.py: class Store:\n    def save(self):\n        self.flush()\n    def flush(self):\n        pass\n    def wait(self): pass\nclass Other:\n    def save(self): pass\n",
        "app/main.py: from .store import Store\nclass App:\n    def __init__(self, store: Store):\n        self.store = store\n    def run(self):\n        self.store.save()\n        made = Store()\n        made.flush()\nclass Page:\n    kept: Store\n    def turn(self):\n        self.kept.save()\n        made = lib.Queue()\n        made.wait()\n",
    ]);
    assert_eq!(
        found,
        [
            "calls app/main.py::run -> app/store.py::flush",
            "calls app/main.py::run -> app/store.py::save",
            "calls app/main.py::turn -> app/store.py::save",
            "calls app/store.py::save -> app/store.py::flush",
        ]
    );
    // Go: the receiver, a field, `&Store{}` and `NewStore()`. The type
    // `bytes.Buffer` is Go's own and not the Buffer declared here.
    let found = calls(&[
        "store/store.go: package store\ntype Store struct{}\nfunc NewStore() *Store { return &Store{} }\nfunc (s *Store) Save() { s.flush() }\nfunc (s *Store) flush() {}\ntype Buffer struct{}\nfunc (b *Buffer) String() string { return \"\" }\n",
        "main.go: package main\nimport (\n\t\"bytes\"\n\t\"example.com/m/store\"\n)\ntype App struct { store *store.Store }\nfunc (a *App) Run(b *bytes.Buffer) { a.store.Save(); made := store.NewStore(); made.Save(); _ = b.String() }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls main.go::Run -> store/store.go::Save",
            "calls store/store.go::Save -> store/store.go::flush",
        ]
    );
    // C++: a member of the class, a local, `this`, and what a header
    // declares and the file beside it defines.
    let found = calls(&[
        "src/store.h: class Store {\n public:\n  void Save();\n  void Flush();\n};\n",
        "src/store.cc: #include \"store.h\"\nvoid Store::Save() { this->Flush(); }\nvoid Store::Flush() {}\n",
        "src/app.cc: #include \"store.h\"\nclass App {\n public:\n  void Run() { (*store_).Save(); Store made; made.Flush(); }\n  void Make() { auto a = new Store(); a->Flush(); auto b = std::make_shared<Store>(); b->Save(); }\n  Store* store_;\n};\nclass Other { void Save() {} void Flush() {} };\n",
    ]);
    assert_eq!(
        found,
        [
            "calls src/app.cc::Make -> src/store.cc::Flush",
            "calls src/app.cc::Make -> src/store.cc::Save",
            "calls src/app.cc::Run -> src/store.cc::Flush",
            "calls src/app.cc::Run -> src/store.cc::Save",
            "calls src/store.cc::Save -> src/store.cc::Flush",
        ]
    );
    // Zig: a file that is a struct, by the name it is imported as, and what
    // makes something of a type.
    let found = calls(&[
        "src/Store.zig: const Store = @This();\nn: u8,\npub fn save(self: *Store) void { self.flush(); }\nfn flush(self: *Store) void { _ = self; }\n",
        "src/main.zig: const std = @import(\"std\");\nconst Store = @import(\"Store.zig\");\nconst Allocator = std.mem.Allocator;\npub fn run(store: *Store, gpa: Allocator) void { store.save(); gpa.save(); }\n",
        "src/pen.zig: pub const Pen = struct { pub fn draw() void {} pub fn lift() void {} };\nconst Ink = struct { fn draw() void {} fn lift() void {} };\nconst Allocator = struct { fn save() void {} };\n",
        "src/Page.zig: n: u8,\npub fn turn() void {}\n",
        "src/art.zig: const Pen = @import(\"pen.zig\").Pen;\nconst Page = @import(\"Page.zig\");\nfn a() !void { const pen = try Pen.init(); pen.draw(); }\nfn b(page: Page) void { const pen = Pen{}; pen.lift(); page.turn(); }\nfn c() void { Pen.draw(); }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls src/Store.zig::save -> src/Store.zig::flush",
            "calls src/art.zig::a -> src/pen.zig::draw",
            "calls src/art.zig::b -> src/Page.zig::turn",
            "calls src/art.zig::b -> src/pen.zig::lift",
            "calls src/art.zig::c -> src/pen.zig::draw",
            "calls src/main.zig::run -> src/Store.zig::save",
        ]
    );
}

#[test]
fn a_call_on_an_unknown_type_goes_to_what_the_file_sees() {
    let files = [
        "lib/queue.js: export function make() { return { drain() {}, push() {} }; }\n",
        "lib/far.js: export const far = { settle() {} };\n",
        "lib/main.js: import { make } from './queue';\nexport function run(other) { const q = make(); q.drain(); q.push(1); other.settle(); console.drain(); }\n",
    ];
    // `drain` is the only member of that name main.js can see. Every
    // array has a `push`, `settle` is in a file that is not imported, and
    // `console` belongs to the language.
    assert_eq!(
        calls(&files),
        [
            "calls lib/main.js::run -> lib/queue.js::drain",
            "calls lib/main.js::run -> lib/queue.js::make"
        ]
    );
}

#[test]
fn the_top_level_of_a_file_belongs_to_the_file() {
    let found = lines(&[
        "src/a.ts: export function make() { return 1; }\nexport const LIMIT = 2;\n",
        "src/a.test.ts: import { make, LIMIT } from './a';\nimport './setup';\ndescribe('a', () => { it('makes', () => { expect(make()).toBe(LIMIT); }); });\n",
        "src/setup.ts: globalThis.ready = true;\n",
        "src/index.ts: export { make } from './a';\n",
    ]);
    assert_eq!(
        found,
        [
            // What a test calls and names at its top level, the files it
            // imports, and the file that index.ts exports from.
            "calls src/a.test.ts::a.test.ts -> src/a.ts::make",
            "names src/a.test.ts::a.test.ts -> src/a.ts::a.ts",
            "names src/a.test.ts::a.test.ts -> src/a.ts::value LIMIT:2:14",
            "names src/a.test.ts::a.test.ts -> src/setup.ts::setup.ts",
            "names src/index.ts::index.ts -> src/a.ts::a.ts",
        ]
    );
}

/// Among very many functions with one name, those a caller sees are looked up
/// by their paths. The result must be the same as among a few.
#[test]
fn one_of_very_many_of_its_name() {
    let own = |at: usize| format!("src/c{at}.ts: export class C{at} {{ turn() {{}} }}\n");
    let mut files: Vec<String> = (0..300).map(own).collect();
    files.push(
        "src/a.ts: import { C7 } from \"./c7\";\nexport function go(x) { x.turn(); }\n".into(),
    );
    files.extend((0..300).map(|at| {
        format!("go/p{at}/x.go: package p{at}\nfunc turn() {{}}\nfunc run() {{ turn() }}\n")
    }));
    let files: Vec<&str> = files.iter().map(String::as_str).collect();
    let found = calls(&files);
    assert_eq!(found.len(), 301);
    for call in found {
        let (from, to) = call["calls ".len()..].split_once(" -> ").unwrap();
        if from == "src/a.ts::go" {
            assert_eq!(to, "src/c7.ts::turn");
        } else {
            assert_eq!(from.replace("::run", "::turn"), to);
        }
    }
}

#[test]
fn a_name_alone_is_the_files_or_brought_into_it() {
    let found = calls(&[
        "src/core/time.ts: export function lazy() {}\nexport function fetch() {}\nexport function wait() {}\nexport function format() {}\n",
        "src/other/format.ts: export function format() {}\n",
        "packages/kit/index.ts: export function open() {}\n",
        "packages/kit/package.json: { \"name\": \"@acme/kit\" }",
        // `lazy` is from a package and `fetch` is the language's own,
        // so neither is linked although a function here has the same
        // name. `@/` stands for the source folder, `pause` is called
        // `wait` where it is declared, of two functions `format` the
        // imported one is meant, and `@acme/kit` is a package here.
        "src/app/main.ts: import { lazy } from 'react';\nimport { wait as pause, format } from '@/core/time';\nimport { open } from '@acme/kit';\nexport function main(done: () => void) { lazy(); fetch(); pause(); format(); open(); done(); }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls src/app/main.ts::main -> packages/kit/index.ts::open",
            "calls src/app/main.ts::main -> src/core/time.ts::format",
            "calls src/app/main.ts::main -> src/core/time.ts::wait",
        ]
    );
}

/// A package says itself what may be imported from it, mostly by the names of what
/// is built from its sources.
#[test]
fn a_package_of_the_project_is_known_by_its_manifest() {
    let found = |importer: &str, kit: &str| {
        lines(&[
            "ui/src/index.ts: export const all = 1;\n",
            "ui/src/parts/button.ts: export const button = 1;\n",
            "ui/src/own.ts: import '#parts/button';\n",
            "react/index.js: ",
            "react/package.json: { \"name\": \"react\", \"version\": \"0.0.0\" }",
            "app/a.ts: import '@acme/ui';\nimport '@acme/ui/button';\nimport 'react';\n",
            &format!("app/package.json: {importer}"),
            &format!("ui/package.json: {kit}"),
        ])
    };
    let importer =
        "{ \"dependencies\": { \"react\": \"^18.0.0\", \"@acme/ui\": \"workspace:*\" } }";
    let kit = "{ \"name\": \"@acme/ui\", \"exports\": { \".\": { \"types\": \"./dist/index.d.ts\", \"import\": \"./dist/index.mjs\" }, \"./*\": \"./dist/parts/*.js\" }, \"imports\": { \"#parts/*\": \"./src/parts/*.ts\" } }";
    let ui = [
        "names app/a.ts::a.ts -> ui/src/index.ts::index.ts",
        "names app/a.ts::a.ts -> ui/src/parts/button.ts::button.ts",
        "names ui/src/own.ts::own.ts -> ui/src/parts/button.ts::button.ts",
    ];
    assert_eq!(found(importer, kit), ui);
    // Nothing says that this `react` is from elsewhere.
    assert!(found("{}", kit).contains(&"names app/a.ts::a.ts -> react/index.js::index.js".into()));
    assert_eq!(found(importer, "{}"), NOTHING);
}

#[test]
fn a_name_alone_is_no_member_and_nothing_local() {
    // A method with the name of the function it calls, and an argument with
    // the name of an imported function.
    assert_eq!(
        calls(&[
            "b.ts: export function save() {}\nexport function done() {}\n",
            "a.ts: import { save, done } from './b';\nclass A { #x() {} save() { this.#x(); return save(); } }\nexport function f(done) { done(); }\nexport function* g(done) { done(); }\nexport function h(all) { for (const done of all) done(); }\nexport function i() { const own = () => 1; own(); }\nasync function j() { const { done } = (await import('./b')) as B; done(); }\nexport function k(all) { const own = () => 1; all.map((own) => own()); }\nexport function l(...done) { done(); }\n",
            // `save` is a value of this file, so calling it does not
            // reach the function `save` of another file.
            "c.ts: const save = once(1);\nexport const k = () => save();\n",
        ]),
        [
            "calls a.ts::i -> a.ts::own",
            "calls a.ts::j -> b.ts::done",
            "calls a.ts::save -> a.ts::#x",
            "calls a.ts::save -> b.ts::save",
        ]
    );
    assert_eq!(
        lines(&[
            "src/a.rs: pub fn text() {}\npub fn run() {}\n",
            "src/lib.rs: use crate::a::{run, text};\nfn a(run: fn()) { run(); }\nfn b() { let text = text(); drop(text); }\nfn c(v: V) { v.map(|text| text); }\nfn d(v: V) { if let Some(text) = v { drop(text); } }\nfn e(v: V) { match v { Some(text) => drop(text), V { text } => drop(text) } }\nfn f(v: V) { for text in v { drop(text); } }\nfn g(v: V) { match v { text @ 1 => drop(text), 2 | text => drop(text) } }\nfn h() { for text in text() {} }\nfn i() { if let Some(text) = text() {} }\n",
        ]),
        [
            "calls src/lib.rs::b -> src/a.rs::text",
            "calls src/lib.rs::h -> src/a.rs::text",
            "calls src/lib.rs::i -> src/a.rs::text",
            "names src/lib.rs::lib.rs -> src/a.rs::a.rs",
        ]
    );
    assert_eq!(
        lines(&[
            "b.py: def save(x): pass\n",
            "a.py: from b import save\nclass A:\n    def save(self):\n        save(self)\n    def open(self):\n        open('x')\ndef a(x, save: F = None): save(x)\ndef b(all): return [save for save in all]\ndef f(): return lambda save: save(1)\ndef g(): return dict(save=1)\ndef c():\n    if (save := x): save()\nlast = 1\ndef d():\n    global last\n    last += 1\ndef e(): last = 2\n",
        ]),
        [
            "names a.py::a.py -> b.py::b.py",
            "names a.py::d -> a.py::value last:13:1",
            "names a.py::save -> b.py::save"
        ]
    );
    assert_eq!(
        calls(&[
            "a.go: package a\ntype T int\nfunc (t T) save() { save() }\nfunc save() { size := size(1); _ = size }\nfunc size(n int) int { return n }\n"
        ]),
        [
            "calls a.go::save -> a.go::save@4",
            "calls a.go::save@4 -> a.go::size"
        ]
    );
    assert_eq!(
        calls(&["a.c: void run(int n) {}\nvoid go(void (*run)(int)) { run(1); }\n"]),
        NOTHING
    );
    // Nor is `::open()` the function of the project, or the name of a field, of
    // one of the values of an `enum` or of an argument with a default.
    assert_eq!(
        lines(&[
            "a.cc: const int LIMIT = 1;\nint open(int n) { return ::open(n); }\nenum class Kind { LIMIT };\nint a(int LIMIT = 2) { return LIMIT; }\nBox b() { return Box{.LIMIT = 1}; }\n"
        ]),
        NOTHING
    );
    // In Java a local variable does not hide a method of the same name.
    assert_eq!(
        calls(&[
            "A.java: class A { String name() { return null; } void go() { String name = name(); } }"
        ]),
        ["calls A.java::go -> A.java::name"]
    );
    assert_eq!(
        calls(&["a.kt: fun size() = 1\nfun go() { val size = size() }\n"]),
        ["calls a.kt::go -> a.kt::size"]
    );
}

#[test]
fn a_call_stays_in_its_language() {
    let found = lines(&[
        "a.py: def run():\n    return helper()\n",
        "b.go: package b\nfunc helper() int { return 1 }\n",
        "c.go: package b\nfunc run() int { return helper() }\n",
        // Nor does a name alone reach out of a package of Go.
        "d/d.go: package d\nfunc run() int { return helper() }\n",
    ]);
    assert_eq!(found, ["calls c.go::run -> b.go::helper"]);
}

#[test]
fn a_type_of_go_itself_is_none_of_the_projects() {
    assert_eq!(
        calls(&[
            "a.go: package a\nimport (\n\t\"bytes\"\n)\ntype Buffer struct{}\nfunc (b *Buffer) Flush() {}\nfunc a() { b := bytes.Buffer{}; b.Flush() }\nfunc c() { b := bytes.NewBuffer(nil); b.Flush() }\nfunc d() { b := NewBuffer(); b.Flush() }\nfunc NewBuffer() *Buffer { return &Buffer{} }\nfunc e() { b := new(Buffer); b.Drain() }\nfunc (b *Buffer) Drain() {}\ntype Other struct{}\nfunc (o *Other) Drain() {}\n"
        ]),
        [
            "calls a.go::d -> a.go::Flush",
            "calls a.go::d -> a.go::NewBuffer",
            "calls a.go::e -> a.go::Drain",
        ]
    );
}

#[test]
fn a_statement_or_an_argument_of_go_binds_names() {
    let found = lines(&[
        "a.go: package a\nvar item = 1\nfunc save() {}\nfunc a(v any) { switch save := v.(type) { case func(): save() } }\nfunc b(c chan func()) { select { case save := <-c: save() } }\nfunc d(c chan int) { select { case item = <-c: } }\nfunc e[item any](all ...item) { for save := range c { save() } }\nfunc f(save ...func()) any { save(); return T{item: 1} }\n",
    ]);
    assert_eq!(found, ["names a.go::d -> a.go::value item:2:5"]);
}

#[test]
fn a_name_with_a_default_is_bound_by_its_pattern() {
    let found = lines(&[
        "b.ts: export function done() {}\n",
        "a.ts: import { done } from './b';\nlet last = 1;\nexport function f({ x: done = 1 }) { done(); }\nexport function g([done = 1]) { done(); }\nexport function h(all) { [last = 1] = all; }\nexport function i(all) { for (last of all); }\nexport function j(all) { for ([last = 1] of all); }\n",
    ]);
    assert_eq!(
        found,
        [
            "names a.ts::a.ts -> b.ts::b.ts",
            // These only assign to a name of the file.
            "names a.ts::h -> a.ts::value last:2:5",
            "names a.ts::i -> a.ts::value last:2:5",
            "names a.ts::j -> a.ts::value last:2:5",
        ]
    );
}

#[test]
fn a_name_of_rust_means_the_one_constant_of_its_module() {
    let found = lines(&[
        "src/a.rs: const LIMIT: u8 = 1;\nmod inner { pub const MOST: u8 = 2; }\nfn a() -> u8 { other::LIMIT }\nfn b() -> u8 { self::LIMIT }\nfn c() -> u8 { inner::MOST }\nimpl Own { const LEAST: u8 = 3; }\nfn d() -> u8 { LEAST }\nfn e(v: u8) { match v { LIMIT => (), _ => () } }\n#[cfg(one)]\nconst TWICE: u8 = 1;\n#[cfg(two)]\nconst TWICE: u8 = 2;\nfn f() -> u8 { TWICE }\n",
    ]);
    assert_eq!(
        found,
        [
            "names src/a.rs::b -> src/a.rs::value LIMIT:1:7",
            "names src/a.rs::c -> src/a.rs::value MOST:2:23",
            "names src/a.rs::e -> src/a.rs::value LIMIT:1:7",
        ]
    );
}

#[test]
fn a_function_inside_another_is_called_only_from_there() {
    for (path, second, source) in [
        (
            "a.ts",
            2,
            "export function a() { function go() {} go(); }\nexport function b() { function go() {} go(); }\nexport function c() { go(); }\n",
        ),
        (
            "a.py",
            5,
            "def a():\n    def go(): pass\n    go()\ndef b():\n    def go(): pass\n    go()\ndef c(): go()\n",
        ),
        (
            "a.rs",
            2,
            "fn a() { fn go() {} go(); }\nfn b() { fn go() {} go(); }\nfn c() { go(); }\n",
        ),
        (
            "a.kt",
            3,
            "fun a() { fun go() {}\n go() }\nfun b() { fun go() {}\n go() }\nfun c() { go() }\n",
        ),
    ] {
        assert_eq!(
            calls(&[&format!("{path}: {source}")]),
            [
                format!("calls {path}::a -> {path}::go"),
                format!("calls {path}::b -> {path}::go@{second}"),
            ]
        );
    }
    let nested = "a.ts: function a() { function go() {} function b() { function go() {} go(); } }";
    assert_eq!(calls(&[nested]), ["calls a.ts::b -> a.ts::go@1"]);
    // A struct of Zig calls its own function and not that of its neighbour.
    assert_eq!(
        calls(&[
            "a.zig: const T = struct { fn go() void {} };\nconst U = struct { fn go() void {} fn run() void { go(); } };\n",
        ]),
        ["calls a.zig::run -> a.zig::go@2"]
    );
}

#[test]
fn an_imported_name_is_looked_for_where_it_is_from() {
    assert_eq!(
        calls(&[
            "a.ts: import { run, make, deep } from './b';\nimport other from './b';\nimport { gone } from './generated';\nimport { state } from './x.svelte.js';\nexport function a() { run(); make(); deep(); other(); gone(); state(); }\n",
            "b.ts: export const run = once(() => 1);\nexport default function named() {}\nexport { make } from './c';\nexport * from './b/d';\n",
            "b/d.ts: export function deep() {}\n",
            "c.ts: export function run() {}\nexport function make() {}\nexport function deep() {}\nexport function other() {}\nexport function gone() {}\n",
            "x.svelte: <script>export function state() {}</script>",
            "x.svelte.js: export function state() {}\n",
        ]),
        [
            // `b.ts` only exports these again.
            "calls a.ts::a -> b/d.ts::deep",
            "calls a.ts::a -> c.ts::make",
            "calls a.ts::a -> x.svelte.js::state",
        ]
    );
}

#[test]
fn a_path_of_rust_says_whose_function_is_called() {
    let store = "pub struct Store;\nimpl Store { pub fn new() -> Self { Store } pub fn open() { Self::new(); } }\npub fn read() {}\npub fn take() {}\npub const LIMIT: u8 = 1;\n";
    assert_eq!(
        lines(&[
            &format!("src/store.rs: {store}"),
            "src/other.rs: pub fn read() {}\n",
            "src/lib.rs: mod store;\nmod other;\nuse std::mem::take;\nuse crate::store::read;\nuse crate::store::Store as Kept;\nfn a() { Vec::new(); String::open(); std::fs::read(); take(); new(); }\nfn b() { read(); store::take(); Kept::open(); }\nfn read_all() { other::read(); }\nfn c() { <Kept as Load>::open(); }\nfn d() { Kept::<u8>::open(); }\nimpl Kit for u8 { fn keep() {} }\nfn e() { u8::keep(); }\nmod tests { use super::*; fn t() { super::b(); } }\n",
            "src/limit.rs: use crate::store::{self, LIMIT};\nfn c() -> u8 { store::take(); LIMIT }\n",
        ])
        .into_iter()
        .filter(|line| !line.contains("::struct ") && !line.ends_with("store.rs::store.rs"))
        .collect::<Vec<_>>(),
        [
            "calls src/lib.rs::b -> src/store.rs::open",
            "calls src/lib.rs::b -> src/store.rs::read",
            "calls src/lib.rs::b -> src/store.rs::take",
            "calls src/lib.rs::c -> src/store.rs::open",
            "calls src/lib.rs::d -> src/store.rs::open",
            "calls src/lib.rs::e -> src/lib.rs::keep",
            "calls src/lib.rs::read_all -> src/other.rs::read",
            "calls src/lib.rs::t -> src/lib.rs::b",
            "calls src/limit.rs::c -> src/store.rs::take",
            "calls src/store.rs::open -> src/store.rs::new",
            "names src/limit.rs::c -> src/store.rs::value LIMIT:5:11",
        ]
    );
}

#[test]
fn a_name_alone_in_a_class_of_cplusplus_means_its_own_member_first() {
    assert_eq!(
        calls(&[
            "a.cc: class A { void Close() {} };\nclass B { void Close() {} void Run() { Close(); Log(); std::sort(); } };\nvoid Log() {}\nvoid sort() {}\nint main() { Run(); }\n"
        ]),
        [
            "calls a.cc::Run -> a.cc::Close@2",
            "calls a.cc::Run -> a.cc::Log"
        ]
    );
}

#[test]
fn an_inherited_member_is_the_only_one_that_the_file_sees() {
    assert_eq!(
        calls(&[
            "a.ts: import { Kept } from './b';\nexport function a(kept: Kept) { kept.flush(); }\n",
            "b.ts: class Base { flush() {} }\nexport class Kept extends Base { keep() {} }\n",
            "c.ts: export class Other { flush() {} }\n",
        ]),
        ["calls a.ts::a -> b.ts::flush"]
    );
}

#[test]
fn a_function_of_what_has_no_name_is_called_from_within_it() {
    assert_eq!(
        calls(&[
            "a.scala: trait A { def run() = pour(1) }\n",
            "b.scala: object B { val b = new C { def pour(n: Int) = n\n def fill() = pour(2) } }\n",
        ]),
        ["calls b.scala::fill -> b.scala::pour"]
    );
    assert_eq!(
        calls(&[
            "a.rb: body = Struct.new(:body) do\n  def each; close; end\n  def close; end\nend\n"
        ]),
        ["calls a.rb::each -> a.rb::close"]
    );
}

#[test]
fn an_object_has_only_the_members_it_is_written_with() {
    assert_eq!(
        calls(&[
            "b.ts: export class Store { save() {} }\n",
            "a.ts: import { Store } from './b';\nconst top = { save: mock(), run() {} };\nexport function a() { const own = { save: mock() }; own.save(); top.save(); top.run(); }\nexport function b(any) { any.save(); }\n",
        ]),
        ["calls a.ts::a -> a.ts::run", "calls a.ts::b -> b.ts::save",]
    );
}

#[test]
fn a_crate_of_rust_is_found_by_the_end_of_its_name() {
    let mut files = vec![
        "crates/searcher/src/lib.rs: pub mod sink;\npub fn search() {}\npub fn to_string() {}\n",
        "crates/searcher/src/sink.rs: pub const LIMIT: u8 = 1;\npub fn pour() {}\n",
        "crates/core/main.rs: use again::again;\nuse grep_searcher::sink::LIMIT;\nuse grep_searcher::search;\nfn a() -> u8 { search(); grep_searcher::sink::pour(); LIMIT }\nfn b() { serde_json::to_string(); two_same::run(); same::run(); again::run(); }\n",
        // This folder is no crate, and of the next two either may be meant.
        "crates/json/ser.rs: pub fn to_string() {}\n",
        // Everything may be imported from some module, and a crate still is known.
        "crates/core/whole.rs: use other::*;\nfn c() { grep_searcher::search(); read(); ink::drip(); gone::read(); my_kit::draw(); }\n",
        "crates/core/read.rs: pub fn read() {}\n",
        "crates/core/ink.rs: pub fn drip() {}\n",
        "crates/my-kit/src/lib.rs: pub fn draw() {}\n",
        "a/same/src/lib.rs: pub fn run() {}\n",
        "b/same/src/lib.rs: pub fn run() {}\n",
    ];
    let of_user = |files: Sources| -> Vec<String> {
        let all = lines(files).into_iter();
        all.filter(|line| line.contains(" crates/core/")).collect()
    };
    assert_eq!(
        of_user(&files),
        [
            "calls crates/core/main.rs::a -> crates/searcher/src/lib.rs::search",
            "calls crates/core/main.rs::a -> crates/searcher/src/sink.rs::pour",
            "calls crates/core/whole.rs::c -> crates/core/ink.rs::drip",
            "calls crates/core/whole.rs::c -> crates/core/read.rs::read",
            "calls crates/core/whole.rs::c -> crates/my-kit/src/lib.rs::draw",
            "calls crates/core/whole.rs::c -> crates/searcher/src/lib.rs::search",
            "names crates/core/main.rs::a -> crates/searcher/src/sink.rs::value LIMIT:1:11",
            "names crates/core/main.rs::main.rs -> crates/searcher/src/lib.rs::lib.rs",
            "names crates/core/main.rs::main.rs -> crates/searcher/src/sink.rs::sink.rs",
        ]
    );
    files.push("old/searcher/src/lib.rs: ");
    assert_eq!(
        of_user(&files),
        [
            "calls crates/core/whole.rs::c -> crates/core/ink.rs::drip",
            "calls crates/core/whole.rs::c -> crates/core/read.rs::read",
            "calls crates/core/whole.rs::c -> crates/my-kit/src/lib.rs::draw",
        ]
    );
}

#[test]
fn a_program_or_test_of_rust_calls_the_library_of_its_package() {
    let user = "use mine::{run, store};\nfn a() { run(); store::open(); mine::store::open(); other::save(); }\n";
    let store = "pub fn open() {}\npub fn save() {}\npub fn run() {}\n";
    for path in [
        "tests/all.rs",
        "examples/all.rs",
        "benches/all.rs",
        "src/bin/all.rs",
        "src/main.rs",
    ] {
        let found = calls(&[
            "src/lib.rs: pub mod store;\npub fn run() {}\n",
            &format!("src/store.rs: {store}"),
            &format!("{path}: {user}"),
        ]);
        assert_eq!(
            found,
            [
                format!("calls {path}::a -> src/lib.rs::run"),
                format!("calls {path}::a -> src/store.rs::open"),
            ]
        );
    }
}

#[test]
fn the_name_of_an_inner_function_is_no_use_of_an_outer_one() {
    let source = "a.ts: function run() {}\nfunction a() {\n  function run() {}\n  run();\n  [1].map(run);\n}\nfunction b() {\n  [1].map(run);\n}\nfunction c() {\n  class Kit {}\n  new Kit();\n}\n";
    assert_eq!(
        of_kind("names", &[source]),
        [
            "names a.ts::b -> a.ts::run",
            // A class can be used from wherever it is.
            "names a.ts::c -> a.ts::class Kit:11:9",
        ]
    );
}

#[test]
fn a_word_of_ruby_calls_only_what_the_file_can_see() {
    let helper = "lib/helper.rb: def tidy\nend\n";
    let user = "def run\n  tidy()\nend\n";
    assert_eq!(calls(&[helper, &format!("lib/a.rb: {user}")]), NOTHING);
    let seeing = format!("require_relative 'helper'\n{user}");
    assert_eq!(calls(&[helper, &format!("lib/in/a.rb: {seeing}")]), NOTHING);
    assert_eq!(
        calls(&[helper, &format!("lib/a.rb: {seeing}")]),
        ["calls lib/a.rb::run -> lib/helper.rb::tidy"]
    );
}

#[test]
fn a_member_that_a_type_does_not_have_is_no_other_types_common_one() {
    let store = "export class Queue { push() {} drain() {} }\nexport class Store { save() {} }\n";
    let user = "a.ts: import { Store } from './store';\nexport function a(store: Store) { store.push(); store.drain(); }\n";
    assert_eq!(
        calls(&[&format!("store.ts: {store}"), user]),
        ["calls a.ts::a -> store.ts::drain"]
    );
}

#[test]
fn a_module_may_be_named_from_the_source_folder() {
    let user = "web/src/app/run.ts: import { a } from '@/core/a';\nimport { b } from '~/core/b';\nimport { c } from '#/core/c';\nimport { d } from '$lib/d';\nexport function run() { a(); b(); c(); d(); }\n";
    assert_eq!(
        calls(&[
            user,
            "web/src/core/a.ts: export function a() {}\n",
            "src/core/b.ts: export function b() {}\n",
            "core/c.ts: export function c() {}\n",
            "src/lib/d.ts: export function d() {}\n",
            // Another function of each name, so that the name alone is not enough.
            "other.ts: export function a() {}\nexport function b() {}\nexport function c() {}\nexport function d() {}\n",
        ]),
        [
            "calls web/src/app/run.ts::run -> core/c.ts::c",
            "calls web/src/app/run.ts::run -> src/core/b.ts::b",
            "calls web/src/app/run.ts::run -> src/lib/d.ts::d",
            "calls web/src/app/run.ts::run -> web/src/core/a.ts::a",
        ]
    );
}

/// What `super` means is in the type that is extended, also where the only
/// member of that name in sight is the one the call is made in.
#[test]
fn super_means_what_the_type_extends() {
    let python = "shop.py: from base import Base as Kept\nclass Shop(Kept):\n    def open(self):\n        super().open()\n    def shut(self):\n        super().shut()\n";
    assert_eq!(
        calls(&["base.py: class Base:\n    def open(self): pass\n", python,]),
        ["calls shop.py::open -> base.py::open"]
    );
    assert_eq!(
        calls(&[
            "Base.java: class Base { void open() {} }",
            // This one extends the `Base` of a library.
            "b/Shelf.java: package b;\nimport lib.Base;\nclass Shelf extends Base {\n void open() { super.open(); }\n}",
            "Shop.java: class Shop extends Base {\n void open() { super.open(); }\n void shut() { super.shut(); }\n Object own() { return new Object() { void run() { super.open(); } }; }\n}",
        ]),
        ["calls Shop.java::open -> Base.java::open"]
    );
    assert_eq!(
        calls(&[
            "Shop.cs: class Base { void Open() {} }\nclass Shop : Base {\n void Open() { base.Open(); }\n void Shut() { base.Shut(); }\n}"
        ]),
        ["calls Shop.cs::Open@3 -> Shop.cs::Open"]
    );
    assert_eq!(
        calls(&[
            "base.ts: export class Base { open() {} }\n",
            "shop.ts: import { Base as Kept } from './base';\nclass Shop extends Kept {\n open() { super.open(); }\n shut() { super.shut(); }\n}\n",
            "list.js: class List extends Array { push(a) { super.push(a); } keep() { super.keep(); } }\n",
        ]),
        ["calls shop.ts::open -> base.ts::open"]
    );
}

#[test]
fn what_wraps_something_does_not_call_itself() {
    assert_eq!(
        calls(&[
            "Shop.java: class Shop { void close() { delegate().close2(); }\n void close2() { delegate().close2(); } }",
        ]),
        ["calls Shop.java::close -> Shop.java::close2"]
    );
    // On the same type it is a recursion, and in some languages it mostly is one
    // where the type is not known either.
    for (path, source) in [
        (
            "a.java",
            "class Tree { void walk(Tree child) { child.walk(null); } }",
        ),
        ("a.ts", "class Tree { walk(child) { child.walk(); } }"),
        (
            "a.rs",
            "impl Tree { fn walk(&self) { for child in all() { child.walk(); } } }",
        ),
        (
            "a.zig",
            "const Tree = struct { fn walk() void { const child = next(); child.walk(); } };",
        ),
    ] {
        assert_eq!(
            calls(&[&format!("{path}: {source}")]),
            [format!("calls {path}::walk -> {path}::walk")]
        );
    }
}

#[test]
fn a_type_may_be_written_by_way_of_its_module() {
    let script =
        "export class Store { run() {} }\nexport namespace Tool { export function run() {} }\n";
    let python = "class Store:\n    def run(self): pass\nclass Other:\n    def run(self): pass\n";
    let zig = "pub const Store = struct { pub fn run() void {} };\nconst Other = struct { fn run() void {} };\n";
    for (module, types, path, source) in [
        (
            "store.ts",
            script,
            "a.ts",
            "import * as store from './store';\nfunction go(x: store.Store) { x.run(); }",
        ),
        (
            "store.ts",
            script,
            "a.ts",
            "import { Store } from './store';\nfunction go(x: unknown) { (x as Store).run(); }",
        ),
        (
            "store.py",
            python,
            "a.py",
            "import store\ndef go(x: store.Store): x.run()",
        ),
        (
            "store.py",
            python,
            "a.py",
            "import store\ndef go():\n    x = store.Store()\n    x.run()",
        ),
        (
            "store.zig",
            zig,
            "a.zig",
            "const store = @import(\"store.zig\");\nfn go(x: *store.Store) void { x.run(); }",
        ),
    ] {
        let found = calls(&[&format!("{module}: {types}"), &format!("{path}: {source}")]);
        assert_eq!(
            found,
            [format!("calls {path}::go -> {module}::run")],
            "{source}"
        );
    }
    // The type of a package is not the one of the project. A function in a
    // `namespace` is called by the name of that.
    let found = calls(&[
        &format!("store.ts: {script}"),
        "a.ts: import * as react from 'react';\nimport { Tool } from './store';\nfunction go(x: react.Store) { x.run(); }\nfunction use() { Tool.run(); }",
    ]);
    assert_eq!(found, ["calls a.ts::use -> store.ts::run@2"]);
}

#[test]
fn a_template_for_one_type_has_members() {
    let source = "main.cc: namespace fmt {\ntemplate <> struct formatter<int> { int format(int x) { return x; } };\n}\nstruct Box::Inner { int size() { return 1; } };\nint main() { return fmt::format(1) + size(); }";
    assert!(calls(&[source]).is_empty());
}

#[test]
fn what_the_language_provides_is_not_looked_for_in_other_files() {
    assert_eq!(
        calls(&[
            "a.c: int printf(char *s) { return 0; }\nint own() { return printf(\"\"); }",
            "b.c: int main() { return printf(\"\"); }",
            "a.kt: fun check(all: Int) {}\n",
            "b.kt: fun go() {\n check(1)\n}\n",
            "List.scala: def List() = 1",
            "Main.scala: class Main { def go() = List() }",
        ]),
        ["calls a.c::own -> a.c::printf"]
    );
}

#[test]
fn a_member_may_have_the_name_of_what_the_language_provides() {
    assert_eq!(
        calls(&[
            "a.kt: class A {\n fun go() {\n  check(1)\n  error(1)\n }\n fun check(all: Int) {}\n}\nclass B {\n fun error(all: Int) {}\n}\n",
            "a.swift: class A { func go() { print() }\n func print() {} }\n",
            "a.rb: class A\n def go\n  format(1)\n end\n def format(x)\n end\nend\n",
            "a.scala: class A { def go() = print()\n def print() = 1 }\n",
            "a.cc: class A { void go() { free(); }\n void free() {} };\n",
        ]),
        [
            "calls a.cc::go -> a.cc::free",
            "calls a.kt::go -> a.kt::check",
            "calls a.rb::go -> a.rb::format",
            "calls a.scala::go -> a.scala::print",
            "calls a.swift::go -> a.swift::print",
        ]
    );
}

#[test]
fn a_static_function_of_c_is_known_to_its_own_file() {
    assert_eq!(
        calls(&[
            "deps/reader.c: static int make(int a) { return a; }\nstatic int shut(int a) { return make(a); }\nint read(void) { return make(1); }",
            "src/object.c: int make(int a) { return a; }",
            // That of a header is known to those that include it.
            "src/kit.h: static int half(int a) { return a / 2; }",
            "src/main.c: int main(void) { return make(1) + shut(2) + half(4); }",
        ]),
        [
            "calls deps/reader.c::read -> deps/reader.c::make",
            "calls deps/reader.c::shut -> deps/reader.c::make",
            "calls src/main.c::main -> src/kit.h::half",
            "calls src/main.c::main -> src/object.c::make"
        ]
    );
    // The rest of an `else` that the preprocessor cut off is no function.
    assert!(
        lines(&["cut.c: int a(int x) {\n#ifdef A\n if (x) {\n }\n else\n#endif\n if (x) { return 1; }\n return 0;\n}\n}\nelse if (y) { b(); }\n"])
            .iter()
            .all(|line| !line.contains("::if"))
    );
}

#[test]
fn what_is_exported_under_another_name_is_found_by_that() {
    let user = "a.ts: import { run } from './b';\nimport Kind from './k';\nexport function a(x: Kind) { run(x); }\n";
    let mut found = lines(&[
        user,
        "b.ts: function load() {}\nexport { load as run };\n",
        "c.ts: export function run() {}\n",
        "k.d.ts: interface Sort { a: 1 }\nexport default Sort;\n",
        "old.ts: import Box = require('./box');\nexport function a() { Box.run(); return new Box(); }\n",
        "box.ts: class Case { static run() {} }\nexport = Case;\n",
    ]);
    found.retain(|line| line.contains("::a "));
    assert_eq!(
        found,
        [
            "names a.ts::a -> b.ts::load",
            "names a.ts::a -> k.d.ts::interface Sort:1:11",
            "names old.ts::a -> box.ts::class Case:1:7",
        ]
    );
}

/// The first call after `Store::open()` or `new Store()` is made on a `Store`,
/// and the ones after that most likely are too.
#[test]
fn a_chain_of_calls_begins_with_the_type_it_makes() {
    let mut found = calls(&[
        "src/lib.rs: use std::process::Command;\npub struct Store;\nimpl Store {\n    pub fn open() -> Store { Store }\n    pub fn deep(self) -> Store { self }\n    pub fn arg(self) -> Store { self }\n}\npub struct Other;\nimpl Other { pub fn deep(&self) {} }\nfn one() { Store::open().deep(); }\nfn two() { Store::open().arg().deep(); }\nimpl Store { fn four() { Self::open().arg::<u8>().deep(); } }\nfn three() { Command::new(\"a\").arg(\"b\").arg(\"c\"); }\n",
        "web/a.ts: export class Pen { draw() {} }\nexport class Ink { draw() {} }\nexport function go() { new Pen().draw(); }\n",
    ]);
    found.retain(|line| !line.ends_with("::open"));
    assert_eq!(
        found,
        [
            "calls src/lib.rs::four -> src/lib.rs::arg",
            "calls src/lib.rs::four -> src/lib.rs::deep",
            "calls src/lib.rs::one -> src/lib.rs::deep",
            "calls src/lib.rs::two -> src/lib.rs::arg",
            "calls src/lib.rs::two -> src/lib.rs::deep",
            "calls web/a.ts::go -> web/a.ts::draw",
        ]
    );
}

/// A name in a crate that is not where its path leads was exported again, which
/// a function without `pub` cannot be.
#[test]
fn private_functions_of_rust_are_not_exported_again() {
    let found = calls(&[
        "kit/src/lib.rs: mod a;\nmod b;\npub use a::shown;\n",
        "kit/src/a.rs: impl A { pub fn shown() {} }\npub fn shown() {}\nuse crate::c::hidden;\nfn a() { hidden(); }\n",
        "kit/src/b.rs: fn hidden() {}\nmod tests { fn t() { super::hidden(); } }\n",
        "app/src/main.rs: fn main() { kit::shown(); kit::hidden(); }\nfn other() { kit::a::shown(); }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls app/src/main.rs::main -> kit/src/a.rs::shown@2",
            "calls app/src/main.rs::other -> kit/src/a.rs::shown@2",
            "calls kit/src/b.rs::t -> kit/src/b.rs::hidden",
        ]
    );
}

/// `queue.peek()` within `assert!` is a member and not the function `peek`, and
/// `test` in an attribute is a word of the compiler.
#[test]
fn a_word_in_a_macro_or_an_attribute_of_rust_is_no_name() {
    let found = lines(&[
        "tests/a.rs: const END: usize = 3;\nfn peek() { let queue = make(); assert!(queue.peek()); }\nfn other() { let queue = make(); assert!(queue.peek(), 0..END); }\n",
    ]);
    assert_eq!(
        found,
        ["names tests/a.rs::other -> tests/a.rs::value END:1:7"]
    );
    let found = lines(&[
        "tests/a.rs: #[cfg(all(unix, test))]\nfn test() {}\nfn port() {}\n#[arg(test, parser = port)]\nstruct Args;\nfn unix() { if cfg!(unix) {} }\n",
    ]);
    assert_eq!(found, ["names tests/a.rs::a.rs -> tests/a.rs::port"]);
}

#[test]
fn a_macro_of_rust_that_says_when_to_compile_is_read() {
    let found = calls(&[
        "src/a.rs: cfg_net! {\n    #[cfg(unix)]\n    impl Store {\n        fn bind(&self) { open(); }\n    }\n}\nfn open() {}\ncfg_if! {\n    if #[cfg(unix)] {\n        fn close() { open(); }\n    }\n}\n",
    ]);
    assert_eq!(found, ["calls src/a.rs::bind -> src/a.rs::open"]);
}

/// `cache.get()` on an imported value may be any `get`, but on a value that is
/// made at the top level the type is known.
#[test]
fn common_names_need_a_type() {
    let found = calls(&[
        "store.ts: export class Store { get() {} drain() {} }\nexport const cache = make();\n",
        "a.ts: import { cache, Store } from './store';\nconst own = new Store();\nexport function guess() { cache.get(); cache.drain(); }\nexport function sure() { own.get(); }\n",
        "kit/state.py: class Bag:\n    def get(self): pass\n\ncurrent = make()\n",
        "kit/use.py: from .state import current\n\ndef read():\n    return current.get()\n",
    ]);
    assert_eq!(
        found,
        [
            "calls a.ts::guess -> store.ts::drain",
            "calls a.ts::sure -> store.ts::get",
        ]
    );
}

/// A type within a template of C++ is not another type of the same name.
#[test]
fn types_in_templates_of_cpp_keep_apart() {
    let found = calls(&[
        "list.h: template <class T> class List {\n public:\n  class Iterator { public: bool Valid() const; void Skip(); Node* node_; };\n};\nclass Node { void Turn() {} };\nclass Leaf { void Turn() {} };\ntemplate <class T> bool List<T>::Iterator::Valid() const { return true; }\ntemplate <class T> void List<T>::Iterator::Skip() { Valid(); node_->Turn(); }\n",
        "iterator.h: class EXPORT Iterator {\n public:\n  class EXPORT Inner { public: int size() { return 1; } };\n  virtual bool Valid() const = 0;\n};\n",
        "use.cc: #include \"list.h\"\n#include \"iterator.h\"\nbool run(Iterator* it) { return it->Valid(); }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls list.h::Skip -> list.h::Turn",
            "calls list.h::Skip -> list.h::Valid",
        ]
    );
}

/// A test of GoogleTest is a member of the class it names first.
#[test]
fn tests_with_a_fixture_call_its_members() {
    let found = calls(&[
        "code.h: inline int Read(int at) { return at; }\n",
        "log_test.cc: #include \"code.h\"\nclass LogTest : public testing::Test {\n public:\n  int Read() { return 1; }\n};\nTEST_F(LogTest, Empty) { Read(); }\nTEST_P(LogTest, Full) { Read(); }\nTEST(Log, Free) { Read(1); }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls log_test.cc::TEST -> code.h::Read",
            "calls log_test.cc::TEST_F -> log_test.cc::Read",
            "calls log_test.cc::TEST_P -> log_test.cc::Read",
        ]
    );
}

/// `self.inner.len()` in `len` is no call of itself.
#[test]
fn what_hands_a_call_on_in_rust_does_not_call_itself() {
    let found = calls(&[
        "src/lib.rs: pub struct Inner;\npub struct Outer { inner: Inner, next: Box<Outer> }\nimpl Outer {\n    fn size(&self) { self.inner.size(); }\n    fn depth(&self) { self.next.depth(); }\n    fn wide(&self) { self.0.wide(); }\n    fn high(&self) { self.project().inner.high(); }\n    fn handle(&self) { std::io::stdin().handle(); }\n}\nimpl Inner { fn other(&self) {} }\n",
    ]);
    assert_eq!(found, ["calls src/lib.rs::depth -> src/lib.rs::depth"]);
}

/// Many projects have a type of the same name as one of a library. A program beside
/// a library names that by its crate as well.
#[test]
fn a_path_from_another_crate_does_not_lead_into_the_own_one() {
    let source = "use net::Pipe;\nuse std::io;\npub struct Error;\nimpl Error { pub fn new() {} }\nimpl Pipe { pub fn new() {} }\nfn a() { io::Error::new(); net::Error::new(); Pipe::new(); }\nfn b() { Error::new(); crate::Error::new(); }\n";
    let program = "fn c() { mine::Error::new(); }\n";
    assert_eq!(
        calls(&[
            &format!("src/lib.rs: {source}"),
            &format!("src/main.rs: {program}"),
            "src/net/tests/all.rs: fn d() { other::Error::new(); }\n",
        ]),
        [
            "calls src/lib.rs::b -> src/lib.rs::new",
            "calls src/main.rs::c -> src/lib.rs::new",
        ]
    );
}

/// The crate of a test or of a program may begin in a folder of any name, and all
/// that a module has may be imported at once.
#[test]
fn a_crate_of_rust_may_begin_in_any_folder() {
    assert_eq!(
        lines(&[
            "tests/all/main.rs: mod kit;\n",
            "tests/all/kit.rs: pub struct Pen;\npub fn draw() {}\n",
            "tests/all/deep/a.rs: use crate::kit::draw;\nfn a() { draw(); }\n",
            "tests/all/deep/b.rs: use crate::kit::*;\nstruct Ink;\nfn b(pen: Pen, ink: Ink) {}\n",
        ]),
        [
            "calls tests/all/deep/a.rs::a -> tests/all/kit.rs::draw",
            "names tests/all/deep/a.rs::a.rs -> tests/all/kit.rs::kit.rs",
            "names tests/all/deep/b.rs::b -> tests/all/deep/b.rs::struct Ink:2:8",
            "names tests/all/deep/b.rs::b -> tests/all/kit.rs::struct Pen:1:12",
            "names tests/all/deep/b.rs::b.rs -> tests/all/kit.rs::kit.rs",
        ]
    );
}

/// What a module exports again mostly comes from its own folder.
#[test]
fn what_is_exported_again_is_looked_for_below_the_module_first() {
    let run = "pub fn run() {}\n";
    assert_eq!(
        calls(&[
            "kit/src/lib.rs: pub mod time;\n",
            "kit/src/time/mod.rs: pub use later::run;\n",
            &format!("kit/src/time/later.rs: {run}"),
            &format!("kit/src/other.rs: {run}"),
            "app/src/main.rs: fn a() { kit::time::run(); }\n",
            "a.ts: import { open } from './store';\nfunction a() { open(); }\n",
            "store/index.ts: export { open } from './open';\n",
            "store/open.ts: export function open() {}\n",
            "other.ts: export function open() {}\n",
        ]),
        [
            "calls a.ts::a -> store/open.ts::open",
            "calls app/src/main.rs::a -> kit/src/time/later.rs::run",
        ]
    );
}

/// A function of Zig that returns a struct is the name of that struct.
#[test]
fn a_struct_that_a_function_of_zig_returns_has_members() {
    let queue = "pub fn Queue(T: type) type {\n    return struct {\n        const Self = @This();\n        pub fn init() Self { return .{}; }\n        pub fn push(self: *Self, one: T) void { self.grow(); _ = one; }\n        fn grow(self: *Self) void { _ = self; }\n    };\n}\nconst Other = struct { pub fn push() void {} };\n";
    let user = "const Queue = @import(\"queue.zig\").Queue;\nfn a(all: *Queue(u8)) void { all.push(1); }\nfn b() void { var all = Queue(u8).init(); all.push(1); }\n";
    assert_eq!(
        lines(&[
            &format!("queue.zig: {queue}"),
            &format!("user.zig: {user}"),
            "all.zig: pub const Queue = @import(\"queue.zig\").Queue;\n",
            "last.zig: const all = @import(\"all.zig\");\nfn c() type { return all.Queue(u8); }\n",
        ])
        .into_iter()
        .filter(|line| line.contains("push") || line.contains("last.zig::c"))
        .collect::<Vec<_>>(),
        [
            "calls queue.zig::push -> queue.zig::grow",
            "calls user.zig::a -> queue.zig::push",
            "calls user.zig::b -> queue.zig::push",
            "names last.zig::c -> all.zig::value Queue:1:11",
        ]
    );
}

/// What is written for every `T` belongs to no type called `T`, which other code
/// has too and means something else by.
#[test]
fn members_for_any_type_of_rust_are_of_no_type() {
    let source = "impl<'a, T: Load> Load for &'a T { fn load(&self) { (**self).load() } fn both(&self) { self.load(); } }\nfn go<T: Load>(one: T) { one.load(); T::load(); }\nstruct Kept<T>(T);\nimpl<T> Kept<T> { fn keep(&self) { self.hold(); } fn hold(&self) {} }\n";
    assert_eq!(
        calls(&[&format!("src/lib.rs: {source}")]),
        [
            "calls src/lib.rs::both -> src/lib.rs::load",
            "calls src/lib.rs::keep -> src/lib.rs::hold",
        ]
    );
}

/// The members of `[u8]` belong to a type without a name. They are no functions
/// that can be called alone, and what `self` is there is not known.
#[test]
fn members_of_a_slice_of_rust_are_members() {
    let source = "src/lib.rs: pub trait Total { fn total(&self); }\nimpl Total for [u8] { fn total(&self) { self.len(); } }\nstruct Bag;\nimpl Bag { fn len(&self) {} }\nfn alone() { total(); }\n";
    assert_eq!(calls(&[source]), NOTHING);
}

#[test]
fn a_private_or_nested_type_is_no_other_files() {
    // `Bar` in B.swift is the one within Second, which has no key.
    let found = lines(&[
        "A.swift: private struct Bar {}\nstruct Shown {}\nprivate func help() {}\n",
        "B.swift: struct Second {\n struct Bar {}\n func run() { Bar(); Shown(); help() }\n}\n",
        "C.swift: struct Third { var bar: Bar }\n",
        "F.swift: struct Bar {}\n",
        "D.kt: private class Node\nprivate fun mend() {}\n",
        "E.kt: class Tree(val node: Node) { fun grow() { mend() } }\n",
    ]);
    assert_eq!(
        found,
        [
            "names B.swift::run -> A.swift::struct Shown:2:8",
            "names C.swift::struct Third:1:8 -> F.swift::struct Bar:1:8",
        ]
    );
}

#[test]
fn a_nested_type_is_that_of_the_file_or_of_the_longest_package() {
    let found = calls(&[
        "A.java: class A { static class Node { void mend() {} } void go(Node n, B b) { n.mend(); } }",
        "B.java: class B { static class Node { void mend() {} } }",
    ]);
    assert_eq!(found, ["calls A.java::go -> A.java::mend"]);
    let found = lines(&[
        "test/a/Ring.java: package a;\nclass Ring { static class Node {} }\n",
        "src/a/b/Tree.java: package a.b;\npublic class Tree { public static class Node {} }\n",
        "test/a/TreeTest.java: package a;\nimport a.b.Tree.Node;\nclass TreeTest { Node node; }\n",
    ]);
    assert!(
        found.contains(
            &"names test/a/TreeTest.java::class TreeTest:3:7 -> src/a/b/Tree.java::class Node:2:41"
                .to_owned()
        ),
        "{found:?}"
    );
}

#[test]
fn members_that_are_imported_or_inherited_are_called_by_their_name() {
    let found = calls(&[
        "a/Text.java: package a;\npublic class Text { public static void lower() {} }\n",
        "a/Marks.java: package a;\npublic class Marks { public static void upper() {} }\n",
        "a/Asserts.java: package a;\npublic class Asserts { public static void same() {} }\n",
        "a/Module.java: package a;\npublic class Module { void bind() {} }\n",
        "b/Use.java: package b;\nimport static a.Text.lower;\nimport static lib.Marks.upper;\nimport static a.Asserts.*;\nimport a.Module;\nclass Use {\n void run() { lower(); upper(); same(); }\n Module made() { return new Module() { void configure() { bind(); } }; }\n}\nclass Other { void bind() {} }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls b/Use.java::configure -> a/Module.java::bind",
            "calls b/Use.java::run -> a/Asserts.java::same",
            "calls b/Use.java::run -> a/Text.java::lower",
        ]
    );
}

#[test]
fn an_object_is_not_what_a_type_extends() {
    let found = lines(&["a.scala: trait Reads\nobject Reads { }\nclass Ints extends Reads\n"]);
    assert_eq!(
        found,
        ["names a.scala::class Ints:3:7 -> a.scala::trait Reads:1:7"]
    );
    let found = lines(&["a.kt: object Reads\nclass Ints : Reads()\n"]);
    assert_eq!(
        found,
        ["names a.kt::class Ints:2:7 -> a.kt::class Reads:1:8"]
    );
}

#[test]
fn a_property_of_c_sharp_is_not_the_type_of_its_name() {
    let found = lines(&[
        "Types.cs: public class Result {}\npublic class Map {}\npublic class Id {}\n",
        "Use.cs: class Use {\n void Run() { Result = 1; var x = new Use { Id = 2 }; Map<Id>(Result); G(nameof(Map)); G(x.Next.Id); }\n}\n",
    ]);
    assert_eq!(
        found,
        [
            "names Use.cs::Run -> Types.cs::class Id:3:14",
            "names Use.cs::Run -> Types.cs::class Map:2:14",
            "names Use.cs::Run -> Use.cs::class Use:1:7",
        ]
    );
}

#[test]
fn a_file_of_c_sharp_sees_all_parts_of_a_class_it_uses() {
    let found = calls(&[
        "Base.cs: public partial class Base { void Start() {} }\n",
        "Base.Async.cs: public partial class Base { void Later() {} }\n",
        "Use.cs: class Use : Base { void Run() { Start(); Later(); } }\n",
        // These two classes share no more than a name with those before.
        "Far.cs: namespace Far { public partial class Base { void Start() {} } }\n",
        "One.cs: class Row { void Fill() {} }\nclass One { void Run(Row[] rows) { rows[0].Fill(); ((Row)rows).Fill(); } }\n",
        "Two.cs: class Row { void Fill() {} }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls One.cs::Run -> One.cs::Fill",
            "calls Use.cs::Run -> Base.Async.cs::Later",
            "calls Use.cs::Run -> Base.cs::Start",
        ]
    );
    // What extends the class is linked to the part in the file of its name.
    let found = lines(&[
        "Base.Async.cs: public partial class Base {}\n",
        "Base.cs: public partial class Base {}\n",
        "Use.cs: class Use : Base {}\n",
    ]);
    assert_eq!(
        found,
        ["extends Use.cs::class Use:1:7 -> Base.cs::class Base:1:22"]
    );
}

#[test]
fn a_whole_name_of_php_says_which_type_is_meant() {
    let found = lines(&[
        "src/Test/Base.php: <?php\nnamespace App\\Test;\nclass Base { function record() {} }\n",
        "src/Base.php: <?php\nnamespace App;\nclass Base { }\n",
        "tests/A.php: <?php\nnamespace App;\nclass A extends \\App\\Test\\Base { function run() { $this->record(); new Base(); new \\Lib\\Base(); new \\Base(); } }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls tests/A.php::run -> src/Test/Base.php::record",
            "extends tests/A.php::class A:3:7 -> src/Test/Base.php::class Base:3:7",
            "names tests/A.php::run -> src/Base.php::class Base:3:7",
        ]
    );
}

#[test]
fn what_ruby_has_itself_is_none_of_the_projects() {
    let found = lines(&[
        "lib/table.rb: module Table\n  class File\n    def self.join\n    end\n  end\nend\ndef site\nend\n",
        "lib/page.rb: class Page\n  def run\n    File.join\n    site\n  end\nend\n",
    ]);
    assert_eq!(found, NOTHING);
}

#[test]
fn a_block_in_a_class_of_ruby_calls_its_members() {
    let found = calls(&[
        "test/helper.rb: class UnitTest\n  def folder\n  end\n  def include\n  end\nend\n",
        "test/a.rb: require_relative \"helper\"\nclass ATest < UnitTest\n  include Paths\n  should \"open\" do\n    folder\n  end\nend\n",
        "test/b.rb: require_relative \"helper\"\nclass BTest < UnitTest\n  should \"open\" do\n    folder = 1\n    folder\n  end\nend\n",
    ]);
    assert_eq!(found, ["calls test/a.rb::a.rb -> test/helper.rb::folder"]);
}

#[test]
fn a_subscript_of_swift_is_no_call() {
    let found = calls(&[
        "a.swift: struct Input {\n func element(at: Int) {}\n func run() { element[1] }\n func go() { element(at: [2]) }\n}\n",
    ]);
    assert_eq!(found, ["calls a.swift::go -> a.swift::element"]);
}

#[test]
fn the_folder_of_a_repository_of_go_is_known_by_its_package() {
    let source = "package doc\nimport \"github.com/x/cobra\"\nfunc Gen(c *cobra.Command) {}\n";
    let found = |package: &str| {
        let command = format!("package {package}\ntype Command struct{{}}\n");
        lines(&[
            &format!("command.go: {command}"),
            &format!("doc/gen.go: {source}"),
        ])
    };
    assert_eq!(
        found("cobra"),
        ["names doc/gen.go::Gen -> command.go::struct Command:2:6"]
    );
    assert_eq!(found("main"), NOTHING);
    // The path of a module that others can import has a dot in its first part.
    let source = source.replace("github.com/x/", "");
    let command = "package cobra\ntype Command struct{}\n";
    let found = lines(&[
        &format!("command.go: {command}"),
        &format!("doc/gen.go: {source}"),
    ]);
    assert_eq!(found, NOTHING);
}

#[test]
fn a_package_of_go_does_not_use_its_tests() {
    let found = lines(&[
        "a.go: package a\nfunc Run(h Handler) { h.Serve(); help(); use(Limit) }\n",
        "a_test.go: package a\nfunc (f *fake) Serve() {}\nfunc help() {}\nfunc TestA() { Run(nil); help() }\nconst Limit = 1\n",
        "cmd/b.go: package main\nimport \"x.com/a\"\nfunc main() { use(a.Limit) }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls a_test.go::TestA -> a.go::Run",
            "calls a_test.go::TestA -> a_test.go::help",
        ]
    );
}

#[test]
fn a_file_of_javascript_without_imports_shares_names_with_others() {
    let user = "const save = once();\nfunction go() { run(); save(); }\nclass Own { turn() { turn(); } }\n";
    let found = |user: &str| {
        let other = "b.js: function run() {}\nfunction save() {}\n";
        calls(&[&format!("a.js: {user}"), other, "c.js: "])
    };
    assert_eq!(found(user), ["calls a.js::go -> b.js::run"]);
    assert_eq!(found(&format!("import './c';\n{user}")), NOTHING);
}

/// Also where a second file only exports the object again.
#[test]
fn a_member_is_taken_out_of_an_exported_object_by_name() {
    let own = "a.js: module.exports = { run() {}, stop() {} };\n";
    let user = "go.js: const { run } = require('./a');\nconst { stop } = require('./all');\nconst { turn } = require('kit');\nexport function go() { run(); stop(); turn(); }\n";
    let found = calls(&[
        own,
        "all.js: module.exports = require('./a');\n",
        user,
        "run.js: module.exports = { run() {} };\n",
        "kit/index.js: module.exports = { turn() {} };\n",
        "kit/package.json: { \"name\": \"kit\" }",
    ]);
    assert_eq!(
        found,
        [
            "calls go.js::go -> a.js::run",
            "calls go.js::go -> a.js::stop",
            "calls go.js::go -> kit/index.js::turn",
        ]
    );
}

#[test]
fn a_name_that_is_bound_again_has_no_longer_the_same_type() {
    let source = "a.ts: class Store { save() {} }\nclass Other { save() {} }\nexport function a(item: Store) { for (const item of all) item.save(); }\n";
    assert_eq!(calls(&[source]), NOTHING);
}

/// The overloads of one function count as one, but not functions of two files.
#[test]
fn a_name_alone_means_the_one_function_that_there_is() {
    let found = calls(&[
        "a.kt: fun help() {}\nfun help(n: Int) {}\nfun both() {}\n",
        "b.kt: fun both() {}\n",
        "c.kt: fun run() {\n help()\n both()\n}\n",
    ]);
    assert_eq!(found, ["calls c.kt::run -> a.kt::help"]);
}

/// A function of Kotlin, Scala or PHP is the one of the own package or the one that
/// is imported, and no other of its name.
#[test]
fn a_function_is_looked_for_in_the_packages_a_file_sees() {
    let one = "one/A.kt: package one\nfun turn() {}\nfun User.greet() {}\n";
    let two = "two/B.kt: package two\nfun turn() {}\nfun only() {}\n";
    let found = |user: &str| calls(&[one, two, &format!("three/C.kt: {user}")]);
    let user = "fun run(x: List<Any>) {\n turn()\n only()\n x[0].greet()\n}\n";
    let opened = ["calls three/C.kt::run -> one/A.kt::turn"];
    let greeted = ["calls three/C.kt::run -> one/A.kt::greet"];
    let both = [greeted[0], opened[0]];
    assert_eq!(found(&format!("package three\n{user}")), NOTHING);
    assert_eq!(found(&format!("package one\n{user}")), both);
    assert_eq!(
        found(&format!("package three\nimport one.greet\n{user}")),
        greeted
    );
    assert_eq!(
        found("package two\nimport one.turn\nfun run() {\n turn()\n}\n"),
        opened
    );
    // This one is a member of `Kind`, whatever the package has beside it.
    assert_eq!(
        found("package three\nimport one.Kind.turn\nfun run() {\n turn()\n}\n"),
        NOTHING
    );
    // What is imported is mostly used with the types of the file it is in.
    let wheel = |package: &str| {
        format!(
            "{package}.kt: package {package}\nfun make() {{}}\nclass Wheel {{\n fun spin() {{}}\n}}\n"
        )
    };
    let user = "c.kt: package c\nimport a.make\nfun run(x: List<Any>) {\n x[0].spin()\n}\n";
    assert_eq!(
        calls(&[&wheel("a"), &wheel("b"), user]),
        ["calls c.kt::run -> a.kt::spin"]
    );
    // Which of two files beside each other is meant is not known.
    let beside = "one/D.kt: package one\nfun turn(n: Int) {}\n";
    let user = "one/C.kt: package one\nfun run() {\n turn()\n}\n";
    assert_eq!(calls(&[one, beside, user]), NOTHING);
    assert_eq!(
        calls(&[
            "a/package.scala: package object a {\n  def turn() = 1\n}\n",
            "b/B.scala: package b\ndef turn() = 1\n",
            "a/in/C.scala: package a\nobject C { def run() = turn() }\n",
            "a.php: <?php\nnamespace A;\nfunction shut() {}\n",
            "b.php: <?php\nnamespace B;\nfunction shut() {}\n",
            "c.php: <?php\nnamespace C;\nuse function A\\shut;\nfunction run() { shut(); }\n",
        ]),
        [
            "calls a/in/C.scala::run -> a/package.scala::turn",
            "calls c.php::run -> a.php::shut",
        ]
    );
}

/// Another file knows the type `Outer.Inner` by both names, so `Inner` alone means
/// a type that is within no other, even if the package of that is only imported.
#[test]
fn a_type_within_another_goes_after_one_that_is_within_none() {
    let found = |import: &str| {
        lines(&[
            "a/Outer.kt: package a\nclass Outer {\n class Inner\n}\n",
            "b/Inner.kt: package b\nclass Inner\n",
            &format!("a/Use.kt: package a\n{import}\nfun run(x: Inner) {{}}\n"),
        ])
    };
    let free = "names a/Use.kt::run -> b/Inner.kt::class Inner:2:7";
    let held = "names a/Use.kt::run -> a/Outer.kt::class Inner:3:8";
    assert_eq!(found("import b.*"), [free]);
    assert!(found("import b.*\nimport a.Outer.*").contains(&held.to_owned()));
    assert_eq!(found(""), [held]);
    // In Ruby nearly every class is within a module. That says nothing, even if the
    // module has functions and so counts as a class itself.
    let mut found = lines(&[
        "lib/one/base.rb: module One\n  class Error\n  end\n  class Base\n    class Part\n    end\n  end\n  def self.run\n  end\nend\n",
        "other/base.rb: class Base\nend\n",
        "lib/one/use.rb: class Use\n  def run\n    Base.new\n  end\nend\n",
    ]);
    found.retain(|line| line.contains("::run"));
    assert_eq!(
        found,
        ["names lib/one/use.rb::run -> lib/one/base.rb::class Base:4:9"]
    );
}

/// The type of a member is written where its type is declared, mostly in a header
/// or in another file of the package.
#[test]
fn a_member_has_the_type_that_another_file_gives_it() {
    assert_eq!(
        calls(&[
            "store.h: class Store { public: void save() {} };\nclass Other { public: void save() {} };\n",
            "app.h: #include \"store.h\"\nclass App { void run(); Store store_; };\n",
            "app.cc: #include \"app.h\"\nvoid App::run() { store_.save(); }\n",
            "App.swift: class App { let log: Log }\n",
            "Log.swift: class Log { func save() {} }\nclass Far { func save() {} }\n",
            "Run.swift: extension App { func go() { log.save() } }\n",
        ]),
        [
            "calls Run.swift::go -> Log.swift::save",
            "calls app.cc::run -> store.h::save",
        ]
    );
}

/// What a type embeds may give it any member, and those of a library are not known.
#[test]
fn a_member_that_go_embeds_from_a_library_is_no_other_types() {
    let source = |embedded: &str| {
        [
            "a.go: package a\ntype Context struct { mem writer }\nfunc (c *Context) Header() {}\n"
                .to_owned(),
            format!(
                "b.go: package a\nimport \"net/http\"\ntype writer struct {{ {embedded} }}\nfunc (w *writer) Reset() {{}}\n"
            ),
            "c.go: package a\nfunc run(c *Context, w writer) { c.mem.Header(); w.Header(); c.mem.Reset() }\n"
                .to_owned(),
        ]
    };
    let found = |embedded: &str| {
        let files = source(embedded);
        calls(&files.each_ref().map(String::as_str))
    };
    let reset = "calls c.go::run -> b.go::Reset";
    assert_eq!(found("http.ResponseWriter"), [reset]);
    assert_eq!(
        found("size int"),
        ["calls c.go::run -> a.go::Header", reset]
    );
}

#[test]
fn an_argument_of_scala_may_have_the_name_of_a_type() {
    let found = lines(&[
        "F.scala: trait F { def map() = 1 }\nclass A\n",
        "Functor.scala: trait Functor[G] { def map() = 1 }\n",
        "Use.scala: object Use { def twice[F[_], A](implicit F: Functor[F]): A = F.map() }\n",
    ]);
    assert_eq!(
        found,
        [
            "calls Use.scala::twice -> Functor.scala::map",
            "names Use.scala::twice -> Functor.scala::trait Functor:1:7",
        ]
    );
}

#[test]
fn a_type_and_a_value_of_one_name_are_kept_apart() {
    let kind = "export interface Kind { a: 1 }\nexport const Kind = 1;\n";
    let user = "a.ts: import { Kind } from './kind';\nexport function a(x: Kind) {}\nexport function b() { return Kind; }\n";
    let mut found = lines(&[&format!("kind.ts: {kind}"), user]);
    found.retain(|line| !line.contains("a.ts::a.ts"));
    assert_eq!(
        found,
        [
            "names a.ts::a -> kind.ts::interface Kind:1:18",
            "names a.ts::b -> kind.ts::value Kind:2:14",
        ]
    );
}

/// Of several types with one name, the one is meant that is in a package the
/// file can see, and of those the one with the closest path.
#[test]
fn a_type_is_looked_for_in_the_packages_a_file_sees() {
    let cases: [(Sources, &[&str]); 10] = [
        // `ab` is no part of `abc`, and what is in no package is only seen from there.
        (
            &[
                "ab/Row.java: package ab;\npublic class Row {}\n",
                "Row.java: class Row {}\n",
                "b/Use.java: package b;\nimport abc.*;\nclass Use extends Row {}\n",
            ],
            &[],
        ),
        // The import says where the type is, and there is none.
        (
            &[
                "a/Row.java: package a;\npublic class Row {}\n",
                "b/Use.java: package b;\nimport a.other.Row;\nclass Use extends Row {}\n",
            ],
            &[],
        ),
        (
            &[
                "Row.php: <?php\nnamespace A;\nclass Row {}\n",
                "Use.php: <?php\nnamespace B;\nuse A\\Other\\Row;\nclass Use1 extends Row {}\n",
            ],
            &[],
        ),
        (
            &[
                "src/a/Row.java: package a;\nclass Row {}\n",
                "test/a/Row.java: package a;\nclass Row {}\n",
                "test/a/Use.java: package a;\nclass Use extends Row {}\n",
            ],
            &["extends test/a/Use.java::class Use:2:7 -> test/a/Row.java::class Row:2:7"],
        ),
        // C# and Scala see the packages around their own.
        (
            &[
                "A.cs: namespace A { class Row {} }\n",
                "B.cs: namespace B { class Row {} }\n",
                "Use.cs: namespace A.C { class Use : Row {} }\n",
            ],
            &["extends Use.cs::class Use:1:23 -> A.cs::class Row:1:21"],
        ),
        (
            &[
                "A.scala: package a\nclass Row\n",
                "Use.scala: package a.c\nclass Use extends Row\n",
            ],
            &["extends Use.scala::class Use:2:7 -> A.scala::class Row:2:7"],
        ),
        // One package may be written within another, and a type may be imported
        // under another name or out of a list.
        (
            &[
                "A.cs: namespace A { namespace D { class Row {} } }\n",
                "B.cs: namespace B { class Row {} }\n",
                "Use.cs: using A.D;\nclass Use : Row {}\n",
            ],
            &["extends Use.cs::class Use:2:7 -> A.cs::class Row:1:35"],
        ),
        (
            &[
                "A.scala: package a\nclass Row\n",
                "Use.scala: package b\nimport a.{Row => Line}\nclass Use extends Line\n",
            ],
            &["extends Use.scala::class Use:3:7 -> A.scala::class Row:2:7"],
        ),
        (
            &[
                "A.php: <?php\nnamespace A;\nclass Row {}\n",
                "Use.php: <?php\nnamespace B;\nuse A\\{Col, Row};\nclass Use1 extends Row {}\n",
            ],
            &["extends Use.php::class Use1:4:7 -> A.php::class Row:3:7"],
        ),
        // A project of C# may import a namespace for all of its files at once.
        (
            &[
                "A.cs: namespace A { class Row {} }\n",
                "Use.cs: namespace B { class Use : Row {} }\n",
            ],
            &["extends Use.cs::class Use:1:21 -> A.cs::class Row:1:21"],
        ),
    ];
    for (files, expected) in cases {
        assert_eq!(of_kind("extends", files), expected);
    }
}

/// A module of Python, C, Ruby or Rust may lie in a folder that is not named.
#[test]
fn a_module_is_looked_for_in_the_usual_folders() {
    for (path, source, module) in [
        ("tests/a.py", "import core.kit\n", "src/core/kit.py"),
        ("tests/a.py", "import core.kit\n", "lib/core/kit.py"),
        ("tests/a.c", "#include \"kit.h\"\n", "include/kit.h"),
        ("tests/a.c", "#include \"kit.h\"\n", "src/kit.h"),
        ("tests/a.rb", "require 'core/kit'\n", "lib/core/kit.rb"),
        ("tests/a.zig", "const kit = @import(\"kit\");\n", "kit.zig"),
        (
            "tests/a.zig",
            "const kit = @import(\"kit\");\n",
            "src/kit.zig",
        ),
        ("src/a/mod.rs", "use super::kit;\n", "src/kit.rs"),
        ("src/a/b.rs", "use super::kit;\n", "src/a/kit.rs"),
        ("src/a.rs", "use self::kit::Kit;\n", "src/a/kit.rs"),
        ("src/lib.rs", "use self::kit::Kit;\n", "src/kit.rs"),
    ] {
        let name = |path: &str| path.rsplit('/').next().unwrap().to_owned();
        let (from, to) = (name(path), name(module));
        assert_eq!(
            lines(&[&format!("{path}: {source}"), &format!("{module}: ")]),
            [format!("names {path}::{from} -> {module}::{to}")]
        );
    }
}

/// Two types have the member in every one of these, so that it is only found by
/// the type.
#[test]
fn a_type_is_known_by_what_is_written_nearby() {
    let java =
        "class Store { void mend() {} static Store MAIN; }\nclass Other { void mend() {} }\n";
    let kotlin = "class Store {\n fun mend() {}\n}\nclass Other {\n fun mend() {}\n}\n";
    let sharp = "class Store { void mend() {} }\nclass Other { void mend() {} }\n";
    let php = "<?php\nclass Store { function mend() {} }\nclass Other { function mend() {} }\n";
    let ruby = "class Store\n def mend\n end\nend\nclass Other\n def mend\n end\nend\n";
    let swift = "class Store { func mend() {} }\nclass Other { func mend() {} }\n";
    let scala = "class Store { def mend() = 1 }\nclass Other { def mend() = 1 }\n";
    for (path, types, source) in [
        (
            "a.java",
            java,
            "class A { void go(Object x) { if (x instanceof Store s) { s.mend(); } } }",
        ),
        (
            "a.java",
            java,
            "class A { void go(Object x) { ((Store) x).mend(); } }",
        ),
        (
            "a.java",
            java,
            "class A { void go() { Store.MAIN.mend(); } }",
        ),
        (
            "a.java",
            java,
            "class A { void go() { for (Store s : all) { s.mend(); } } }",
        ),
        ("a.kt", kotlin, "fun go() {\n Store.instance.mend()\n}"),
        ("a.kt", kotlin, "fun Store.go() {\n mend()\n}"),
        (
            "a.kt",
            kotlin,
            "class A {\n val kept: Store\n  get() = make()\n fun go() {\n  kept.mend()\n }\n}",
        ),
        ("a.cs", sharp, "class A { void go(Store x) { x?.mend(); } }"),
        ("a.php", php, "function go(\\Store $x) { $x->mend(); }"),
        (
            "a.php",
            php,
            "class A extends Store { function go() { parent::mend(); } }",
        ),
        ("a.php", php, "function go() { \\Store::mend(); }"),
        (
            "a.php",
            php,
            "class A { function __construct(private Store $kept) {}\n function go() { $this->kept->mend(); } }",
        ),
        (
            "a.rb",
            ruby,
            "class A\n def initialize\n  @kept = Store.new\n end\n def go\n  kept.mend\n end\nend",
        ),
        (
            "a.rb",
            ruby,
            "class A\n def initialize\n  @kept = Store.new\n end\nend\ndef go\n a = A.new\n a.kept.mend\nend",
        ),
        ("a.swift", swift, "func go(x: any Store) { x.mend() }"),
        // `Eq[A].same()` asks for the `Eq` that is given for A.
        ("a.scala", scala, "class A { def go() = Store[A].mend() }"),
        (
            "a.scala",
            scala,
            "class A(kept: Store) { me =>\n def go() = me.kept.mend()\n}",
        ),
    ] {
        let found = calls(&[&format!("{path}: {types}{source}")]);
        let expected = [format!("calls {path}::go -> {path}::mend")];
        assert_eq!(found, expected, "{source}");
    }
}

#[test]
fn a_name_that_is_used_is_shown_where_it_stands() {
    let (nodes, files) = crate::link::parse_files(&[
        ("v.ts", "export const schema = z.int();"),
        (
            "a.ts",
            "import {schema as s} from './v';\nexport const both = [\"😀\", s, s];\n",
        ),
    ]);
    let names = references::edges(&files, &crate::link::linked(&nodes, &files), &[]);
    let both = names.iter().find(|found| found.0.contains("value both"));
    // The columns count as the page does, where the picture is two characters.
    assert_eq!(both.unwrap().2, [[2, 28, 1], [2, 31, 1]]);
}

#[test]
fn a_class_extends_what_it_imports_by_any_name() {
    let found = of_kind(
        "extends",
        &[
            "lib/base.ts: export default abstract class Base<T> {}\nexport class Other {}\n",
            "app/test.tsx: import Root, {Other as Alias} from '../lib/base.js';\nimport * as ns from '../lib/base';\nclass A extends Root<string> {}\nclass B extends Alias {}\nclass C extends ns.Other {}\nclass D extends A {}\nclass E extends Error {}\nclass F extends mixin(A) {}\n",
        ],
    );
    assert_eq!(
        found,
        [
            "extends app/test.tsx::class A:3:7 -> lib/base.ts::class Base:1:31",
            "extends app/test.tsx::class B:4:7 -> lib/base.ts::class Other:2:14",
            "extends app/test.tsx::class C:5:7 -> lib/base.ts::class Other:2:14",
            "extends app/test.tsx::class D:6:7 -> app/test.tsx::class A:3:7",
        ]
    );
}

#[test]
fn a_class_of_ruby_may_be_opened_again() {
    let base = "class Base\nend\nclass Base\nend\n";
    let user = "own.rb: require_relative 'base'\nclass Own < Base\nend\n";
    assert_eq!(
        of_kind("extends", &[&format!("base.rb: {base}"), user]),
        ["extends own.rb::class Own:2:7 -> base.rb::class Base:1:7"]
    );
}

/// A small program of two files in each language: a `Store` that extends a
/// `Base` and has an `Engine`, and what it calls of each.
#[test]
fn files_that_know_each_other_by_name() {
    let programs: [[&str; 2]; 7] = [
        [
            "app/Engine.java: package app;\npublic class Engine { void ignite() {} static Engine make() { return new Engine(); } }\nclass Base { void greet() {} }",
            "shop/Store.java: package shop;\nimport app.*;\nimport app.Base;\nclass Store extends Base {\n private Engine engine;\n void open() { engine.ignite(); Engine.make(); help(); }\n void help() {}\n}",
        ],
        [
            "Engine.kt: package app\nclass Engine {\n fun ignite() {}\n companion object {\n  fun make(): Engine { return Engine() }\n }\n}\nopen class Base { fun greet() {} }",
            "Store.kt: package shop\nimport app.Engine\nimport app.Base\nclass Store(private val engine: Engine) : Base() {\n fun open() {\n  engine.ignite()\n  Engine.make()\n  help()\n }\n fun help() {}\n}",
        ],
        [
            "Engine.scala: package app\nclass Engine { def ignite() = {} }\nobject Engine { def make() = new Engine() }\nclass Base { def greet() = {} }",
            "Store.scala: package shop\nimport app.{Engine, Base}\nclass Store(engine: Engine) extends Base {\n def open() = { engine.ignite(); Engine.make(); help() }\n def help() = {}\n}",
        ],
        [
            "Engine.cs: namespace App { public class Engine { public void Ignite() {} public static Engine Make() { return new Engine(); } } public class Base { public void Greet() {} } }",
            "Store.cs: using App;\nnamespace Shop { class Store : Base {\n private Engine _engine;\n void Open() { _engine.Ignite(); Engine.Make(); Help(); }\n void Help() {}\n} }",
        ],
        [
            "Engine.php: <?php\nnamespace App;\nclass Engine { function ignite() {} static function make() { return new Engine(); } }\nclass Base { function greet() {} }",
            "Store.php: <?php\nnamespace Shop;\nuse App\\Engine;\nuse App\\Base;\nclass Store extends Base {\n private Engine $engine;\n function open() { $this->engine->ignite(); Engine::make(); $this->help(); }\n function help() {}\n}",
        ],
        [
            "engine.rb: class Engine\n  def ignite\n  end\n  def self.make\n    new\n  end\nend\nclass Base\n  def greet\n  end\nend",
            "store.rb: require_relative 'engine'\nclass Store < Base\n  def initialize\n    @engine = Engine.new\n  end\n  def open\n    @engine.ignite\n    Engine.make\n    help\n  end\n  def help\n  end\nend",
        ],
        [
            "Engine.swift: class Engine { func ignite() {}\n static func make() -> Engine { return Engine() } }\nclass Base { func greet() {} }",
            "Store.swift: class Store: Base {\n let engine: Engine\n func open() { engine.ignite(); Engine.make(); help() }\n func help() {}\n}",
        ],
    ];
    for program in programs {
        let [engine, store] = program.map(|file| file.split_once(": ").unwrap().0);
        let mut found = calls(&program);
        found.retain(|line| line.to_lowercase().contains("::open -> "));
        let to = |file: &str, name: &str| format!("calls {store}::open -> {file}::{name}");
        let mut expected = [to(engine, "ignite"), to(engine, "make"), to(store, "help")];
        expected.sort();
        let found: Vec<String> = found.iter().map(|line| line.to_lowercase()).collect();
        assert_eq!(found, expected.map(|line| line.to_lowercase()));
        assert_eq!(of_kind("extends", &program).len(), 1, "{store}");
    }
}

#[test]
fn a_name_that_only_looks_like_a_type_or_function_is_not_linked() {
    for (path, source) in [
        // The name stands for any type.
        ("a.java", "class Store {}\nclass Box<Store> { Store x; }"),
        ("a.kt", "class Store\nclass Box<Store>(val x: Store)"),
        ("a.scala", "class Store\nclass Box[Store](x: Store)"),
        (
            "a.swift",
            "class Store {}\nstruct Box<Store> { var x: Store }",
        ),
        ("a.cs", "class Store {}\nclass Box<Store> { Store x; }"),
        // It is the name of a member, of an argument or of something in a library.
        (
            "a.cs",
            "class Store {}\nclass A { void go() { Store[0].run(); } }",
        ),
        (
            "a.cs",
            "class A { void run() {} void go() { all.each(run => run(1)); } }",
        ),
        ("a.swift", "class Store {}\nfunc go() { f(Store: 1) }"),
        (
            "a.java",
            "class Predicate { void test() {} }\nclass A { void go(java.util.Predicate<String> x) { x.test(); } }",
        ),
        (
            "a.java",
            "class Logger { void mend() {} }\nclass A { void go(System.Logger x) { x.mend(); } }",
        ),
        (
            "a.kt",
            "import kotlin.test.fail\nfun fail() {}\nfun go() {\n fail()\n}",
        ),
    ] {
        assert_eq!(lines(&[&format!("{path}: {source}")]), NOTHING, "{source}");
    }
    // `Store.make()` may return anything, and `Store.new` only uses the type.
    let source = "a.kt: class Store {\n fun mend() {}\n}\nclass Other {\n fun mend() {}\n}\nfun go() {\n val x = Store.make()\n x.mend()\n}";
    assert_eq!(calls(&[source]), NOTHING);
    let source = "a.rb: class Store\n def self.new\n end\nend\ndef go\n Store.new\nend";
    assert_eq!(calls(&[source]), NOTHING);
}

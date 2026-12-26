Whatever leans on something depends on it: calls, values and types used by name, inheritance and imports are found statically and linked. What cannot be settled is not linked. The links become the roads described in [Map legend](<Map legend.md>).

## Principles

- A line to the wrong function of the same name is worse than no line.
- There is no type inference. Only what the source says is read.
- A call reaches only functions of the same [`Tongue`](../src/languages.rs#Tongue). TypeScript and JavaScript are one, C and C++ are one, and Java, Kotlin and Scala are one.
- What code outside every declaration calls and uses counts for the file itself. Otherwise tests and scripts would look isolated.
- An import is a dependency even before it is used. Go is the exception, since its packages are folders.
- Local variables do not become points.

## Calls

How far a bare name reaches depends on the language:

- In TypeScript and JavaScript it is followed to where it came from. A name from a package, or of unknown origin, is not linked even if the repository has a function of that name. A `.js` or `.cjs` file without any imports is the exception, since such files may share names through a page.
- In Rust the path or the `use` says where it is from. `Vec::new()` or `fs::write()` goes to no function of the project, and `io::Error::new()` not to an `Error` of its own crate.
- Python and Zig look it up in the same file only, and Go in the same folder. Functions of other files are reached as references, through imports.
- In Kotlin, Scala and PHP it means a function of the same package or one that is imported. If two files beside each other have one, it is not linked, since the arguments that would tell them apart are not looked at.
- Elsewhere it is linked if the repository has one function of that name, or one that the file can see. Ruby needs the latter, since nearly every word of it is a call. In a class of C++ a member of the same class comes first, and in a test of GoogleTest, `TEST_F(StoreTest, ...)`, a member of `StoreTest`.

Some functions are known only to a part of the project. One inside another function is called only from there, a `static` one of C or a `private` one of Kotlin and Swift outside every type only from its own file, and one of Rust without `pub` only from its own module and those within it. Names that a language provides, such as `printf`, mean a function of the project only if it is in the same file or imported, or a member of the class that the call is in ([`provided()`](../src/members.rs#provided)).

`x.run()` goes to a method of the type that `x` is written to have. The type of a member may be written in another file, such as a header. Where no type is written, it is linked only if the file can see exactly one method of that name, and never for names that the built-in types of the language have, such as `push` or `get` ([`common()`](../src/members.rs#common)). `super` reaches only the types that are named as extended. The comment at the top of [members.rs](../src/members.rs) tells how a type is found out.

## Finding modules

- TypeScript, JavaScript, Rust, Python, Go, C, C++ and Zig find files by the path in the import. [`places()`](../src/modules.rs#places) tries the paths each language allows.
- A crate of Rust is found by the name of its folder, or by a folder with the end of that name: `grep_searcher` in `crates/searcher/`. `Cargo.toml` is not read. A program, test or example also reaches the library of its own package, but only in the very file its path leads to. For a file outside every `src/`, `crate` is looked for in the folders around it.
- A package of TypeScript or JavaScript is found by the name in its `package.json`, and a module in it by the `exports` and `imports` there ([packages.rs](../src/packages.rs)). What is built from the sources, `dist/button.js`, is looked for in `src/`. Where the importing package asks for another major version, the name means a package from outside. Where two packages have one name, neither is linked.
- Java, Kotlin, Scala, C#, PHP, Ruby and Swift know types by name ([`by_name()`](../src/named.rs#by_name)). Of several with one name, the one in a package the file can see is taken, and then the one with the closest path, or else the one in the file named after the type. A private type is known to its own file only. In its own file, a type within another one goes before those of other files, even where it cannot be linked itself. For other files it goes after the types that are not within another.
- The folder of the repository can hold a package of Go, too. It is found if the package has the name that is imported.
- What Ruby has itself, such as `File`, is never a class of that name within a module in another file.

## Files that are not read

- Folders known by name to be filled by a tool, such as `node_modules/`, stay out of the city ([`foreign()`](../src/languages.rs#foreign)). Other people's code would make up most of it. `vendor/` and `third_party/` are included, since a project may look after the code there itself.
- Minified and generated files are not read and stand without contents ([`machined()`](../src/languages.rs#machined)).
- A file whose syntax errors lead the parser astray is given up after a number of steps. It stands without declarations, and the page says why ([`within_reason()`](../src/again.rs#within_reason)).
- Symbolic links and files that Git ignores are left out.

The extensions and the folders of tools are listed twice, in [languages.rs](../src/languages.rs) for the analyser and in [`sourceFiles()`](../ui/model.ts#sourceFiles) for the page. A test holds the two against each other.

## What is not followed

- Names that are exported again. An import or reference through `__init__.py` or `index.ts` ends there and does not reach the original file. Outside Python, a call still does if only one function has the name, or only one below the folder of the module.
- Headers included by headers
- The type of what a function returns. Only a call that makes something by the custom of its language, such as `Command::new(name)` in Rust or `NewStore()` in Go, is taken to return that type, and in Rust and TypeScript a chain that goes on from there keeps it.
- Calls of methods within a macro of Rust, and functions declared in one, unless its name begins with `cfg_`, as in `cfg_net! { ... }`: such a macro only says when its contents are compiled
- In TypeScript, Python and Zig, calls on a member of the object itself whose type is not written: `this.queue.run()`
- Names of Rust used by their path, such as `types::LIMIT`
- `go.mod`, and `paths` in `tsconfig.json`. Only `@/`, `~/`, `#/` and `$lib/` are found, by convention.
- Calls through an interface or trait with several implementations

## Adding a language

`cargo run --release --example dump -- <extension> <file>` prints the syntax tree, which shows what the grammar calls each thing. The grammar has to be added to [dump.rs](../examples/dump.rs) first.

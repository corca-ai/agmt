// The things the page is about, as its files hand them to each other. A type
// that only one file knows stays in that file.
//
// A folder or a file of the city is one object from the moment it is read to
// the last frame it is drawn in, and each step writes what it finds on it: the
// layout its plot, the streets its gate, the renderer its place on the screen.
// What a step has written is declared here as always there, since whoever runs
// after the step may rely on it. What a city can do without is optional.

import type { cityCamera } from "./cityCamera.ts";
import type { Interior } from "./mapLayout.ts";
import type { Box } from "./mapRender.ts";
import type { PanelBox, SourceIndex, SourceLayout } from "./projectCode.ts";
import type { Timeline } from "./timeline.ts";

export interface Point {
  x: number;
  y: number;
}
export type Poly = Point[];
export interface Rect extends Point {
  w: number;
  h: number;
}
// A polygon with the box around it.
export interface Shape extends Rect {
  poly: Poly;
}
export interface Tree extends Point {
  r: number;
  // Where it was planted on the land along a shore: before which place of
  // the shore, and how far from the city (0) to the water (1).
  at?: number;
  t?: number;
}
// Where the camera is: the pixel of the screen the middle of the city is at,
// and how many pixels a unit of the city takes.
export interface View extends Point {
  z: number;
}
export interface Size {
  w: number;
  h: number;
}
export type Color = string;

// The steps of long work, between which a frame may be drawn. A step may hand
// out a promise, which has to be kept before the next.
export type Steps<T = void> = Generator<unknown, T, any>;

// What was done to a file lately, and whether some of it is not committed.
export interface Change {
  added: number;
  deleted: number;
  commits: number;
  local: boolean;
}
export type Status = "added" | "modified" | "moved" | "removed";
// What a review says was done to a file.
export interface Diff {
  status: Status;
  added: number;
  deleted: number;
  // The path a moved file had before, or has now.
  was?: string;
  now?: string;
}

// Where one thing in the source uses another, as the analyser writes it. Of a
// call: the line of the name that is called, how far that is into the text of
// the function, its column in the line from 1, where the call ends, which
// orders the calls of a function, and its last line (`call_site` in
// `src/parse.rs`). Of a reference: line, column from 1 and length.
export type Site = [
  line: number,
  col: number,
  column: number,
  order: number,
  end?: number,
];
// What uses what in one way, as one row of numbers, since a large city has
// millions of uses. For each two declarations with uses between them there are
// the number of the one that uses the other and the number of that other, which
// are their places among the `names` of the project, then in how many places it
// does, and then the numbers of each place, as many as `SITE` says (model.ts).
export type Uses = number[];
// Two files, and how many calls, inheritances and references run between them.
export type Pair = [
  from: string,
  to: string,
  calls: number,
  inheritance: number,
  references: number,
];
// A declaration of a file, as the analyser lists them in order.
export interface Item {
  kind: string;
  name: string;
  line: number;
  end: number;
  column?: number;
  span?: [[number, number], [number, number]];
  parent?: number | null;
  key?: string;
  classKey?: string;
  symbolKey?: string;
  // Of a declaration with a body: the line it begins on, and the line and
  // column at which the body begins.
  signature?: [first: number, last: number, column?: number];
  // Of a file whose text the parser gave up.
  astray?: boolean;
}
// A function with its body.
export interface CodeNode {
  file: string;
  name: string;
  body: string;
  line: number;
  declaration?: number[];
}
export interface SourceFile {
  path: string;
  // The functions in it.
  keys: string[];
  source?: string;
  lines?: number;
  outline?: Item[];
  // The text is in the piece `chunk` of the city, at the place `slot`, and is
  // fetched when it is asked for; or it cannot be had.
  chunk?: number;
  slot?: number;
  unavailable?: boolean;
  diff?: Diff;
  // Its history. Days since it was last changed and first changed, when it was
  // first changed, days since the line in the middle of it was written, and in
  // how many commits it was changed.
  change?: Change;
  age?: number;
  born?: number;
  first?: number;
  lineAge?: number;
  commits?: number;
}
// A repository at one commit, as the analyser wrote it.
export interface Project {
  // What the repository is called.
  project: string;
  files: SourceFile[];
  byPath: Map<string, SourceFile>;
  nodes: Record<string, CodeNode>;
  // The keys of the declarations that the uses give by number.
  names: string[];
  // The calls.
  new: Uses;
  inheritance: Uses;
  references: Uses;
  pairs?: Pair[];
  chunks?: string[];
  cities?: string[];
  load?: (file: SourceFile) => Promise<void> | undefined;
  // Made from the numbers of the past, without what is in the files.
  sketch?: boolean;
  // Only its files are known, since its record is too long to be read whole:
  // neither what is in them nor what runs between them.
  short?: boolean;
  revision?: string;
  time?: number;
  at?: number;
  past?: Frame[];
  timeline?: Timeline;
  shape?: object;
  changed?: { added: string[]; modified: string[]; removed: string[] };
  review?: Review;
  sides?: Record<string, Project>;
  compared?: Record<Status, { files: number; added: number; deleted: number }>;
}
// The branches a review can be of, and the one it is compared with at first.
export interface Refs {
  branches: { name: string }[];
  main: string;
}
// The two ends a review compares: by the names asked for and by their commits,
// `base` the one they have in common, and how many commits lie from there to
// either end.
export interface Review extends Refs {
  from: string;
  to: string;
  base: string;
  head: string;
  ahead: number;
  behind: number;
}
export interface Frame {
  // Nothing for what is not committed yet.
  revision?: string;
  time: number;
  subject?: string;
}

// A folder with files of its own, which is a district (level 0), a file (1) or
// what is declared in a file (2). The root of the folders is at level -1. A piece
// of road that is selected stands in for a district (`passage` in streets.ts).
export interface Place extends Point {
  level: number;
  id: string;
  name: string;
  parent: Place;
  // How large it is about `x` and `y`. Both are in the measure of the page,
  // where a unit across is 1.4 units of the city (`center`).
  r: number;
  // How many others it is linked to, and how many dependencies stay inside it.
  degree: number;
  internal: number;
  children: Place[];
  incoming: Link[];
  outgoing: Link[];
  // Its place among the names of its level.
  order: number;

  // Of a file, from its history and its text. `absent` is a file that is not
  // in the repository at this commit.
  absent?: boolean;
  // Its contents are left out of the city, as those of generated code are.
  unread?: boolean;
  lines: number;
  outline: Item[];
  // What a review says was done to it, and whether it was left alone but
  // depends on a file that was not.
  diff?: Diff;
  reached?: boolean;
  change?: Change;
  age?: number;
  born?: number;
  first?: number;
  lineAge?: number;
  commits?: number;
  // How old its building looks, from 0 to 3, the oldest.
  era?: number;
  crane?: boolean;
  beacon?: boolean;
  // Its rank among the landmarks, from 1, and which monument it is built as.
  landmark?: number;
  monument?: number;
  // Nothing is declared in it.
  plain?: boolean;

  // Of a declaration, from the text. `whole` is what a file has outside every
  // declaration, and `identity` a name that holds through edits.
  whole?: boolean;
  declaration?: Item;
  line: number;
  column: number;
  identity?: string;

  // Of a piece of road: the street, and the dependencies that go along it.
  road?: { street: Street; arcs: Link[] };

  // Written by the layout. `plot` is the ground a place has, `tile` what a
  // file is built on, and `gate` where it opens onto a street. `center` is the
  // middle of the building of a file, and of the ground of a district.
  center: Point;
  plot: Shape;
  tile: Shape;
  gate: Point;
  scale: number;
  // How near the view has to come for the file to be read.
  readZoom: number;
  // How much ground it is given, and how much of that for its lines.
  mass: number;
  built: number;
  // Built as a house in a garden, and not as a city building.
  village?: boolean;
  // Of a district: the ground of its blocks out to the middle of the streets,
  // the part of the city it is in, and what the division of the land leaves for
  // the division of its inside.
  rings: Poly[];
  region: Region;
  ground: Ground;
  // The same on the flat sheet, before it was bent into an island (lie.ts), and
  // where on that sheet a file asks for its gate.
  flat: { center: Point; plot: Shape };
  door: Point;

  // Written by the renderer, frame by frame: where it is on the screen, how
  // far it is shown (0 to 1), its radius in pixels, the last frame it was
  // placed in, and the page of a file it is written on.
  sx: number;
  sy: number;
  k: number;
  size: number;
  visible?: boolean;
  placed?: number;
  card?: PanelBox | null;
  screen: Box;

  // Written for the page of a file: what each of its lines is and where they
  // are at the zoom of the last frame, how much wider than a page its longest
  // line is, and the calls that are opened in it, with the room each takes after
  // the line it ends on (projectCode.ts).
  sourceIndex?: SourceIndex;
  layout?: SourceLayout | null;
  extraWidth?: number;
  openCalls?: Record<string, number>;
  invocations?: Map<string, { end: number; height: number; width: number }>;
  // Of a declaration, where its name is set in its line (codeLinks.ts).
  tokenMetrics?: { left: number; width: number; font: string };
}

export type LinkKind = "calls" | "inheritance" | "references";
// What one place depends on another for.
export interface Link {
  a: Place;
  b: Place;
  weight: number;
  calls: number;
  inheritance: number;
  references: number;
  // Its weight, or 0 from a place to itself.
  flow?: number;
  // Where in the source: of the first kind of use, and of any other.
  readonly sites?: Site[];
  extraSites?: { sites: Site[]; call: boolean }[];
  // The streets it goes along, where it runs between two files. They are found
  // as numbers, the row `way` of `ways`, and made into a list of streets, which
  // is kept in `path`, when `route` is first read.
  route?: Street[];
  ways: Ways | null;
  way: number;
  path?: Street[];
}
// The ways of all dependencies of a city, by the place of a dependency among
// its links and of a street among its streets.
export interface Ways {
  streets: Street[];
  route(link: number): Street[];
  passes(link: number, street: number): boolean;
}
// A stretch of street from one corner to the next.
export interface Street {
  a: Point;
  b: Point;
  length: number;
  // How many dependencies go along it, and of those from a to b and back.
  load: number;
  forth: number;
  back: number;
  // A road between districts, and one of those that crosses water.
  major: boolean;
  bridge: boolean;
  // Streets that carry on into one another are one run of road: how far along
  // its run this one begins, whether the run passes it from b to a, how long
  // the run is, and the streets before and after it.
  run: number;
  flip: boolean;
  whole: number;
  before: Street | null;
  after: Street | null;
  // Its place among the streets of the city.
  index: number;
}

// A block: its ground out to the middle of the streets round it, what is left of
// that inside the kerb, and half the width of the street along each side.
export interface Block {
  middle: Poly;
  land: Poly;
  ways: number[];
}
// The ground of a district before it is divided inside: half the width of the
// street along each of its sides, the way its streets run, if that was settled
// for the ground round it, and the block it shares with other districts, if it is
// only a part of one.
export interface Ground {
  ways: number[];
  way?: number;
  block?: Block;
}
export interface Park {
  id: string;
  plot: Shape;
  center: Point;
  trees: Tree[];
}
// A side of a region that draws back from what lies over it: whether that is the
// sea, how far apart the two are, which of the cuts round the region it lies
// along, how far it asked to stand back, and how far it does.
export interface Side {
  sea: boolean;
  apart: number;
  rank: number;
  ask: number;
  off: number;
}
// What the water round a region that draws back makes of it: where a point of its
// ground comes to lie, what each of its sides asked for and got, its shore, with
// the side each place of it lies along and the place on the bank it lies across
// from, which of those places look out to sea, and the trees on the land between.
export interface Water {
  to: <Q extends Point>(q: Q) => Q;
  sides: Side[];
  shore: (Point & { side: number; sand: boolean })[];
  foot: Poly;
  seaward: boolean[];
  trees: Tree[];
}
// A part of the city that water may part from the others.
export interface Region {
  // Its ground as the land was divided, and what is left of it where it draws
  // back from the water. A region that stays as it is has a scale of 1.
  poly: Poly;
  bank: Poly;
  center: Point;
  scale: number;
  // Its districts, each with its ground as the land was divided.
  leaves: { p: Place; poly: Poly }[];
  // Only of a region that draws back.
  water?: Water;
  // Whether each side of `poly` looks out to sea.
  open?: boolean[];
  // The same on the flat sheet.
  flat?: { poly: Poly; bank: Poly };
}
// A stretch of coast with no river beside it, or a small island off it.
export interface Coast {
  // The shore, and for each place of it the one where the city ends.
  line: Poly;
  foot: Poly;
  trees: Tree[];
  islet?: boolean;
  // Whether it goes all the way round.
  closed: boolean;
}
// One part of a building, from `lo` to `hi` of its height: its footprint made
// `s0` as large at the foot and `s1` at the top. Its roof has a ridge of that
// length, as a part of the building, or falls to one side (`shed`). A `wall`
// leans and is no roof.
export interface Tier {
  s0: number;
  s1: number;
  lo: number;
  hi: number;
  ridge?: number;
  wall?: boolean;
  shed?: boolean;
  // A house of a homestead: where it stands, as parts of the way from the
  // middle of the lot to some of its corners, and which house it is.
  at?: [corner: number, toward: number][];
  house?: number;
}
// How a building looks (massing.ts).
export interface Form {
  // Chosen by the path of the file, for what differs by chance.
  seed: number;
  era?: number;
  tiers: Tier[];
  // The corner its tiers are scaled toward, or -1 for the middle, and how far.
  anchor: number;
  offset: number;
  // How far down the fall of a roof that falls to one side each corner lies.
  slope: number[] | null;
  // The side the ridge runs with, and how far along it each corner lies from
  // the middle, in lengths of the side.
  ridge: { edge: number; along: number[] } | null;
}
// A file as it stands in the city.
export interface Building {
  p: Place;
  height: number;
  form: Form;
  riverside?: boolean;
  // The colour of its roof on the canvas, once it was painted there.
  roof?: string;
}
// The bend that makes an island of the flat sheet a city is laid out on
// (lie.ts).
export interface Lie {
  // Where a point of the sheet comes to lie.
  to<Q extends Point>(q: Q): Q;
  // The same of a polygon, with its long sides divided first.
  ring(poly: Poly, step?: number, closed?: boolean): Poly;
  // Which way a line runs on the island that runs along `angle` at a point,
  // which comes to lie at `at`.
  turned(q: Point, angle: number, at?: Point): number;
  // The bend as numbers, for `city/src/streets.rs`.
  told: number[];
}

// The folders, the files or what is in the files: the most prominent first.
export interface Level {
  points: Place[];
  links: Link[];
  scores: Map<Place, number>;
}
// A city: its places at three levels, and what its layout made of them.
export interface Model {
  name?: string;
  files: Map<string, Place>;
  folders: Place[];
  symbols: Map<string, Place>;
  levels: Level[];
  cranes: Place[];
  beacons: Place[];
  landmarks: Place[];
  // Whether it is a review, and whether the age of any file is known, and
  // that of the lines of any.
  reviewed: boolean;
  aged: boolean;
  lined: boolean;

  // How large the island is, as a part of the largest.
  size: number;
  // Whether less than half of the files are city buildings.
  village: boolean;
  halfWidth: number;
  halfHeight: number;
  radius: number;
  maxReadZoom: number;
  // How far apart the files would stand were they all of one size.
  lot: number;
  // How much ground is built on for each line.
  each: number;
  // How far the land and its shallows may reach past the edge of the city.
  shore: number;
  lie: Lie;
  // The edge of the city, and the same on the flat sheet.
  perimeter: Poly;
  flat?: { perimeter: Poly };
  regions: Region[];
  coast: Coast[];
  parks: Park[];
  // The ground inside each kerb, with the yard within the pavement.
  islands: { ring: Poly; yard: Poly | null; district: Place }[];
  // The lines down the middle of the wide streets, with half their width.
  lanes: { path: Poly; half: number }[];
  // Where a bridge may stand, on the flat sheet.
  crossings: { a: Point; b: Point }[];
  // The streets that carry something, the least busy first, and the bridges
  // among them, the busiest first.
  streets: Street[];
  bridges: Street[];
  ways: Ways;
  // How many groups of files there are that share a block.
  blocks: number;
  // The places a light of the traffic may be, and the bridges and lamps, as
  // the GPU takes them.
  flow: Uint8Array;
  drawn: { bridges: Uint32Array; lamps: Uint32Array };
  // How many districts were taken over from the city before, and whether all
  // of it was, streets and all.
  kept: number;
  same?: boolean;
  // Kept once the streets are there, where they are found meanwhile.
  pending?: Promise<unknown>;
  // While the past is played: a number that two cities share where their land
  // is the same.
  ground?: number;
}
// What the layout of a city leaves for the city of the next commit.
export interface Plan {
  // How each district was divided inside.
  interiors?: Map<string, Interior>;
  // What the streets were found from, and what they came to.
  token?: (string | number)[] | null;
  streets?:
    | (Pick<Model, "ways" | "streets" | "flow" | "bridges" | "drawn"> & {
        token: (string | number)[];
        gates: Map<string, Point>;
      })
    | null;
  // Kept once that city has its streets.
  settling?: Promise<unknown> | null;
  // The number the ways through its districts are kept under by the engine
  // that found them.
  roads?: { id: number };
}

// A row of whole numbers and a row of fractions, as they are handed to Rust.
export type Whole = Int32Array;
export type Parts = Float64Array;
// The streets of a city as they come back. The top of `city/src/streets.rs`
// says what each row holds.
export interface FoundStreets {
  rows: Int32Array;
  bridges: Int32Array;
  fileGates: Int32Array;
  districtGates: Int32Array;
  ends: Int32Array;
  ways: Int32Array;
  bridgeLines: Int32Array;
  lamps: Int32Array;
  places: Float64Array;
  measures: Float64Array;
  flow: Uint8Array;
}
// The buildings as triangles (`city/src/buildings.rs`). The first `count`
// indices are every building once, and the `mirrored` after them those by the
// water again. `info` has eight numbers a building.
export interface Mesh {
  vertices: Uint8Array;
  indices: Uint32Array;
  count: number;
  mirrored: number;
  info: Float32Array;
}
type Soon<T> = T | Promise<T>;
// What finds the streets and makes the buildings: this thread at once, or a
// worker, which answers later. `plan` is the number of a plan (`Plan.roads`).
export interface Engine {
  streets(whole: Whole, parts: Parts, plan?: number): Soon<FoundStreets>;
  buildings(whole: Whole, parts: Parts): Soon<Mesh>;
  forget(plan: number): void;
  close?(): void;
}
// Runs steps to their end while other work goes on.
export type Aside = (steps: Steps<any>) => Promise<unknown>;

// How the flat city is turned onto the screen.
export type Camera = ReturnType<typeof cityCamera>;

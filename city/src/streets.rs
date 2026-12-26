//! The streets of a city: every corner of every lot once, the stretches of
//! street between them, the way each dependency goes along them, and what
//! each stretch carries.
//!
//! A planar grid is laid on the actual boundaries of the lots. The roads
//! between districts are searched first, each pair of districts once; then
//! the streets inside each district, from its gate to each of its files and
//! between the files that depend on each other. A dependency between two
//! districts goes out by the way to its gate, along the roads, and in by
//! the way from the other gate.
//!
//! A plan keeps the ways that were found from one city to the next, each
//! commit of a repository being a city. A district that is the same in the
//! next city has the ways it had, and only a dependency that is new is
//! searched for.
//!
//! # What is handed over
//!
//! `told` in `ui/streets.ts` writes two rows, and `find` reads both from
//! the front. Whatever is said to be a place or a part is a fraction, and
//! everything else is a whole number.
//!
//! - How many districts, bridges, ties and dependencies there are.
//! - For each district, in the order of their names: a number that is its
//!   own in every city, how many files, corners and blocks it has, which
//!   way it looks (two parts), and the places of its corners. Then for each
//!   block how many corners it has and their places, for each file in the
//!   order of their names a number of its own and the place of its gate,
//!   and the files once more in the order the district has them, by their
//!   place among all files.
//! - For each bridge the places of its two ends.
//! - For each tie between two districts which two they are, and its weight,
//!   a fraction.
//! - For each dependency the file that depends and the file it depends on.
//! - How many waves bend the sheet into an island, and five fractions for
//!   each (`bent`).
//!
//! # What is found
//!
//! `core` in `ui/cityCore.ts` gives each row its name. A street is named by
//! its place in `rows`, and a corner by its place in `places`.
//!
//! Whole numbers:
//! - `rows`: for each street that carries something, the least busy first,
//!   its two ends, how many dependencies go along it, how many of those from
//!   the first end to the second and how many back, flags (1 a road between
//!   districts, 2 a bridge, 4 its run passes it from the second end to the
//!   first), and the streets before and after it on its run, or -1.
//! - `bridges`: the streets that are bridges, the busiest first.
//! - `fileGates` and `districtGates`: the corner each has its gate at.
//! - `ends` and `ways`: the way of dependency `i` is the streets in `ways`
//!   from `ends[i]` up to `ends[i + 1]`.
//! - `bridgeLines` and `lamps`: both as the GPU takes them.
//!
//! Fractions:
//! - `places`: the corners, two each.
//! - `measures`: three for each street: its length, how far along its run it
//!   begins, and how long the run is.
//!
//! As fractions of 32 bits:
//! - `flow`: the places a light may be, as the GPU takes them.
//!
//! All of it lies on the island that the flat sheet the city was laid out on
//! is bent into.

use crate::grid::{Cells, Grid, Map, ring_sides, unordered};
use crate::lights::{bridge_lines, flow, lamps, runs};
use crate::read::{Lost, Read};
use crate::router::{Farm, Router, Slots};
use crate::{Found, math, round};

/// The streets of one district and the ways along them, kept for the next
/// city, with what the streets were made from (`district_key`). A corner is
/// told by its place among the corners of the district, which is the same in
/// every city that has the same district, and a way as the places of its
/// pieces in `streets`.
pub struct Kept {
    key: (u32, u32, u32),
    streets: Vec<(u32, u32)>,
    /// From the gate of the district to each file, in the order of `children`.
    access: Vec<Vec<u32>>,
    /// From one file to another, by the numbers of the two.
    routes: Map<(u32, u32), Vec<u32>>,
}

/// The ways between districts that one round of searches found, with all
/// they were found from: the roads, where each search began and what it
/// looked for, and for the second round what each road cost. Most commits
/// leave the roads between districts as they were, and then the ways along
/// them are the same too.
pub struct Trunks {
    key: Vec<u64>,
    ways: Vec<Vec<Vec<u32>>>,
}

/// What a plan keeps of the city it was last used for: its districts, by
/// their numbers, and the two rounds of ways between them.
#[derive(Default)]
pub struct Roads {
    districts: Map<u32, Kept>,
    trunks: [Option<Trunks>; 2],
}

/// All the plans there are, by their numbers.
pub type Plans = Map<u32, Roads>;

/// What a turn costs (`Router`), in units of the map: more on the roads
/// between districts, which are long, than on the short streets inside one.
const ROAD_BEND: f64 = 14.0;
const STREET_BEND: f64 = 5.0;

struct District {
    /// A number of its own, the same in every city.
    id: u32,
    gate: u32,
    /// Its files in the order of their names, as a part of all files.
    files: std::ops::Range<usize>,
    /// The same files in the order the district has them.
    children: Vec<usize>,
    /// The corners of each of its blocks, out to the middle of the streets
    /// round them, and of its own border last.
    rings: Vec<Vec<u32>>,
    /// Every corner along its border.
    border: Vec<u32>,
}

struct File {
    /// A number of its own, the same in every city.
    id: u32,
    district: usize,
    gate: u32,
    /// The way from the gate of its district to its own, in pieces.
    access: Vec<u32>,
}

/// A road between districts: one side of a district from one corner,
/// junction or gate to the next. It is straight, and is made of the pieces
/// the files along it divide it into.
struct Road {
    a: u32,
    b: u32,
    length: f64,
    cost: f64,
    load: f64,
    parts: Vec<u32>,
}

impl Road {
    /// A road nothing is known to go along yet, which costs its length.
    fn new(a: u32, b: u32, length: f64, parts: Vec<u32>) -> Self {
        Road {
            a,
            b,
            length,
            cost: length,
            load: 0.0,
            parts,
        }
    }
}

/// Two words mixed of a row of numbers, to tell two rows apart by.
struct Word(i32, i32);

impl Word {
    fn mix(&mut self, n: i32) {
        self.0 = (self.0 ^ n).wrapping_mul(0x0100_0193);
        self.1 = self.1.wrapping_add(n).wrapping_mul(0x9e37_79b1u32 as i32)
            ^ ((self.1 as u32) >> 15) as i32;
    }
    fn place(&mut self, x: f64) {
        self.mix(round(x * 1e6) as i64 as i32);
    }
}

/// The whole city while its streets are found: every corner and stretch of
/// street, and the districts and files that stand at them.
struct City {
    grid: Grid,
    districts: Vec<District>,
    files: Vec<File>,
}

/// The dependencies between files, by their places among the files.
struct Links {
    /// The file that depends and the file it depends on.
    ends: Vec<(usize, usize)>,
    /// For each file the dependencies that go from it.
    leaving: Vec<Vec<usize>>,
}

/// The ways of the dependencies that stay inside a district.
struct Inside {
    /// The pieces of one way after another.
    pieces: Vec<u32>,
    /// For each dependency where its way begins in `pieces` and how long it
    /// is; nothing for one between two districts.
    ways: Vec<Option<(usize, usize)>>,
}

/// The way from one district to another, in pieces.
type Arteries = Map<(usize, usize), Vec<u32>>;

/// Every dependency along its way, and what each piece carries of them.
struct Traffic {
    /// How many go along a piece, and of those how many from its first end
    /// to its second and how many back.
    load: Vec<u32>,
    forth: Vec<u32>,
    back: Vec<u32>,
    /// The pieces of one way after another, and where each way ends.
    ways: Vec<u32>,
    ends: Vec<i32>,
}

/// Finds the streets of a city. The top of this module tells what is read
/// and what is returned.
pub fn find(
    whole: &[i32],
    parts: &[f64],
    plan: u32,
    plans: &mut Plans,
    farm: Farm,
) -> Result<Found, Lost> {
    let mut read = Read::new(whole, parts);
    let district_count = read.count()?;
    let bridge_count = read.count()?;
    let tie_count = read.count()?;
    let link_count = read.count()?;
    let (mut city, bridges) = read_city(&mut read, district_count, bridge_count)?;
    let mut roads = lay_roads(&mut city, &bridges);
    let peers = read_ties(&mut read, district_count, tie_count)?;
    let links = read_links(&mut read, city.files.len(), link_count)?;
    let waves = read.count()?;
    let bend = read.nums(5 * waves)?;

    // What is kept is taken along into this city. Where no streets are found,
    // the next city finds its own from nothing.
    let known = plans.remove(&plan).unwrap_or_default();
    let mut slots = Slots::default();
    let (arteries, trunks) = join_districts(
        &city,
        &mut roads,
        &peers,
        &mut slots,
        farm,
        plan != 0,
        known.trunks,
    )?;
    let (inside, districts) = join_files(&mut city, &links, &mut slots, farm, known.districts)?;
    if plan != 0 {
        plans.insert(plan, Roads { districts, trunks });
    }
    let traffic = travel(&city, &links, &inside, arteries)?;
    Ok(answer(city, traffic, bend))
}

/// What is returned of a city whose traffic is known: its streets as they
/// lie on the island, and what lies on them.
fn answer(city: City, traffic: Traffic, bend: &[f64]) -> Found {
    let City {
        mut grid,
        districts,
        files,
    } = city;
    let Traffic {
        load,
        forth,
        back,
        ways,
        ends,
    } = traffic;
    // The streets that carry something, the least first.
    let count = grid.a.len();
    let mut streets: Vec<u32> = (0..count as u32)
        .filter(|&p| load[p as usize] > 0)
        .collect();
    streets.sort_by_key(|&p| load[p as usize]);
    let mut place = vec![-1i32; count];
    for (i, &piece) in streets.iter().enumerate() {
        place[piece as usize] = i as i32;
    }
    let mut bridges: Vec<u32> = (0..count as u32)
        .filter(|&p| grid.bridge[p as usize] && load[p as usize] > 0)
        .collect();
    bridges.sort_by(|&a, &b| load[b as usize].cmp(&load[a as usize]));
    // The sheet the city was laid out on is bent into the island it is
    // (`ui/lie.ts`). All that follows, such as the lengths the lights keep
    // step by, is of the streets as they lie there.
    let two = |&piece: &u32| [grid.a[piece as usize], grid.b[piece as usize]];
    let gates = files.iter().map(|file| file.gate);
    let mut used: Vec<u32> = streets.iter().flat_map(two).collect();
    used.extend(gates.chain(districts.iter().map(|district| district.gate)));
    used.sort_unstable();
    used.dedup();
    for v in used {
        let v = v as usize;
        (grid.x[v], grid.y[v]) = bent(bend, grid.x[v], grid.y[v]);
    }
    for &piece in &streets {
        let p = piece as usize;
        grid.length[p] = grid.distance(grid.a[p], grid.b[p]);
    }
    let runs = runs(&grid, &streets, &load);

    // Only the corners something stands at are returned.
    let mut corner = vec![-1i32; grid.x.len()];
    let mut places = Vec::new();
    let mut tell = |v: u32| {
        if corner[v as usize] < 0 {
            corner[v as usize] = (places.len() / 2) as i32;
            places.push(grid.x[v as usize]);
            places.push(grid.y[v as usize]);
        }
        corner[v as usize]
    };
    let mut rows = Vec::with_capacity(streets.len() * 8);
    let mut measures = Vec::with_capacity(streets.len() * 3);
    for (&piece, run) in streets.iter().zip(&runs) {
        let p = piece as usize;
        rows.extend([
            tell(grid.a[p]),
            tell(grid.b[p]),
            load[p] as i32,
            forth[p] as i32,
            back[p] as i32,
            grid.major[p] as i32 | (grid.bridge[p] as i32) << 1 | (run.flip as i32) << 2,
            run.before,
            run.after,
        ]);
        measures.extend([grid.length[p], run.run, run.whole]);
    }
    let flow = flow(&grid, &streets, &runs, &forth, &back);
    let lamps = lamps(&grid, &streets, &load);
    let file_gates = files.iter().map(|file| tell(file.gate)).collect();
    let district_gates = districts.iter().map(|d| tell(d.gate)).collect();
    Found {
        whole: vec![
            rows,
            bridges.iter().map(|&p| place[p as usize]).collect(),
            file_gates,
            district_gates,
            ends,
            // Written over the pieces, in the same memory.
            ways.into_iter().map(|p| place[p as usize]).collect(),
            bridge_lines(&grid, &bridges, &load),
            lamps,
        ],
        parts: vec![places, measures],
        small: vec![flow],
    }
}

/// Reads the districts, their files and the bridges, and puts every corner
/// of them on the grid. The streets are laid only then, since a side is cut
/// wherever any corner lies on it. The corners of the districts come before
/// those of the lots: the order they are met in is the order the roads are
/// laid in.
fn read_city(
    read: &mut Read,
    district_count: usize,
    bridge_count: usize,
) -> Result<(City, Vec<(u32, u32)>), Lost> {
    let mut grid = Grid::default();
    let mut districts = Vec::<District>::with_capacity(district_count);
    let mut files = Vec::<File>::new();
    let mut lots = Vec::with_capacity(district_count);
    for d in 0..district_count {
        let id = read.int()? as u32;
        let file_count = read.count()?;
        let (corner_count, block_count) = (read.count()?, read.count()?);
        let (vx, vy) = (read.num()?, read.num()?);
        let border = grid.ring(read.ring(corner_count)?);
        let gate = grid.gate(&border, vx, vy);
        for &corner in &border {
            grid.main[corner as usize] = true;
        }
        grid.main[gate as usize] = true;
        let mut blocks = Vec::with_capacity(block_count);
        for _ in 0..block_count {
            let count = read.count()?;
            blocks.push(read.ring(count)?);
        }
        let first = files.len();
        let mut doors = Vec::with_capacity(file_count);
        for _ in 0..file_count {
            files.push(File {
                id: read.int()? as u32,
                district: d,
                gate: 0,
                access: Vec::new(),
            });
            doors.push((read.num()?, read.num()?));
        }
        let children = (0..file_count)
            .map(|_| read.count())
            .collect::<Result<Vec<_>, _>>()?;
        if children
            .iter()
            .any(|child| !(first..files.len()).contains(child))
        {
            return Err(Lost::Unread);
        }
        lots.push((border, blocks, doors));
        districts.push(District {
            id,
            gate,
            files: first..files.len(),
            children,
            rings: Vec::with_capacity(block_count + 1),
            border: Vec::new(),
        });
    }
    let bridge_ends = read.nums(4 * bridge_count)?;
    let mut bridges = Vec::with_capacity(bridge_count);
    for ends in bridge_ends.as_chunks::<4>().0 {
        let a = grid.point(ends[0], ends[1]);
        let b = grid.point(ends[2], ends[3]);
        grid.main[a as usize] = true;
        grid.main[b as usize] = true;
        bridges.push((a, b));
    }
    for (district, (border, blocks, doors)) in districts.iter_mut().zip(lots) {
        for (file, (x, y)) in files[district.files.clone()].iter_mut().zip(doors) {
            file.gate = grid.point(x, y);
        }
        for block in blocks {
            district.rings.push(grid.ring(block));
        }
        district.rings.push(border);
    }
    let city = City {
        grid,
        districts,
        files,
    };
    Ok((city, bridges))
}

/// Lays the roads between districts: the sides of every district, each
/// stretch once however many districts lie along it, and the bridges. Each
/// district is given every corner along its border.
fn lay_roads(city: &mut City, bridges: &[(u32, u32)]) -> Vec<Road> {
    let City {
        grid, districts, ..
    } = city;
    let corners = Cells::new(grid, &(0..grid.x.len() as u32).collect::<Vec<_>>());
    let mut roads = Vec::<Road>::new();
    let mut laid = Map::<u64, ()>::default();
    let mut line = Vec::new();
    // The district whose border a corner was last put on.
    let mut on_border = vec![u32::MAX; grid.x.len()];
    for (d, district) in districts.iter_mut().enumerate() {
        let District { rings, border, .. } = district;
        let mut meet = |corner: u32| {
            if on_border[corner as usize] != d as u32 {
                on_border[corner as usize] = d as u32;
                border.push(corner);
            }
        };
        for (a, b) in rings.last().into_iter().flat_map(|ring| ring_sides(ring)) {
            grid.along(&corners, a, b, &mut line);
            let Some(&first) = line.first() else {
                continue;
            };
            let mut from = first;
            let mut parts = Vec::new();
            meet(from);
            for pair in line.windows(2) {
                let v = pair[1];
                let piece = grid.piece(pair[0], v);
                grid.major[piece as usize] = true;
                parts.push(piece);
                meet(v);
                if !grid.main[v as usize] {
                    continue;
                }
                if laid.insert(unordered(from, v), ()).is_none() {
                    let length = grid.distance(from, v);
                    roads.push(Road::new(from, v, length, std::mem::take(&mut parts)));
                }
                from = v;
                parts.clear();
            }
        }
    }
    for &(a, b) in bridges {
        let piece = grid.piece(a, b);
        grid.major[piece as usize] = true;
        grid.bridge[piece as usize] = true;
        roads.push(Road::new(a, b, grid.length[piece as usize], vec![piece]));
    }
    roads
}

/// Reads what the districts depend on each other by. For each district the
/// others it is tied to, whichever of the two depends on the other, and by
/// how much in all.
fn read_ties(
    read: &mut Read,
    district_count: usize,
    tie_count: usize,
) -> Result<Vec<Vec<(usize, f64)>>, Lost> {
    let mut peers: Vec<Vec<(usize, f64)>> = vec![Vec::new(); district_count];
    let mut tied = Map::<(usize, usize), usize>::default();
    for _ in 0..tie_count {
        let (a, b, weight) = (read.count()?, read.count()?, read.num()?);
        if a >= district_count || b >= district_count {
            return Err(Lost::Unread);
        }
        if a == b {
            continue;
        }
        for (a, b) in [(a, b), (b, a)] {
            let at = *tied.entry((a, b)).or_insert_with(|| {
                peers[a].push((b, 0.0));
                peers[a].len() - 1
            });
            peers[a][at].1 += weight;
        }
    }
    Ok(peers)
}

fn read_links(read: &mut Read, file_count: usize, link_count: usize) -> Result<Links, Lost> {
    let mut ends = Vec::with_capacity(link_count);
    let mut leaving: Vec<Vec<usize>> = vec![Vec::new(); file_count];
    for i in 0..link_count {
        let (a, b) = (read.count()?, read.count()?);
        if a >= file_count || b >= file_count {
            return Err(Lost::Unread);
        }
        leaving[a].push(i);
        ends.push((a, b));
    }
    Ok(Links { ends, leaving })
}

/// The ways one district looks for to others: which district, the slot of
/// its gate, and the same of the others with how much each is tied to it.
struct Search {
    from: usize,
    start: u32,
    to: Vec<(usize, f64)>,
    gates: Vec<u32>,
}

/// Finds the ways between districts along the roads, and returns them with
/// what is to be kept of the two rounds of searches they take. The first
/// round takes each way as if it were alone; then the roads that came out
/// busy are made cheaper and the second round finds the ways that count.
///
/// Each pair of districts is routed once, from the one tied to more
/// districts, and travelled both ways. What two districts send each other
/// then shares a road, and a district that looks only to busier ones needs
/// no search of its own.
///
/// `keep` says whether the city has a plan, and `known` is what the city
/// before left of the two rounds.
fn join_districts(
    city: &City,
    roads: &mut [Road],
    peers: &[Vec<(usize, f64)>],
    slots: &mut Slots,
    farm: Farm,
    keep: bool,
    known: [Option<Trunks>; 2],
) -> Result<(Arteries, [Option<Trunks>; 2]), Lost> {
    let City {
        grid, districts, ..
    } = city;
    let edges: Vec<_> = roads.iter().map(|r| (r.a, r.b, r.length, r.cost)).collect();
    let mut router = Router::new(&edges, grid, slots, ROAD_BEND);
    let mut ranked: Vec<usize> = (0..districts.len()).collect();
    ranked.sort_by(|&a, &b| peers[b].len().cmp(&peers[a].len()));
    let mut rank = vec![0; districts.len()];
    for (i, &d) in ranked.iter().enumerate() {
        rank[d] = i;
    }
    let mut searches = Vec::new();
    for from in 0..districts.len() {
        let to: Vec<(usize, f64)> = peers[from]
            .iter()
            .copied()
            .filter(|&(q, _)| rank[q] > rank[from])
            .collect();
        if to.is_empty() {
            continue;
        }
        let gates = to
            .iter()
            .map(|&(q, _)| slots.get(districts[q].gate).ok_or(Lost::Apart))
            .collect::<Result<Vec<_>, _>>()?;
        let start = slots.get(districts[from].gate).ok_or(Lost::Apart)?;
        searches.push(Search {
            from,
            start,
            to,
            gates,
        });
    }
    // What the searches are made from, in a row of numbers: every road as
    // it lies, and every search as where it begins and what it looks for.
    // Where the city before left the same row, its ways are the ways here.
    let mut key = Vec::new();
    if keep {
        key.reserve(5 * roads.len() + 4 * searches.len() + 1);
        key.push(roads.len() as u64);
        for road in &*roads {
            for corner in [road.a as usize, road.b as usize] {
                key.push(grid.x[corner].to_bits());
                key.push(grid.y[corner].to_bits());
            }
            key.push(road.length.to_bits());
        }
        for search in &searches {
            key.extend([
                search.from as u64,
                search.start as u64,
                search.to.len() as u64,
            ]);
            for (&(q, _), &gate) in search.to.iter().zip(&search.gates) {
                key.extend([q as u64, gate as u64]);
            }
        }
    }
    let sought: Vec<(u32, Vec<u32>)> = searches
        .iter()
        .map(|search| (search.start, search.gates.clone()))
        .collect();
    let round = |router: &mut Router, key: Vec<u64>, known: Option<Trunks>| match known {
        Some(known) if known.key == key => Ok(known),
        _ => {
            let ways = farm.search(router, &sought)?;
            Ok(Trunks { key, ways })
        }
    };
    let [first, second] = known;
    // Each road is given what the districts send each other in all. Even
    // the busiest road can only justify a bounded detour.
    let seeded = round(&mut router, key.clone(), first)?;
    for (search, ways) in searches.iter().zip(&seeded.ways) {
        for (way, &(_, weight)) in ways.iter().zip(&search.to) {
            for &k in way {
                roads[(k >> 1) as usize].load += weight;
            }
        }
    }
    for (road, street) in roads.iter_mut().zip(&mut router.streets) {
        road.cost = road.length * (1.0 - (math::log2(1.0 + road.load) * 0.025).min(0.32));
        street.cost = road.cost;
    }
    if keep {
        key.extend(roads.iter().map(|road| road.cost.to_bits()));
    }
    let routed = round(&mut router, key, second)?;
    let mut arteries = Arteries::default();
    for (search, ways) in searches.iter().zip(&routed.ways) {
        for (way, &(q, _)) in ways.iter().zip(&search.to) {
            let mut pieces = Vec::new();
            for &k in way {
                let parts = &roads[(k >> 1) as usize].parts;
                if k & 1 == 1 {
                    pieces.extend(parts.iter().rev());
                } else {
                    pieces.extend(parts);
                }
            }
            arteries.insert((search.from, q), pieces);
        }
    }
    Ok((arteries, [Some(seeded), Some(routed)]))
}

/// Finds the ways inside each district: from its gate to each of its files,
/// which every file is given as its `access`, and between the files that
/// depend on each other. `before` is what the city before left. A district
/// that is the same as there takes its streets and ways from it, and searches
/// only for the dependencies that are new. What the districts leave for the
/// next city is returned as well.
fn join_files(
    city: &mut City,
    links: &Links,
    slots: &mut Slots,
    farm: Farm,
    mut before: Map<u32, Kept>,
) -> Result<(Inside, Map<u32, Kept>), Lost> {
    let City {
        grid,
        districts,
        files,
    } = city;
    let mut after = Map::default();
    let mut inside = Inside {
        pieces: Vec::new(),
        ways: vec![None; links.ends.len()],
    };
    let mut seen = vec![u32::MAX; grid.x.len()];
    // The place of a corner among those of the district that is worked on.
    let mut at = vec![0u32; grid.x.len()];
    for (d, district) in districts.iter().enumerate() {
        let local = corners(grid, d as u32, district, files, &mut seen);
        for (i, &corner) in local.iter().enumerate() {
            at[corner as usize] = i as u32;
        }
        let key = district_key(grid, district, files, &local, &at);
        let known = before.remove(&district.id).filter(|known| known.key == key);
        let is_new = known.is_none();
        let mut kept = known.unwrap_or_else(|| Kept {
            key,
            streets: lay_streets(grid, district, &local)
                .iter()
                .map(|&(a, b)| (at[a as usize], at[b as usize]))
                .collect(),
            access: Vec::new(),
            routes: Map::default(),
        });
        // A piece lies the way round it is first met in, so the pieces are put
        // on the grid in the same order in every city.
        let pieces: Vec<u32> = kept
            .streets
            .iter()
            .map(|&(a, b)| grid.piece(local[a as usize], local[b as usize]))
            .collect();
        // What is to be searched for, each search from one corner to others:
        // the ways from the gate to the files where the district is new, then
        // for each file the ways to the files it depends on that are not known.
        let children = &district.children;
        let mut sought: Vec<(u32, Vec<u32>)> = Vec::new();
        if is_new {
            let gates = children.iter().map(|&child| files[child].gate).collect();
            sought.push((district.gate, gates));
        }
        // The dependencies inside the district, each with the numbers of its
        // two files, and those of them that are searched for.
        let mut within = Vec::new();
        let mut wanted = Vec::new();
        for &child in children {
            let mut gates = Vec::new();
            for &link in &links.leaving[child] {
                let to = links.ends[link].1;
                if files[to].district != d {
                    continue;
                }
                let pair = (files[child].id, files[to].id);
                within.push((link, pair));
                if !kept.routes.contains_key(&pair) {
                    wanted.push(pair);
                    gates.push(files[to].gate);
                }
            }
            if !gates.is_empty() {
                sought.push((files[child].gate, gates));
            }
        }
        let mut found = search_streets(grid, &pieces, sought, slots, farm)?.into_iter();
        if is_new {
            kept.access = found.next().ok_or(Lost::Unread)?;
        }
        kept.routes.extend(wanted.into_iter().zip(found.flatten()));
        // The ways of dependencies that are gone are not kept.
        if kept.routes.len() > within.len() {
            let there: Map<_, ()> = within.iter().map(|&(_, pair)| (pair, ())).collect();
            kept.routes.retain(|pair, _| there.contains_key(pair));
        }
        let in_pieces = |way: &[u32]| way.iter().map(|&i| pieces[i as usize]).collect();
        for (&child, way) in children.iter().zip(&kept.access) {
            files[child].access = in_pieces(way);
        }
        for (link, pair) in within {
            inside.add(link, in_pieces(&kept.routes[&pair]));
        }
        after.insert(district.id, kept);
    }
    Ok((inside, after))
}

impl Inside {
    fn add(&mut self, link: usize, way: Vec<u32>) {
        self.ways[link] = Some((self.pieces.len(), way.len()));
        self.pieces.extend(way);
    }
}

/// The corners that can cut a side inside a district, in order of where
/// they lie: its own, and those along its border. `seen` holds for each
/// corner the district `d` it was last met in.
fn corners(grid: &Grid, d: u32, district: &District, files: &[File], seen: &mut [u32]) -> Vec<u32> {
    let own = district
        .border
        .iter()
        .chain(district.rings.iter().flatten());
    let gates = files[district.files.clone()].iter().map(|file| &file.gate);
    let mut found = Vec::new();
    for &corner in own.chain(gates) {
        if seen[corner as usize] != d {
            seen[corner as usize] = d;
            found.push(corner);
        }
    }
    grid.sort(&mut found);
    found
}

/// What the streets inside a district are made from, told short: how many
/// corners there are, and two words mixed of where every corner lies, the
/// lots they bound, and the gates. `at` is the place of a corner in `local`.
fn district_key(
    grid: &Grid,
    district: &District,
    files: &[File],
    local: &[u32],
    at: &[u32],
) -> (u32, u32, u32) {
    let mut word = Word(0x811c_9dc5u32 as i32, 0x2545_f491);
    for &corner in local {
        word.place(grid.x[corner as usize]);
        word.place(grid.y[corner as usize]);
    }
    for ring in &district.rings {
        word.mix(-1);
        for &corner in ring {
            word.mix(at[corner as usize] as i32);
        }
    }
    word.mix(-2);
    word.place(grid.x[district.gate as usize]);
    word.place(grid.y[district.gate as usize]);
    for &child in &district.children {
        word.mix(at[files[child].gate as usize] as i32);
        word.mix(files[child].id as i32);
    }
    (local.len() as u32, word.0 as u32, word.1 as u32)
}

/// The streets round every block of a district and round the district itself,
/// each piece once, as the corners at its two ends.
fn lay_streets(grid: &Grid, district: &District, local: &[u32]) -> Vec<(u32, u32)> {
    let mut laid = Map::<u64, ()>::default();
    let corners = Cells::new(grid, local);
    let mut line = Vec::new();
    let mut streets = Vec::new();
    for (a, b) in district.rings.iter().flat_map(|ring| ring_sides(ring)) {
        grid.along(&corners, a, b, &mut line);
        for pair in line.windows(2) {
            if laid.insert(unordered(pair[0], pair[1]), ()).is_none() {
                streets.push((pair[0], pair[1]));
            }
        }
    }
    streets
}

/// Does the searches `sought` over the streets of a district, each from one
/// corner to others. For each search the way to each of those, as places in
/// `pieces`.
fn search_streets(
    grid: &Grid,
    pieces: &[u32],
    mut sought: Vec<(u32, Vec<u32>)>,
    slots: &mut Slots,
    farm: Farm,
) -> Result<Vec<Vec<Vec<u32>>>, Lost> {
    if sought.is_empty() {
        return Ok(Vec::new());
    }
    let streets: Vec<_> = pieces
        .iter()
        .map(|&piece| {
            let p = piece as usize;
            (grid.a[p], grid.b[p], grid.length[p], grid.length[p])
        })
        .collect();
    let mut router = Router::new(&streets, grid, slots, STREET_BEND);
    for (start, wanted) in &mut sought {
        *start = slots.get(*start).ok_or(Lost::Apart)?;
        for corner in wanted {
            *corner = slots.get(*corner).ok_or(Lost::Apart)?;
        }
    }
    let mut found = farm.search(&mut router, &sought)?;
    for link in found.iter_mut().flatten().flatten() {
        *link >>= 1;
    }
    Ok(found)
}

/// Sends every dependency along its way, and counts what each piece carries
/// each way: from the file that depends toward the file it depends on.
fn travel(
    city: &City,
    links: &Links,
    inside: &Inside,
    mut arteries: Arteries,
) -> Result<Traffic, Lost> {
    let City { grid, files, .. } = city;
    let count = grid.a.len();
    let mut load = vec![0u32; count];
    let mut forth = vec![0u32; count];
    let mut back = vec![0u32; count];
    // For each corner the trip that last came by, and how many pieces that
    // trip had gone by then.
    let mut trips = vec![0u32; grid.x.len()];
    let mut steps = vec![0usize; grid.x.len()];
    // The ways of a large city are most of all the memory there is, and a row
    // that grows is there twice while it moves. So it gets its room at once:
    // no way is longer than its parts.
    let artery = |from: usize, to: usize| {
        let way = arteries.get(&(from, to)).or(arteries.get(&(to, from)));
        way.map_or(0, Vec::len)
    };
    let longest = links.ends.iter().zip(&inside.ways).map(|(&(a, b), way)| {
        let (a, b) = (&files[a], &files[b]);
        way.map_or_else(
            || a.access.len() + artery(a.district, b.district) + b.access.len(),
            |(_, count)| count,
        )
    });
    let mut ways = Vec::<u32>::with_capacity(longest.sum());
    let mut ends = Vec::with_capacity(links.ends.len() + 1);
    ends.push(0);
    for (i, &(a, b)) in links.ends.iter().enumerate() {
        let start = ways.len();
        if let Some((from, count)) = inside.ways[i] {
            ways.extend(&inside.pieces[from..from + count]);
        } else {
            // Out by the way to the gate, along the roads, in by the way
            // from the other gate. The three are found apart, so together
            // they may come back to a place they have been: where the way
            // out runs along the border and the road returns over it, or
            // cuts a corner the road goes round. Each such round is
            // dropped, and the route then leaves the border where the road
            // passes and never goes to the gate at all.
            let (from, to) = (files[a].district, files[b].district);
            if !arteries.contains_key(&(from, to)) {
                let mut other = arteries.get(&(to, from)).ok_or(Lost::Apart)?.clone();
                other.reverse();
                arteries.insert((from, to), other);
            }
            let artery = &arteries[&(from, to)];
            let trip = i as u32 + 1;
            let mut at = files[a].gate;
            trips[at as usize] = trip;
            steps[at as usize] = 0;
            let out = files[a].access.iter().rev();
            for &piece in out.chain(artery).chain(&files[b].access) {
                let next = grid.across(piece, at);
                if trips[next as usize] != trip {
                    ways.push(piece);
                    trips[next as usize] = trip;
                    steps[next as usize] = ways.len() - start;
                    at = next;
                } else {
                    while ways.len() - start > steps[next as usize] {
                        let last = ways.pop().unwrap();
                        trips[at as usize] = 0;
                        at = grid.across(last, at);
                    }
                }
            }
        }
        let mut at = files[a].gate;
        for &piece in &ways[start..] {
            let p = piece as usize;
            load[p] += 1;
            if grid.a[p] == at {
                forth[p] += 1;
                at = grid.b[p];
            } else {
                back[p] += 1;
                at = grid.a[p];
            }
        }
        ends.push(ways.len() as i32);
    }
    Ok(Traffic {
        load,
        forth,
        back,
        ways,
        ends,
    })
}

/// Where a place of the sheet lies on the island: a few shears, five
/// numbers each, as `ui/lie.ts` tells them.
fn bent(bend: &[f64], mut x: f64, mut y: f64) -> (f64, f64) {
    for w in bend.as_chunks::<5>().0 {
        let s = w[3] * math::sin(w[2] * (x * w[0] + y * w[1]) + w[4]);
        x -= s * w[1];
        y += s * w[0];
    }
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two districts side by side, each of two blocks one above the other
    /// with a file on each, which opens on the street above it. There is a
    /// dependency inside the first and one across.
    fn city() -> (Vec<i32>, Vec<f64>) {
        let square = |x: f64, y: f64, w: f64, h: f64| vec![x, y, x + w, y, x + w, y + h, x, y + h];
        let mut whole = vec![2, 0, 1, 2];
        let mut parts = Vec::new();
        for (d, x) in [0.0, 10.0].into_iter().enumerate() {
            whole.extend([d as i32 + 1, 2, 4, 2]);
            parts.extend([0.0, 0.0]);
            parts.extend(square(x, 0.0, 10.0, 10.0));
            for y in [0.0, 5.0] {
                whole.push(4);
                parts.extend(square(x, y, 10.0, 5.0));
            }
            for (f, y) in [0.0, 5.0].into_iter().enumerate() {
                whole.push(10 * (d as i32 + 1) + f as i32);
                parts.extend([x + 5.0, y]);
            }
            whole.extend([2 * d as i32, 2 * d as i32 + 1]);
        }
        // The districts depend on each other, and so do these files.
        whole.extend([0, 1]);
        parts.push(1.0);
        whole.extend([0, 1, 0, 3]);
        // It is not bent.
        whole.push(0);
        (whole, parts)
    }

    #[test]
    fn every_dependency_has_a_way_that_holds_together() {
        let (whole, parts) = city();
        let mut plans = Plans::default();
        let found = find(&whole, &parts, 1, &mut plans, Farm::default()).unwrap();
        let [rows, _, gates, _, ends, ways, ..] = &found.whole[..] else {
            panic!()
        };
        assert_eq!(ends.len(), 3);
        for link in 0..2 {
            let way = &ways[ends[link] as usize..ends[link + 1] as usize];
            assert!(!way.is_empty());
            // From the gate of the file it leaves, piece by piece, to the
            // gate of the file it goes to.
            let (from, to) = [(0, 1), (0, 3)][link];
            let mut at = gates[from];
            for &street in way {
                let row = &rows[8 * street as usize..][..8];
                assert!(row[0] == at || row[1] == at);
                at = if row[0] == at { row[1] } else { row[0] };
            }
            assert_eq!(at, gates[to]);
        }
        // What each street carries is what goes along it.
        for (street, row) in rows.as_chunks::<8>().0.iter().enumerate() {
            let over = ways.iter().filter(|&&s| s as usize == street).count();
            assert_eq!(row[2] as usize, over);
            assert_eq!(row[3] + row[4], row[2]);
        }
        // The same city again under the same plan: the same streets, now
        // from what was kept.
        let again = find(&whole, &parts, 1, &mut plans, Farm::default()).unwrap();
        assert_eq!(found.whole, again.whole);
        assert_eq!(found.parts, again.parts);
        // A place for a light at least on every street, each way it is
        // travelled.
        let ways: i32 = rows
            .as_chunks::<8>()
            .0
            .iter()
            .map(|row| (row[3] > 0) as i32 + (row[4] > 0) as i32)
            .sum();
        assert!(found.small[0].len() >= 11 * ways as usize);
        assert_eq!(found.small[0].len() % 11, 0);
        // And under no plan.
        let alone = find(&whole, &parts, 0, &mut plans, Farm::default()).unwrap();
        assert_eq!(found.whole, alone.whole);
    }

    #[test]
    fn searches_left_to_others_come_to_the_same_streets() {
        let (whole, parts) = city();
        let alone = find(&whole, &parts, 0, &mut Plans::default(), Farm::default()).unwrap();
        // Built for the machine itself, what is shared out is searched by
        // `search` and told back as a worker would tell it.
        for hands in [1, 3] {
            let away = Farm { hands, heavy: 0 };
            let before = math::shared();
            let found = find(&whole, &parts, 0, &mut Plans::default(), away).unwrap();
            // A batch of one search is not worth sharing; one here is.
            assert!(math::shared() > before);
            assert_eq!(found.whole, alone.whole);
            assert_eq!(found.parts, alone.parts);
            assert_eq!(found.small, alone.small);
        }
    }

    #[test]
    fn what_is_not_a_city_is_said_to_be_none() {
        let (whole, parts) = city();
        let mut plans = Plans::default();
        assert!(matches!(
            find(
                &whole[..whole.len() - 1],
                &parts,
                0,
                &mut plans,
                Farm::default()
            ),
            Err(Lost::Unread)
        ));
        assert!(matches!(
            find(
                &whole,
                &parts[..parts.len() - 3],
                0,
                &mut plans,
                Farm::default()
            ),
            Err(Lost::Unread)
        ));
    }
}

//! Every building as the triangles a GPU draws.
//!
//! A vertex has two places: on the plain prism over the footprint and on
//! the building's full form. The GPU moves it from one to the other as the
//! building grows on screen, so a setback of a pixel is never drawn and
//! none appears at a jump. Heights are parts of the building's own height,
//! which the GPU is told apart from the form, so a building can grow or
//! sink without being made again. Every file has its lot as well, paving
//! inside a kerb, which is all that shows of a building with no height.
//!
//! The form of each building, its tiers and what they are scaled about,
//! is settled by the page (`massing.ts`) and handed over as it is.
//!
//! # What is handed over
//!
//! `told` in `ui/cityMesh.ts` writes two rows, read here from the front.
//!
//! Whole numbers: how many buildings, then how many rows each of the eight
//! tables of tints has (walls, roofs, the roofs of a village, lots, the
//! gardens of a village, and the walls, roof and square of a landmark).
//! Then for each building: its corners, what it is (1 a landmark, 2 by
//! the water, 4 in a village, 8 with a roof that falls to one side), its
//! era or -1, its seed, how many files depend on it, the corner its tiers
//! are scaled toward or -1, the side its ridge runs with or -1, how many
//! tiers; and for each tier what it is (1 a roof that falls to one side, 2
//! a wall that leans) and the corners its own place is told by.
//!
//! Fractions: the tables, three tints of three parts a row. Then for each
//! building: the shorter side of its lot, its height, its middle, how far
//! toward the corner its tiers are scaled, its corners, where each lies
//! down the fall of the roof if it has one and along the ridge if it has
//! one; and for each tier the part of the footprint it has at its foot and
//! at its head, where it begins and ends in the height, how long its ridge
//! is, and how far toward each of its corners its place lies.
//!
//! # What is found
//!
//! Whole numbers: the vertices, nine words each (plain x y, full x y,
//! plain height, full height as fractions of 32 bits; colour, index and
//! flags, the way the face runs); the triangles, the buildings by the
//! water once more at the end; and how many of the triangles' corners are
//! not of that second time. As fractions of 32 bits: eight a building,
//! the shorter side of its lot first and its height second and fourth.

use crate::read::{Lost, Read};
use crate::{Found, math, round};

// Flags of a building's vertex, above the 24 bits of the building's
// index: the top of a tier, the paving of a lot and its kerb, and the
// three faces that take their tone from the light: a wall, the wall of a
// pitched tier and a roof that falls to one side.
const ROOF: u32 = 1 << 24;
const INNER: u32 = 2 << 24;
const WALL: u32 = 4 << 24;
const PITCH: u32 = 8 << 24;
const SHED: u32 = 16 << 24;
const KERB: u32 = 32 << 24;
/// A landmark is lit from the ground.
const FLOODLIT: u32 = 64 << 24;

/// A building as it is handed over.
struct Building<'a> {
    /// Its number among the buildings, with the flag of a landmark.
    index: u32,
    landmark: bool,
    by_water: bool,
    /// Whether it stands in a village, in a garden of its own.
    garden: bool,
    era: i32,
    seed: u32,
    /// How many files depend on it.
    incoming: usize,
    /// The shorter side of its lot.
    size: f64,
    height: f64,
    middle: (f64, f64),
    /// The corner its tiers are scaled toward, or -1, and how far.
    anchor: i32,
    offset: f64,
    corners: &'a [f64],
    /// Where each corner lies down the fall of a roof that falls to one
    /// side: 0 is the highest, 1 the lowest.
    slope: &'a [f64],
    /// The side the ridge runs with, or -1, and how far along it each
    /// corner lies from the middle, in lengths of that side.
    ridge: i32,
    along: &'a [f64],
}

impl Building<'_> {
    fn count(&self) -> usize {
        self.corners.len() / 2
    }
    /// Its corners again and again, for one named by any number.
    fn corner(&self, i: usize) -> (f64, f64) {
        let i = 2 * (i % self.count());
        (self.corners[i], self.corners[i + 1])
    }
    /// One tone for the whole city, a little paler where more files depend
    /// on the building. A table of one row is the same for every era.
    fn tone(&self, table: &[f64]) -> [f64; 3] {
        let row = if self.era < 0 {
            0
        } else {
            (1 + self.era as usize).min(table.len() / 9 - 1)
        };
        let tint = &table[9 * row + 3 * (self.seed % 3) as usize..][..3];
        let value = 34.0 + 6.0 * round(15.0 + math::log2(1.0 + self.incoming as f64).min(3.0));
        [value * tint[0], value * tint[1], value * tint[2]]
    }
    /// The point a tier is scaled about. Most tiers are scaled about the
    /// point the form names; a house of a homestead has a point of its own.
    fn seat(&self, t: &Tier) -> (f64, f64) {
        let (cx, cy) = self.middle;
        let (mut x, mut y) = (cx, cy);
        if !t.corners.is_empty() {
            for (&i, &w) in t.corners.iter().zip(t.toward) {
                let v = self.corner(i as usize);
                x += (v.0 - cx) * w;
                y += (v.1 - cy) * w;
            }
        } else if self.anchor >= 0 {
            let v = self.corner(self.anchor as usize);
            x += (v.0 - cx) * self.offset;
            y += (v.1 - cy) * self.offset;
        }
        (x, y)
    }
}

/// One tier of a building: the footprint scaled about one point.
struct Tier<'a> {
    /// The part of the footprint it has at its foot and at its head.
    s0: f64,
    s1: f64,
    /// Where it begins and ends, as parts of the building's height.
    lo: f64,
    hi: f64,
    /// How long its ridge is, as a part of the building; 0 without one.
    ridge: f64,
    /// A roof that falls to one side.
    shed: bool,
    /// A wall that leans, and no roof.
    wall: bool,
    /// Its own place, as parts of the way from the middle to corners.
    corners: &'a [i32],
    toward: &'a [f64],
}

/// A place on the plain prism and on the full form, and how high on each.
type Place = [f64; 6];

fn byte(v: f64) -> u32 {
    // Not a number is nothing, as it is to the page.
    if v.is_nan() {
        0
    } else {
        round(v).clamp(0.0, 255.0) as u32
    }
}

/// A tint made `f` as strong, as three bytes of a colour.
fn scaled(tint: [f64; 3], f: f64) -> u32 {
    byte(tint[0] * f) | byte(tint[1] * f) << 8 | byte(tint[2] * f) << 16
}

/// A direction on the map as two signed 16-bit parts of one word.
fn heading(dx: f64, dy: f64) -> u32 {
    let length = math::hypot(dx, dy);
    let k = 32767.0
        / if length == 0.0 || length.is_nan() {
            1.0
        } else {
            length
        };
    let part = |v: f64| (round(v * k) as i64 as u32) & 0xffff;
    part(dx) | part(dy) << 16
}

#[derive(Default)]
struct Mesh {
    vertices: Vec<i32>,
    triangles: Vec<i32>,
}

impl Mesh {
    fn vertex(&mut self, place: Place, color: u32, id: u32, face: u32) -> i32 {
        let at = (self.vertices.len() / 9) as i32;
        for part in place {
            self.vertices.push((part as f32).to_bits() as i32);
        }
        self.vertices.extend([color as i32, id as i32, face as i32]);
        at
    }
    fn triangle(&mut self, a: i32, b: i32, c: i32) {
        self.triangles.extend([a, b, c]);
    }
    /// A convex ring as a fan about its middle. The fourth part of the
    /// colour is 255 at the middle and 0 on the ring: what lies between
    /// tells a pixel how far it is from the edge of the roof.
    ///
    /// The corners of a flat roof are told which way from its middle they
    /// lie, for the light to run across it.
    fn fan(&mut self, ring: &[Place], middle: Place, color: u32, id: u32, face: u32) {
        let flat = id & (ROOF | SHED) == ROOF;
        let m = self.vertex(middle, color | 255 << 24, id, face);
        let first = (self.vertices.len() / 9) as i32;
        for &place in ring {
            let face = if flat {
                heading(place[2] - middle[2], place[3] - middle[3])
            } else {
                face
            };
            self.vertex(place, color, id, face);
        }
        let n = ring.len() as i32;
        for i in 0..n {
            self.triangle(m, first + i, first + (i + 1) % n);
        }
    }
    /// One tier: a wall over each side of the footprint, and a roof. `way`
    /// is which way round the footprint goes, `wall` and `roof` are the
    /// colours of the two. The last is room to work in, kept from one tier
    /// to the next.
    fn tier(
        &mut self,
        b: &Building,
        t: &Tier,
        way: f64,
        wall: u32,
        roof: u32,
        [foot, head]: &mut [Vec<Place>; 2],
    ) {
        let n = b.count();
        let (lo, hi) = (t.lo, t.hi);
        let (cx, cy) = b.middle;
        let (ax, ay) = b.seat(t);
        // The middle of the tier at its foot: a tier narrows toward its
        // own middle.
        let (x, y) = (ax + (cx - ax) * t.s0, ay + (cy - ay) * t.s0);
        foot.clear();
        head.clear();
        for i in 0..n {
            let q = b.corner(i);
            let (fx, fy) = (ax + (q.0 - ax) * t.s0, ay + (q.1 - ay) * t.s0);
            foot.push([q.0, q.1, fx, fy, lo, lo]);
            let top = if t.ridge == 0.0 || t.ridge.is_nan() {
                (x + (fx - x) * (t.s1 / t.s0), y + (fy - y) * (t.s1 / t.s0))
            } else {
                let edge = b.ridge.max(0) as usize;
                let (from, to) = (b.corner(edge), b.corner(edge + 1));
                let k = b.along.get(i).copied().unwrap_or(0.0) * t.ridge * t.s0;
                (x + (to.0 - from.0) * k, y + (to.1 - from.1) * k)
            };
            // A little less than its whole height, so that a wall is left
            // under the lowest edge.
            let fall = if t.shed {
                b.slope.get(i).copied().unwrap_or(0.0) * (hi - lo) * 0.92
            } else {
                0.0
            };
            head.push([q.0, q.1, top.0, top.1, hi, hi - fall]);
        }
        let pitched = t.s1 != t.s0;
        let id = b.index | if pitched { PITCH } else { WALL };
        // The faces of a pitched roof are of the roof's own stuff. Walls
        // that lean are walls all the same.
        let skin = if pitched && !t.wall { roof } else { wall };
        // The fourth part of the colour runs from 0 at one corner of the
        // wall to 255 at the next: it tells a pixel how far it is from the
        // nearer corner.
        let far = skin | 255 << 24;
        for i in 0..n {
            let j = (i + 1) % n;
            let (from, to) = (b.corner(i), b.corner(j));
            let face = heading(way * (to.0 - from.0), way * (to.1 - from.1));
            let a = self.vertex(foot[i], skin, id, face);
            let b = self.vertex(foot[j], far, id, face);
            let c = self.vertex(head[j], far, id, face);
            let d = self.vertex(head[i], skin, id, face);
            self.triangle(a, b, c);
            self.triangle(a, c, d);
        }
        // A tier that ends in a point or a ridge has a top all the same:
        // it is nothing on the full form, and the roof of the plain prism.
        let (mut flags, mut face) = (ROOF, 0);
        if t.shed && b.slope.len() == n {
            // The roof falls from its highest corner toward its lowest.
            let (mut high, mut low) = (0, 0);
            for i in 1..n {
                if b.slope[i] < b.slope[high] {
                    high = i;
                }
                if b.slope[i] > b.slope[low] {
                    low = i;
                }
            }
            flags |= SHED;
            let (from, to) = (b.corner(high), b.corner(low));
            face = heading(to.0 - from.0, to.1 - from.1);
        }
        // The middle of a flat ring lies at the mean of its corners, and so
        // does the middle of a sloping one: a roof is a plane.
        let mut middle = [0.0, 0.0, 0.0, 0.0, hi, 0.0];
        for q in &*head {
            for w in [0, 1, 2, 3, 5] {
                middle[w] += q[w] / n as f64;
            }
        }
        self.fan(head, middle, roof, b.index | flags, face);
    }
}

/// Reads one building, the `row`-th, and its tiers into `tiers`.
fn read_building<'a>(
    read: &mut Read<'a>,
    row: usize,
    tiers: &mut Vec<Tier<'a>>,
) -> Result<Building<'a>, Lost> {
    let n = read.count()?;
    let what = read.int()?;
    let landmark = what & 1 != 0;
    let era = read.int()?;
    let seed = read.int()? as u32;
    let incoming = read.count()?;
    let anchor = read.int()?;
    let ridge = read.int()?;
    let tier_count = read.count()?;
    let building = Building {
        index: row as u32 | if landmark { FLOODLIT } else { 0 },
        landmark,
        by_water: what & 2 != 0,
        garden: what & 4 != 0,
        era,
        seed,
        incoming,
        anchor,
        ridge,
        size: read.num()?,
        height: read.num()?,
        middle: (read.num()?, read.num()?),
        offset: read.num()?,
        corners: read.ring(n)?,
        slope: read.nums(if what & 8 != 0 { n } else { 0 })?,
        along: read.nums(if ridge >= 0 { n } else { 0 })?,
    };
    tiers.clear();
    for _ in 0..tier_count {
        let what = read.int()?;
        let places = read.count()?;
        let [s0, s1, lo, hi, ridge] = *read.nums(5)? else {
            return Err(Lost::Unread);
        };
        tiers.push(Tier {
            s0,
            s1,
            lo,
            hi,
            ridge,
            shed: what & 1 != 0,
            wall: what & 2 != 0,
            corners: read.ints(places)?,
            toward: read.nums(places)?,
        });
    }
    Ok(building)
}

/// Makes the triangles of every building. The top of this module tells what
/// is read and what is returned.
pub fn build(whole: &[i32], parts: &[f64]) -> Result<Found, Lost> {
    let mut read = Read::new(whole, parts);
    let count = read.count()?;
    // Three tints to a row, three parts to a tint.
    let mut tables = Vec::with_capacity(8);
    let rows = read.ints(8)?;
    for &rows in rows {
        let rows = usize::try_from(rows).map_err(|_| Lost::Unread)?;
        if rows == 0 {
            return Err(Lost::Unread);
        }
        tables.push(read.nums(rows * 9)?);
    }
    let [
        walls,
        roofs,
        slates,
        grounds,
        lawns,
        limestone,
        copper,
        squares,
    ] = tables[..]
    else {
        return Err(Lost::Unread);
    };
    let mut mesh = Mesh::default();
    let mut info = vec![0f32; count * 8];
    let mut riverside = Vec::new();
    let mut rings = [vec![], vec![]];
    let mut tiers = Vec::new();
    for row in 0..count {
        let b = read_building(&mut read, row, &mut tiers)?;
        // A landmark keeps its form from farther off than a building its
        // size.
        info[row * 8] = (b.size * if b.landmark { 3.0 } else { 1.0 }) as f32;
        info[row * 8 + 1] = b.height as f32;
        info[row * 8 + 3] = b.height as f32;
        let n = b.count();
        if n < 3 {
            continue;
        }
        let (wall, roof, lot) = if b.landmark {
            (limestone, copper, if b.garden { lawns } else { squares })
        } else if b.garden {
            (walls, slates, lawns)
        } else {
            (walls, roofs, grounds)
        };
        let wall = scaled(b.tone(wall), 1.0);
        let roof = scaled(b.tone(roof), 1.0);
        let lot = b.tone(lot);
        let first = mesh.triangles.len();
        let (mut mx, mut my, mut turn) = (0.0, 0.0, 0.0);
        for i in 0..n {
            let (p, q) = (b.corner(i), b.corner(i + 1));
            mx += p.0 / n as f64;
            my += p.1 / n as f64;
            turn += p.0 * q.1 - q.0 * p.1;
        }
        // Footprints run the same way round: this only guards the
        // lighting.
        let way = if turn < 0.0 { -1.0 } else { 1.0 };
        // The lot: paving inside a kerb. Nothing here stands up, so it
        // cannot be taken for a low roof. The paving draws in from the
        // kerb by a width the GPU sets.
        rings[0].clear();
        rings[0].extend(
            b.corners
                .as_chunks::<2>()
                .0
                .iter()
                .map(|q| [q[0], q[1], q[0], q[1], 0.0, 0.0]),
        );
        // A garden has a hedge where a lot has a kerb.
        mesh.fan(
            &rings[0],
            [mx, my, mx, my, 0.0, 0.0],
            scaled(lot, if b.garden { 0.6 } else { 0.8 }),
            b.index | KERB,
            0,
        );
        let (cx, cy) = b.middle;
        rings[0].clear();
        rings[0].extend(
            b.corners
                .as_chunks::<2>()
                .0
                .iter()
                .map(|q| [q[0], q[1], cx, cy, 0.0, 0.0]),
        );
        mesh.fan(
            &rings[0],
            [mx, my, cx, cy, 0.0, 0.0],
            scaled(lot, if b.garden { 0.84 } else { 0.64 }),
            b.index | INNER,
            0,
        );
        for t in &tiers {
            mesh.tier(&b, t, way, wall, roof, &mut rings);
        }
        if b.by_water {
            riverside.push((first, mesh.triangles.len()));
        }
    }
    // The buildings by the water once more, for what the water returns.
    let all = mesh.triangles.len();
    for (from, to) in riverside {
        mesh.triangles.extend_from_within(from..to);
    }
    Ok(Found {
        whole: vec![mesh.vertices, mesh.triangles, vec![all as i32]],
        parts: vec![],
        small: vec![info],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A square lot with a box on it, and the same by the water.
    #[test]
    fn a_box_on_a_square_lot() {
        let table = |rows: usize| vec![1.0; 9 * rows];
        let mut whole = vec![2, 5, 5, 5, 5, 5, 1, 1, 1];
        let mut parts = Vec::new();
        for rows in [5, 5, 5, 5, 5, 1, 1, 1] {
            parts.extend(table(rows));
        }
        for by_water in [0, 2] {
            whole.extend([4, by_water, -1, 7, 3, -1, -1, 1, 0, 0]);
            parts.extend([10.0, 20.0, 5.0, 5.0, 0.0]);
            parts.extend([0.0, 0.0, 10.0, 0.0, 10.0, 10.0, 0.0, 10.0]);
            parts.extend([1.0, 1.0, 0.0, 1.0, 0.0]);
        }
        let found = build(&whole, &parts).unwrap();
        // The kerb and the paving are fans of five, each wall four
        // corners, and the roof a fan of five.
        let each = 5 + 5 + 4 * 4 + 5;
        assert_eq!(found.whole[0].len(), 9 * 2 * each);
        // Four triangles to a fan and two to a wall; the second building
        // twice.
        let triangles = 4 + 4 + 2 * 4 + 4;
        assert_eq!(found.whole[2], [3 * 2 * triangles as i32]);
        assert_eq!(found.whole[1].len(), 3 * 3 * triangles);
        assert_eq!(found.small[0][..4], [10.0, 20.0, 0.0, 20.0]);
        // The roof is at the building's whole height, on both forms.
        let roof = &found.whole[0][9 * (each - 5)..9 * each];
        assert_eq!(f32::from_bits(roof[4] as u32), 1.0);
        assert_eq!(f32::from_bits(roof[5] as u32), 1.0);
        assert_eq!(roof[7] as u32, ROOF);
        // What is short of a building is not read as one.
        assert!(build(&whole[..whole.len() - 1], &parts).is_err());
    }
}

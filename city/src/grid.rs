//! The corners of a city and the pieces of street between them (`Grid`), and a
//! quick way to the corners near a side (`Cells`).

use crate::{math, round};
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

/// Numbers are their own hash, mixed: the keys here are corners and pairs
/// of them, and there are many.
#[derive(Default)]
pub struct Quick(u64);

impl Quick {
    fn mix(&mut self, n: u64) {
        self.0 = (self.0.rotate_left(5) ^ n).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

impl Hasher for Quick {
    fn finish(&self) -> u64 {
        // The table looks at the high bits and the low ones both.
        self.0 ^ (self.0 >> 29)
    }
    fn write(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.mix(byte as u64);
        }
    }
    fn write_u32(&mut self, n: u32) {
        self.mix(n as u64);
    }
    fn write_u64(&mut self, n: u64) {
        self.mix(n);
    }
    fn write_i64(&mut self, n: i64) {
        self.mix(n as u64);
    }
    fn write_usize(&mut self, n: usize) {
        self.mix(n as u64);
    }
}

pub(crate) type Map<K, V> = HashMap<K, V, BuildHasherDefault<Quick>>;

/// The sides of a ring of corners, each from one corner to the next.
/// Corners so close that the grid holds them as one have none between them.
pub(crate) fn ring_sides(ring: &[u32]) -> impl Iterator<Item = (u32, u32)> {
    let next = ring.iter().cycle().skip(1);
    ring.iter()
        .zip(next)
        .map(|(&a, &b)| (a, b))
        .filter(|(a, b)| a != b)
}

/// One key for two corners, whichever of them comes first.
pub(crate) fn unordered(a: u32, b: u32) -> u64 {
    (a.min(b) as u64) << 32 | a.max(b) as u64
}

/// How far off a side a corner may be and still lie on it.
const NEAR: f64 = 2.5e-6;

/// Every corner in the city once, however many lots meet at it, and every
/// stretch of street between two neighbouring corners, a piece, once.
/// Rounding to a millionth joins the two copies of a shared corner after the
/// ground was divided again and again in fractions. A street on the border of a district is
/// the same piece for the files along it on either side and for the
/// traffic between districts, so what it carries is counted in one place.
#[derive(Default)]
pub(crate) struct Grid {
    at: Map<(i64, i64), u32>,
    pub(crate) x: Vec<f64>,
    pub(crate) y: Vec<f64>,
    /// A corner a road between districts may turn or end at.
    pub(crate) main: Vec<bool>,
    pieces: Map<u64, u32>,
    pub(crate) a: Vec<u32>,
    pub(crate) b: Vec<u32>,
    pub(crate) length: Vec<f64>,
    pub(crate) major: Vec<bool>,
    pub(crate) bridge: Vec<bool>,
}

impl Grid {
    pub(crate) fn point(&mut self, x: f64, y: f64) -> u32 {
        let (xi, yi) = (round(x * 1e6), round(y * 1e6));
        let next = self.x.len() as u32;
        *self.at.entry((xi as i64, yi as i64)).or_insert_with(|| {
            self.x.push(xi / 1e6);
            self.y.push(yi / 1e6);
            self.main.push(false);
            next
        })
    }
    /// The corners of a ring that is told in pairs of numbers.
    pub(crate) fn ring(&mut self, places: &[f64]) -> Vec<u32> {
        places
            .as_chunks::<2>()
            .0
            .iter()
            .map(|at| self.point(at[0], at[1]))
            .collect()
    }
    pub(crate) fn distance(&self, a: u32, b: u32) -> f64 {
        let (a, b) = (a as usize, b as usize);
        math::hypot(self.x[a] - self.x[b], self.y[a] - self.y[b])
    }
    pub(crate) fn piece(&mut self, a: u32, b: u32) -> u32 {
        let key = unordered(a, b);
        if let Some(&piece) = self.pieces.get(&key) {
            return piece;
        }
        let piece = self.a.len() as u32;
        self.a.push(a);
        self.b.push(b);
        self.length.push(self.distance(a, b));
        self.major.push(false);
        self.bridge.push(false);
        self.pieces.insert(key, piece);
        piece
    }
    /// The other end of a piece.
    pub(crate) fn across(&self, piece: u32, from: u32) -> u32 {
        let piece = piece as usize;
        if self.a[piece] == from {
            self.b[piece]
        } else {
            self.a[piece]
        }
    }
    /// Where the two ends of a piece lie.
    pub(crate) fn ends(&self, piece: u32) -> [f64; 4] {
        let (a, b) = (self.a[piece as usize], self.b[piece as usize]);
        let (a, b) = (a as usize, b as usize);
        [self.x[a], self.y[a], self.x[b], self.y[b]]
    }
    /// Corners in order of where they lie, left to right and then down.
    pub(crate) fn sort(&self, corners: &mut [u32]) {
        corners.sort_unstable_by(|&v, &w| {
            let (v, w) = (v as usize, w as usize);
            self.x[v]
                .total_cmp(&self.x[w])
                .then(self.y[v].total_cmp(&self.y[w]))
        });
    }
    /// The corners that lie on the side from `a` to `b`, in order along
    /// it: both ends, every junction and every gate. `corners` are those
    /// that are looked at.
    pub(crate) fn along(&self, corners: &Cells, a: u32, b: u32, line: &mut Vec<u32>) {
        line.clear();
        let (ax, ay) = (self.x[a as usize], self.y[a as usize]);
        let (bx, by) = (self.x[b as usize], self.y[b as usize]);
        let (dx, dy) = (bx - ax, by - ay);
        let tolerance = NEAR * math::hypot(dx, dy);
        let (xmin, xmax) = (ax.min(bx) - NEAR, ax.max(bx) + NEAR);
        let (ymin, ymax) = (ay.min(by) - NEAR, ay.max(by) + NEAR);
        for &v in corners.within(xmin, ymin, xmax, ymax) {
            let (x, y) = (self.x[v as usize], self.y[v as usize]);
            let inside = x >= xmin && x <= xmax && y >= ymin && y <= ymax;
            if inside && ((x - ax) * dy - (y - ay) * dx).abs() <= tolerance {
                line.push(v);
            }
        }
        line.sort_by(|&v, &w| {
            let (v, w) = (v as usize, w as usize);
            let by = (self.x[v] - self.x[w]) * dx + (self.y[v] - self.y[w]) * dy;
            by.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        });
        let first = line.iter().position(|&v| v == a);
        let last = line.iter().position(|&v| v == b);
        match (first, last) {
            (Some(first), Some(last)) if first <= last => {
                line.truncate(last + 1);
                line.drain(..first);
            }
            _ => line.clear(),
        }
    }
    /// The gate of a district: the middle of a long side that also faces
    /// `vx, vy`, toward the busiest of its neighbours. Each side that was the
    /// best so far while choosing keeps a junction at its middle, as
    /// `junctions` in `ui/streets.ts` does for the bridges to stand between.
    pub(crate) fn gate(&mut self, ring: &[u32], vx: f64, vy: f64) -> u32 {
        let (mut highest, mut x, mut y) = (f64::NEG_INFINITY, 0.0, 0.0);
        for (a, b) in ring_sides(ring) {
            let (a, b) = (a as usize, b as usize);
            let (dx, dy) = (self.x[b] - self.x[a], self.y[b] - self.y[a]);
            let facing = (vx * dy - vy * dx) / math::hypot(vx, vy).max(1.0);
            let score = math::hypot(dx, dy) + 0.72 * facing;
            if score > highest {
                highest = score;
                x = (self.x[a] + self.x[b]) / 2.0;
                y = (self.y[a] + self.y[b]) / 2.0;
                let junction = self.point(x, y);
                self.main[junction as usize] = true;
            }
        }
        self.point(x, y)
    }
}

/// Corners sorted into the cells of a square net, about one to a cell, so that
/// those near a side are found without looking through all of them.
pub(crate) struct Cells {
    x: f64,
    y: f64,
    size: f64,
    columns: usize,
    rows: usize,
    /// The corners in cell `i`, counted row by row, are
    /// `corners[first[i]..first[i + 1]]`.
    first: Vec<u32>,
    corners: Vec<u32>,
}

impl Cells {
    pub(crate) fn new(grid: &Grid, corners: &[u32]) -> Self {
        let range = |place: &[f64]| {
            let places = corners.iter().map(|&v| place[v as usize]);
            let (low, high) = (f64::INFINITY, f64::NEG_INFINITY);
            places.fold((low, high), |(low, high), at| (low.min(at), high.max(at)))
        };
        let ((x, right), (y, bottom)) = (range(&grid.x), range(&grid.y));
        let (width, height, count) = (right - x, bottom - y, corners.len() as f64);
        // Never so small that one row or column has more cells than there are
        // corners.
        let size = (width * height / count)
            .sqrt()
            .max(width.max(height) / count)
            .max(NEAR);
        let mut cells = Cells {
            x,
            y,
            size,
            columns: (width / size) as usize + 1,
            rows: (height / size) as usize + 1,
            first: Vec::new(),
            corners: vec![0; corners.len()],
        };
        let cell = |v: u32| {
            let (column, row) = cells.cell(grid.x[v as usize], grid.y[v as usize]);
            row * cells.columns + column
        };
        // Each count is one cell further on, and filling a cell moves its
        // beginning up to that of the next.
        let mut first = vec![0u32; cells.columns * cells.rows + 2];
        for &v in corners {
            first[cell(v) + 2] += 1;
        }
        for i in 2..first.len() {
            first[i] += first[i - 1];
        }
        let mut sorted = vec![0; corners.len()];
        for &v in corners {
            let at = &mut first[cell(v) + 1];
            sorted[*at as usize] = v;
            *at += 1;
        }
        cells.first = first;
        cells.corners = sorted;
        cells
    }
    /// The column and the row of the cell a place is in, or of the nearest.
    fn cell(&self, x: f64, y: f64) -> (usize, usize) {
        let column = ((x - self.x) / self.size) as usize;
        let row = ((y - self.y) / self.size) as usize;
        (column.min(self.columns - 1), row.min(self.rows - 1))
    }
    /// The corners in all cells that a rectangle touches.
    fn within(&self, left: f64, top: f64, right: f64, bottom: f64) -> impl Iterator<Item = &u32> {
        let (from, first) = self.cell(left, top);
        let (to, last) = self.cell(right, bottom);
        (first..=last).flat_map(move |row| {
            let row = row * self.columns;
            let cells = self.first[row + from] as usize..self.first[row + to + 1] as usize;
            &self.corners[cells]
        })
    }
}

//! What lies on the streets of a city once it is known what they carry: the
//! runs of road they make up, the lights that move along them, the lamps
//! beside them and the lines of the bridges, all but the first as the GPU
//! takes them.

use crate::grid::Grid;
use crate::math;

/// How busy a street is, in twelve steps: a road between districts counts
/// as one step busier than a lane that carries the same.
fn step(load: u32, major: bool) -> u32 {
    let step = math::log2(1.0 + load as f64).floor() as u32 + major as u32;
    step.min(11)
}

/// A fraction as the GPU takes it, in a row of whole numbers.
fn bits(x: f32) -> i32 {
    x.to_bits() as i32
}

/// The bridges that carry something, each as one line the GPU takes
/// (`cityMesh.ts`): its two ends, a width, how much it carries, its colour
/// and its style. Bridges have a shader to themselves, which reads only the
/// ends and what is carried.
pub(crate) fn bridge_lines(grid: &Grid, bridges: &[u32], load: &[u32]) -> Vec<i32> {
    let mut rows = Vec::with_capacity(8 * bridges.len());
    for &piece in bridges {
        rows.extend(grid.ends(piece).map(|x| bits(x as f32)));
        rows.extend([bits(0.0), bits(load[piece as usize] as f32), -1, 0]);
    }
    rows
}

/// Lamps stand along the busier roads: at the corners of the road and
/// every thirty units along it, each as a point the GPU takes
/// (`cityMesh.ts`). Each lamp knows from how far it is still lit: seen
/// from twice as far, one lamp stands for the four around it, the one on
/// the busiest road, so that a road never turns into a line of light.
pub(crate) fn lamps(grid: &Grid, streets: &[u32], load: &[u32]) -> Vec<i32> {
    const LAMP: i32 = 3;
    struct Lamp {
        x: f64,
        y: f64,
        /// How busy its road is (`step`).
        busy: u32,
        /// How many times the distance may double before it goes out.
        level: u32,
    }
    // The corners a lamp stands at, each with its busiest road, and the
    // place of a corner among them.
    let mut posts = Vec::<(u32, u32)>::new();
    let mut post = vec![usize::MAX; grid.x.len()];
    let mut lamps = Vec::new();
    for &piece in streets {
        let busy = step(load[piece as usize], grid.major[piece as usize]);
        if busy < 5 {
            continue;
        }
        let (a, b) = (grid.a[piece as usize], grid.b[piece as usize]);
        for q in [a, b] {
            match post[q as usize] {
                usize::MAX => {
                    post[q as usize] = posts.len();
                    posts.push((q, busy));
                }
                at => posts[at].1 = posts[at].1.max(busy),
            }
        }
        let (a, b, length) = (a as usize, b as usize, grid.length[piece as usize]);
        let mut k = 1.0;
        while k * 30.0 < length {
            lamps.push(Lamp {
                x: grid.x[a] + ((grid.x[b] - grid.x[a]) * k * 30.0) / length,
                y: grid.y[a] + ((grid.y[b] - grid.y[a]) * k * 30.0) / length,
                busy,
                level: 0,
            });
            k += 1.0;
        }
    }
    for &(q, busy) in &posts {
        lamps.push(Lamp {
            x: grid.x[q as usize],
            y: grid.y[q as usize],
            busy,
            level: 0,
        });
    }
    lamps.sort_by(|a, b| {
        b.busy
            .cmp(&a.busy)
            .then(a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal))
            .then(a.y.partial_cmp(&b.y).unwrap_or(std::cmp::Ordering::Equal))
    });
    let mut left: Vec<usize> = (0..lamps.len()).collect();
    let mut taken = std::collections::HashSet::new();
    for level in 0..16 {
        if left.is_empty() {
            break;
        }
        let cell = 30.0 * 2f64.powi(level);
        taken.clear();
        left.retain(|&at| {
            let lamp = &mut lamps[at];
            let key = (
                (lamp.x / cell).floor() as i64,
                (lamp.y / cell).floor() as i64,
            );
            if !taken.insert(key) {
                return false;
            }
            lamp.level = level as u32;
            true
        });
        if level == 0 {
            // The lamps there are: the rest stood where another did.
            let kept: std::collections::HashSet<usize> = left.iter().copied().collect();
            let mut at = 0;
            lamps.retain(|_| {
                at += 1;
                kept.contains(&(at - 1))
            });
            left = (0..lamps.len()).collect();
        }
    }
    let mut rows = Vec::with_capacity(8 * lamps.len());
    for lamp in &lamps {
        rows.extend([
            bits(lamp.x as f32),
            bits(lamp.y as f32),
            bits(0.0),
            bits(lamp.busy as f32),
            bits(lamp.level as f32),
            -1,
            -1,
            LAMP,
        ]);
    }
    rows
}

/// How far apart the places of a light are along a street, in units of the
/// map: one every `GRAIN`, all of them moving on together.
const GRAIN: f64 = 4.0;

/// The places a light may be on the streets: one row of eleven for one place on one
/// street in one direction, as the GPU draws them (`cityShaders.ts`). Half
/// of the places are of rank 0, a quarter of rank 1 and so on, and a place
/// is lit when its rank is high enough for what its street carries and
/// for how far the camera stands. A light that the next street will not
/// keep goes out before it gets there, so each row also says what the
/// streets before and after carry the same way.
pub(crate) fn flow(
    grid: &Grid,
    streets: &[u32],
    runs: &[Run],
    forth: &[u32],
    back: &[u32],
) -> Vec<f32> {
    let level = |count: u32| {
        if count > 0 {
            math::log2(count as f64)
        } else {
            -1.0
        }
    };
    // How far apart on screen the lights of a street stand, for what it
    // carries one way: the same rule as the shader's.
    let spaced = |carried: f64| 240.0 / (1.0 + 0.75 * carried);
    let mut rows = Vec::new();
    for (i, &piece) in streets.iter().enumerate() {
        let p = piece as usize;
        let (run, length) = (&runs[i], grid.length[p]);
        for along in [true, false] {
            let count = if along { forth[p] } else { back[p] };
            if count == 0 || length.is_nan() || length <= 0.0 {
                continue;
            }
            let (from, to) = if along {
                (grid.a[p], grid.b[p])
            } else {
                (grid.b[p], grid.a[p])
            };
            // Where the street begins on its run, counted the way the
            // lights go.
            let start = if run.flip == along {
                run.run + length
            } else {
                run.run
            };
            let rising = run.flip != along;
            let offset = if rising { start } else { -start };
            // The same way of travel on the streets before and after.
            let carried = |t: i32, into: bool, q: u32| {
                if t < 0 {
                    return -1.0;
                }
                let t = streets[t as usize] as usize;
                let same = if into { grid.b[t] == q } else { grid.a[t] == q };
                level(if same { forth[t] } else { back[t] })
            };
            let here = level(count);
            let before = carried(if rising { run.before } else { run.after }, true, from);
            let after = carried(if rising { run.after } else { run.before }, false, to);
            // No closer than the lights of this street ever come, however
            // near the camera stands.
            let rank = math::log2(spaced(here) / 8.0 / GRAIN).floor();
            let step = GRAIN * 2f64.powi(rank.clamp(0.0, 12.0) as i32);
            let (from, to) = (from as usize, to as usize);
            for j in 0..(length / step).ceil() as u32 {
                rows.extend([
                    grid.x[from] as f32,
                    grid.y[from] as f32,
                    grid.x[to] as f32,
                    grid.y[to] as f32,
                    offset as f32,
                    step as f32,
                    j as f32,
                    here as f32,
                    before as f32,
                    after as f32,
                    run.whole as f32,
                ]);
            }
        }
    }
    rows
}

/// The place of a street on the run of road it is a part of.
#[derive(Clone)]
pub(crate) struct Run {
    /// How far along its run the street begins, and how long the run is.
    pub(crate) run: f64,
    pub(crate) whole: f64,
    /// Whether the run passes it from its second end to its first.
    pub(crate) flip: bool,
    /// The streets before and after it on the run, or -1.
    pub(crate) before: i32,
    pub(crate) after: i32,
}

/// Streets that carry on into one another are one run of road. At each
/// junction the streets pair off, the straightest and most alike in what
/// they carry first, and a street left over ends its run there. Each
/// street learns its place on its run, so
/// that whatever moves along a road keeps its step from one street to the
/// next.
pub(crate) fn runs(grid: &Grid, streets: &[u32], load: &[u32]) -> Vec<Run> {
    let n = streets.len();
    let ends = |s: usize| {
        let piece = streets[s] as usize;
        (grid.a[piece], grid.b[piece])
    };
    // Each street at each of its ends, those at one corner together.
    let mut meet: Vec<(u32, usize)> = (0..n)
        .flat_map(|s| [(ends(s).0, s), (ends(s).1, s)])
        .collect();
    meet.sort_unstable();
    // The street each street carries on into past each of its ends.
    let mut past_a = vec![usize::MAX; n];
    let mut past_b = vec![usize::MAX; n];
    for list in meet.chunk_by(|a, b| a.0 == b.0) {
        let q = list[0].0;
        let (qx, qy) = (grid.x[q as usize], grid.y[q as usize]);
        let away: Vec<(f64, f64, f64)> = list
            .iter()
            .map(|&(_, s)| {
                let (a, b) = ends(s);
                let o = if a == q { b } else { a } as usize;
                let (x, y) = (grid.x[o] - qx, grid.y[o] - qy);
                let d = math::hypot(x, y);
                let d = if d == 0.0 { 1.0 } else { d };
                (
                    x / d,
                    y / d,
                    math::log2(1.0 + load[streets[s] as usize] as f64),
                )
            })
            .collect();
        let mut pairs = Vec::new();
        for i in 0..list.len() {
            for j in i + 1..list.len() {
                let turn = away[i].0 * away[j].0 + away[i].1 * away[j].1;
                // Not back the way it came.
                if turn > 0.5 {
                    continue;
                }
                pairs.push((-turn - 0.08 * (away[i].2 - away[j].2).abs(), i, j));
            }
        }
        pairs.sort_by(|a, b| {
            (b.0 - a.0)
                .partial_cmp(&0.0)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut taken = vec![false; list.len()];
        for &(_, i, j) in &pairs {
            if taken[i] || taken[j] {
                continue;
            }
            taken[i] = true;
            taken[j] = true;
            for (s, t) in [(list[i].1, list[j].1), (list[j].1, list[i].1)] {
                if ends(s).0 == q {
                    past_a[s] = t;
                } else {
                    past_b[s] = t;
                }
            }
        }
    }
    let past = |s: usize, q: u32| {
        let next = if ends(s).0 == q { past_a[s] } else { past_b[s] };
        (next != usize::MAX).then_some(next)
    };
    let mut found = vec![
        Run {
            run: 0.0,
            whole: 0.0,
            flip: false,
            before: -1,
            after: -1,
        };
        n
    ];
    let mut done = vec![false; n];
    let mut seen = vec![usize::MAX; n];
    for first in 0..n {
        if done[first] {
            continue;
        }
        // Back to where the run begins, then along it. A run that closes
        // on itself begins wherever it was met.
        let mut s = first;
        let mut q = ends(s).0;
        seen[s] = first;
        while let Some(t) = past(s, q) {
            if seen[t] == first {
                break;
            }
            seen[t] = first;
            let (a, b) = ends(t);
            q = if a == q { b } else { a };
            s = t;
        }
        // Every run counts from a place of its own. Counted from nothing,
        // lights would set out on every road of the city at the same
        // moment.
        let from = (math::sin(grid.x[q as usize] * 12.9898 + grid.y[q as usize] * 78.233)
            * 43758.5453)
            % 1.0;
        let origin = (from.abs() * 16384.0).floor();
        let mut along = Vec::new();
        let mut run = origin;
        let mut last = None::<usize>;
        let mut next = Some(s);
        while let Some(s) = next {
            if done[s] {
                break;
            }
            done[s] = true;
            along.push(s);
            let (a, b) = ends(s);
            found[s].run = run;
            found[s].flip = a != q;
            found[s].before = last.map_or(-1, |last| last as i32);
            if let Some(last) = last {
                found[last].after = s as i32;
            }
            run += grid.length[streets[s] as usize];
            let far = if found[s].flip { a } else { b };
            last = Some(s);
            next = past(s, far);
            q = far;
        }
        // How long the whole run is, for each street of it.
        for s in along {
            found[s].whole = run - origin;
        }
    }
    found
}

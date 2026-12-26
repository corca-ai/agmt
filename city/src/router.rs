//! The search for the shortest ways over a set of streets (`Router`), and how
//! a batch of searches is shared out among other workers (`Farm`).

use crate::grid::Grid;
use crate::math;
use crate::read::{Lost, Read};

/// The other workers there are to share searches with. The searches of a
/// city come in batches, each over one set of streets, and no search needs
/// the answer of another. So a batch is shared out among the workers
/// (`ui/cityFarm.ts`), this one does a share of it meanwhile, and then waits
/// for the ways the others found.
#[derive(Clone, Copy, Default)]
pub struct Farm {
    /// How many other workers there are.
    pub hands: usize,
    /// Fewer searches than this, counted as searches times streets, are
    /// done here: sharing them out costs more than it saves.
    pub heavy: usize,
}

impl Farm {
    /// The ways of `searches` over the streets of `router`, for each
    /// search the way to each place it looks for.
    pub(crate) fn search(
        self,
        router: &mut Router,
        searches: &[(u32, Vec<u32>)],
    ) -> Result<Vec<Vec<Vec<u32>>>, Lost> {
        let mut mine = searches.len();
        if self.hands > 0 && mine > 1 && mine * router.streets.len() >= self.heavy {
            let own = (mine / (self.hands + 1)).max(1);
            // The rest as `search` takes it: how many corners, streets
            // and searches there are, the ends of the streets, and each
            // search as where it begins and the places it looks for; then
            // what a turn costs and each street's direction and cost.
            let mut whole = vec![
                router.reached.len() as i32,
                router.streets.len() as i32,
                (mine - own) as i32,
            ];
            let mut parts = vec![router.bend];
            for street in &router.streets {
                whole.extend([street.a as i32, street.b as i32]);
                parts.extend([street.ux, street.uy, street.cost]);
            }
            for (start, wanted) in &searches[own..] {
                whole.extend([*start as i32, wanted.len() as i32]);
                whole.extend(wanted.iter().map(|&v| v as i32));
            }
            if math::share(&whole, &parts) {
                mine = own;
            }
        }
        let (here, away) = searches.split_at(mine);
        let ways: Result<Vec<_>, Lost> = here
            .iter()
            .map(|(start, wanted)| router.routes(*start, wanted))
            .collect();
        if away.is_empty() {
            return ways;
        }
        // The answer is waited for even where a search here has failed, so
        // that it is not taken for the answer to the next batch.
        let answer = math::gather();
        let mut ways = ways?;
        match answer {
            Some(answer) => {
                let found = answered(&answer)?;
                let links = 2 * router.streets.len() as u32;
                let fits = found.len() == away.len()
                    && found.iter().zip(away).all(|(ways, (_, wanted))| {
                        ways.len() == wanted.len() && ways.iter().flatten().all(|&k| k < links)
                    });
                if !fits {
                    return Err(Lost::Unread);
                }
                ways.extend(found);
            }
            // Where the others did not answer, or could not find a way, the
            // searches are done here after all.
            None => {
                for (start, wanted) in away {
                    ways.push(router.routes(*start, wanted)?);
                }
            }
        }
        Ok(ways)
    }
}

/// Does searches that were shared out: a batch as `Farm::search` writes it,
/// or a part of one (`ui/cityFarm.ts` divides it). Returns for each search
/// how many places it looked for, and for each of those how many links the
/// way there has and which (`Router::routes`).
pub fn search(whole: &[i32], parts: &[f64]) -> Result<Vec<i32>, Lost> {
    let mut read = Read::new(whole, parts);
    let (corners, street_count, searches) = (read.count()?, read.count()?, read.count()?);
    let bend = read.num()?;
    let mut streets = Vec::with_capacity(street_count);
    for _ in 0..street_count {
        let (a, b) = (read.count()?, read.count()?);
        if a >= corners || b >= corners {
            return Err(Lost::Unread);
        }
        streets.push(Street {
            a: a as u32,
            b: b as u32,
            ux: read.num()?,
            uy: read.num()?,
            cost: read.num()?,
        });
    }
    let mut router = Router::packed(corners, streets, bend);
    let mut found = Vec::new();
    for _ in 0..searches {
        let (start, count) = (read.count()?, read.count()?);
        let wanted = (0..count)
            .map(|_| Ok(read.count()? as u32))
            .collect::<Result<Vec<u32>, Lost>>()?;
        if start >= corners || wanted.iter().any(|&v| v as usize >= corners) {
            return Err(Lost::Unread);
        }
        found.push(count as i32);
        for way in router.routes(start as u32, &wanted)? {
            found.push(way.len() as i32);
            found.extend(way.iter().map(|&k| k as i32));
        }
    }
    Ok(found)
}

/// Reads the answer to a batch: how many searches it had, and then what
/// `search` returned for them, in their order.
fn answered(answer: &[i32]) -> Result<Vec<Vec<Vec<u32>>>, Lost> {
    let mut read = Read::new(answer, &[]);
    let searches = read.count()?;
    let mut ways = Vec::with_capacity(searches);
    for _ in 0..searches {
        let count = read.count()?;
        let mut found = Vec::with_capacity(count);
        for _ in 0..count {
            let length = read.count()?;
            let way = read.ints(length)?;
            found.push(way.iter().map(|&k| k as u32).collect());
        }
        ways.push(found);
    }
    Ok(ways)
}

/// The place of each corner in the arrays of the router made last. `stamp`
/// says by which router a corner was last given one, so that nothing has to
/// be cleared for the next.
#[derive(Default)]
pub(crate) struct Slots {
    of: Vec<u32>,
    stamp: Vec<u32>,
    now: u32,
}

impl Slots {
    pub(crate) fn get(&self, corner: u32) -> Option<u32> {
        let corner = corner as usize;
        (self.stamp.get(corner) == Some(&self.now)).then(|| self.of[corner])
    }
}

/// A street as a router has it: the slots of its two ends, its direction
/// from the first to the second, and what it costs to go along.
pub(crate) struct Street {
    a: u32,
    b: u32,
    ux: f64,
    uy: f64,
    pub(crate) cost: f64,
}

/// A street as it leaves one of its corners: link 2i runs along street i from
/// its first end to its second, and link 2i + 1 the same street back.
#[derive(Clone, Default)]
struct Link {
    number: u32,
    to: u32,
    ux: f64,
    uy: f64,
}

/// What a search knows of a corner: what the cheapest way there costs, and the
/// link it arrives by, as its place in `links`. It holds only where `mark` is
/// the number of the present search, `generation`.
#[derive(Clone, Default)]
struct Reached {
    cost: f64,
    by: u32,
    mark: u32,
}

/// The corners a search has to go on from, the cheapest first, in a binary
/// heap. Which of two that cost the same comes first decides between ways that
/// are as good as each other, so the heap is written out here, where no
/// library can change it.
#[derive(Default)]
struct Heap(Vec<(f64, u32)>);

impl Heap {
    fn push(&mut self, cost: f64, corner: u32) {
        let mut i = self.0.len();
        self.0.push((cost, corner));
        while i > 0 {
            let parent = (i - 1) >> 1;
            if self.0[parent].0 <= cost {
                break;
            }
            self.0[i] = self.0[parent];
            i = parent;
        }
        self.0[i] = (cost, corner);
    }
    fn pop(&mut self) -> Option<(f64, u32)> {
        let last = self.0.pop()?;
        let heap = &mut self.0[..];
        let Some(&first) = heap.first() else {
            return Some(last);
        };
        let mut i = 0;
        loop {
            let mut child = 2 * i + 1;
            if child >= heap.len() {
                break;
            }
            if child + 1 < heap.len() && heap[child + 1].0 < heap[child].0 {
                child += 1;
            }
            if heap[child].0 >= last.0 {
                break;
            }
            heap[i] = heap[child];
            i = child;
        }
        heap[i] = last;
        Some(first)
    }
}

/// Shortest paths over one set of streets, one tree for each origin. The
/// streets are packed into arrays once and every search reuses the same
/// scratch space, so a search costs only the corners it reaches.
///
/// A turn costs `bend` times how far it turns: nothing straight on, `bend`
/// at a right angle, and more steeply past that, up to four times `bend`
/// to double back. Of two ways about as long, the one with fewer and
/// gentler corners wins, which is also the one more routes share. The cost
/// is charged against the street a corner was first reached by, which is
/// not exact but never gives a path its own cost does not match.
pub(crate) struct Router {
    pub(crate) streets: Vec<Street>,
    /// The links that leave corner `v` are `links[first[v]..first[v + 1]]`.
    first: Vec<u32>,
    links: Vec<Link>,
    reached: Vec<Reached>,
    /// `generation` for each corner that is still looked for.
    want: Vec<u32>,
    heap: Heap,
    generation: u32,
    bend: f64,
}

impl Router {
    /// `edges` are the streets: the two corners, how long it is and what it
    /// costs to go along.
    pub(crate) fn new(
        edges: &[(u32, u32, f64, f64)],
        grid: &Grid,
        slots: &mut Slots,
        bend: f64,
    ) -> Self {
        slots.now += 1;
        slots.of.resize(grid.x.len(), 0);
        slots.stamp.resize(grid.x.len(), 0);
        let mut count = 0u32;
        let mut slot = |corner: usize| {
            if slots.stamp[corner] != slots.now {
                slots.stamp[corner] = slots.now;
                slots.of[corner] = count;
                count += 1;
            }
            slots.of[corner]
        };
        let streets = edges
            .iter()
            .map(|&(a, b, length, cost)| {
                let (a, b) = (a as usize, b as usize);
                Street {
                    a: slot(a),
                    b: slot(b),
                    ux: (grid.x[b] - grid.x[a]) / length,
                    uy: (grid.y[b] - grid.y[a]) / length,
                    cost,
                }
            })
            .collect();
        Self::packed(count as usize, streets, bend)
    }

    /// The same for streets that already have the slots of their corners, of
    /// which there are `count`.
    fn packed(count: usize, streets: Vec<Street>, bend: f64) -> Self {
        let mut first = vec![0u32; count + 1];
        for street in &streets {
            first[street.a as usize + 1] += 1;
            first[street.b as usize + 1] += 1;
        }
        for i in 0..count {
            first[i + 1] += first[i];
        }
        let mut fill = first[..count].to_vec();
        let mut links = vec![Link::default(); 2 * streets.len()];
        let mut leave = |from: u32, link: Link| {
            let at = &mut fill[from as usize];
            links[*at as usize] = link;
            *at += 1;
        };
        for (i, &Street { a, b, ux, uy, .. }) in streets.iter().enumerate() {
            let number = 2 * i as u32;
            leave(
                a,
                Link {
                    number,
                    to: b,
                    ux,
                    uy,
                },
            );
            leave(
                b,
                Link {
                    number: number + 1,
                    to: a,
                    ux: -ux,
                    uy: -uy,
                },
            );
        }
        Router {
            streets,
            first,
            links,
            reached: vec![Reached::default(); count],
            want: vec![0; count],
            heap: Heap::default(),
            generation: 0,
            bend,
        }
    }

    /// The ways from one corner to others, each as the numbers of the links
    /// it goes along in order.
    fn routes(&mut self, start: u32, destinations: &[u32]) -> Result<Vec<Vec<u32>>, Lost> {
        self.spread(start, destinations);
        let mut path = Vec::new();
        destinations
            .iter()
            .map(|&destination| {
                path.clear();
                let mut at = destination;
                while at != start {
                    let reached = &self.reached[at as usize];
                    if reached.mark != self.generation {
                        return Err(Lost::Apart);
                    }
                    let number = self.links[reached.by as usize].number;
                    path.push(number);
                    let street = &self.streets[(number >> 1) as usize];
                    at = if number & 1 == 1 { street.b } else { street.a };
                }
                Ok(path.iter().rev().copied().collect())
            })
            .collect()
    }

    /// Finds the cheapest ways from `start` to the corners round it, and on
    /// outward until every one of `destinations` is reached.
    fn spread(&mut self, start: u32, destinations: &[u32]) {
        self.generation += 1;
        let generation = self.generation;
        let mut pending = 0;
        for &v in destinations {
            if self.want[v as usize] != generation {
                self.want[v as usize] = generation;
                pending += 1;
            }
        }
        self.reached[start as usize] = Reached {
            cost: 0.0,
            by: u32::MAX,
            mark: generation,
        };
        self.heap.0.clear();
        self.heap.push(0.0, start);
        while pending > 0 {
            let Some((cost, corner)) = self.heap.pop() else {
                return;
            };
            let v = corner as usize;
            if cost > self.reached[v].cost {
                continue;
            }
            if self.want[v] == generation {
                self.want[v] = 0;
                pending -= 1;
            }
            // The street it came by, turned round, is not taken again. There
            // is none at the start, and no turn to pay for.
            let (back, ux, uy, bend) = match self.links.get(self.reached[v].by as usize) {
                Some(link) => (link.number ^ 1, link.ux, link.uy, self.bend),
                None => (u32::MAX, 0.0, 0.0, 0.0),
            };
            for by in self.first[v]..self.first[v + 1] {
                let link = &self.links[by as usize];
                if link.number == back {
                    continue;
                }
                let mut cost = cost + self.streets[(link.number >> 1) as usize].cost;
                let cos = ux * link.ux + uy * link.uy;
                if cos < 0.999 {
                    cost += bend * (1.0 - cos + if cos < 0.0 { 2.0 * cos * cos } else { 0.0 });
                }
                let reached = &mut self.reached[link.to as usize];
                if reached.mark == generation && cost >= reached.cost {
                    continue;
                }
                *reached = Reached {
                    cost,
                    by,
                    mark: generation,
                };
                self.heap.push(cost, link.to);
            }
        }
    }
}

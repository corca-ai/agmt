//! The two rows of numbers a call is handed, whole ones and fractions, read
//! from the front. What each number means is told at the top of the module
//! that reads it.

/// Why a call has no answer.
#[derive(Debug)]
pub enum Lost {
    /// A place no street leads to.
    Apart,
    /// The numbers handed over are not what the call takes.
    Unread,
}

pub(crate) struct Read<'a> {
    whole: &'a [i32],
    parts: &'a [f64],
}

impl<'a> Read<'a> {
    pub(crate) fn new(whole: &'a [i32], parts: &'a [f64]) -> Self {
        Read { whole, parts }
    }
    /// The next whole number.
    pub(crate) fn int(&mut self) -> Result<i32, Lost> {
        Ok(self.ints(1)?[0])
    }
    /// The next whole number, which counts something or is a place in a row.
    pub(crate) fn count(&mut self) -> Result<usize, Lost> {
        usize::try_from(self.int()?).map_err(|_| Lost::Unread)
    }
    pub(crate) fn ints(&mut self, count: usize) -> Result<&'a [i32], Lost> {
        let (taken, rest) = self.whole.split_at_checked(count).ok_or(Lost::Unread)?;
        self.whole = rest;
        Ok(taken)
    }
    /// The next fraction.
    pub(crate) fn num(&mut self) -> Result<f64, Lost> {
        Ok(self.nums(1)?[0])
    }
    pub(crate) fn nums(&mut self, count: usize) -> Result<&'a [f64], Lost> {
        let (taken, rest) = self.parts.split_at_checked(count).ok_or(Lost::Unread)?;
        self.parts = rest;
        Ok(taken)
    }
    /// The next `count` places, two fractions each.
    pub(crate) fn ring(&mut self, count: usize) -> Result<&'a [f64], Lost> {
        self.nums(2 * count)
    }
}

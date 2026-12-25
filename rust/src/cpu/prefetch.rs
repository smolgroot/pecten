//! The cartridge prefetch buffer: while the CPU leaves the cartridge bus alone, it reads the
//! halfwords that follow the last opcode fetched from cartridge ROM. `bus.rs` decides when it
//! runs; the rules are in `doc/rust-core/memory-map.md`.

use crate::memory::{AccessKind, AccessWidth, MemoryMap, slowest_sequential_halfword};
use crate::state::{State, StateError, StateReader, StateWriter};

const CAPACITY: u8 = 8;

/// A running buffer. One that is stopped is empty, so it needs no state.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct PrefetchBuffer {
    /// Address of the first halfword held, or of the one being read if none is.
    address: u32,
    /// Halfwords held.
    held: u8,
    /// Cycles left on the halfword being read; 0 while the buffer is full and pauses.
    cycles_left: u8,
}

impl PrefetchBuffer {
    /// Starts reading at `address` with nothing held.
    pub(super) fn start(memory: &MemoryMap, address: u32) -> Self {
        Self {
            address,
            held: 0,
            cycles_left: read_cycles(memory, address),
        }
    }

    pub(super) fn address(&self) -> u32 {
        self.address
    }

    /// Whether the halfword being read arrives after one more cycle.
    pub(super) fn in_last_cycle(&self) -> bool {
        self.cycles_left == 1
    }

    /// Reads on for `cycles`, or until the buffer is full.
    pub(super) fn advance(&mut self, memory: &MemoryMap, mut cycles: u32) {
        while self.held < CAPACITY {
            if cycles < u32::from(self.cycles_left) {
                self.cycles_left -= cycles as u8;
                return;
            }
            cycles -= u32::from(self.cycles_left);
            self.held += 1;
            self.cycles_left = 0;
            if self.held < CAPACITY {
                self.read_next(memory);
            }
        }
    }

    /// Hands over the first opcode, of one or two `halfwords`, and returns the cycles the CPU
    /// waits for it.
    pub(super) fn take(&mut self, memory: &MemoryMap, halfwords: u8) -> u32 {
        if self.held >= halfwords {
            let was_full = self.held == CAPACITY;
            self.address += 2 * u32::from(halfwords);
            self.held -= halfwords;
            if was_full {
                self.read_next(memory);
            }
            self.advance(memory, 1);
            return 1;
        }
        let mut cycles = 0;
        while self.held < halfwords {
            cycles += u32::from(self.cycles_left);
            self.held += 1;
            self.read_next(memory);
        }
        self.address += 2 * u32::from(halfwords);
        self.held = 0;
        cycles
    }

    fn read_next(&mut self, memory: &MemoryMap) {
        self.cycles_left = read_cycles(memory, self.address + 2 * u32::from(self.held));
    }
}

impl State for PrefetchBuffer {
    fn save(&self, writer: &mut StateWriter) {
        let Self {
            address,
            held,
            cycles_left,
        } = self;
        address.save(writer);
        held.save(writer);
        cycles_left.save(writer);
    }

    /// Refuses values that no program can produce. The setting that a read started under may have
    /// changed since, so its cycles are only compared with the slowest one.
    fn load(&mut self, reader: &mut StateReader) -> Result<(), StateError> {
        self.address.load(reader)?;
        self.held.load(reader)?;
        self.cycles_left.load(reader)?;
        // The buffer follows an opcode in cartridge ROM.
        let address_is_possible =
            self.address.is_multiple_of(2) && (0x0800_0002..=0x0E00_0000).contains(&self.address);
        let read_is_possible = |buffer: &Self| {
            let next = buffer.address + 2 * u32::from(buffer.held);
            (1..=slowest_sequential_halfword(next)).contains(&u32::from(buffer.cycles_left))
        };
        let is_possible = address_is_possible
            && match self.held {
                0..CAPACITY => read_is_possible(self),
                CAPACITY => self.cycles_left == 0,
                _ => false,
            };
        if is_possible {
            Ok(())
        } else {
            Err(StateError::Invalid("prefetch buffer"))
        }
    }
}

/// Cycles the buffer takes to read the halfword at `address`: those of a sequential access.
fn read_cycles(memory: &MemoryMap, address: u32) -> u8 {
    memory.access_cycles(address, AccessWidth::Halfword, AccessKind::Sequential) as u8
}

use super::*;

/// Size of one CPU access.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessWidth {
    Byte,
    Halfword,
    Word,
}

impl AccessWidth {
    /// Transfers that the access takes on a 16-bit bus.
    #[inline(always)]
    pub fn halfwords(self) -> u8 {
        if self == Self::Word { 2 } else { 1 }
    }

    #[inline(always)]
    pub fn bytes(self) -> u32 {
        match self {
            Self::Byte => 1,
            Self::Halfword => 2,
            Self::Word => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessKind {
    NonSequential,
    /// Follows the previous access at the next address, in the same burst.
    Sequential,
}

/// Cartridge ROM is divided into blocks of 128 KiB, each of which starts a new burst.
const ROM_BLOCK_MASK: u32 = 0x1_FFFF;

/// Whether no block starts between two addresses. Callers may pass addresses outside cartridge ROM:
/// they are compared by the same 128 KiB blocks, each of which lies in one memory region.
#[inline(always)]
pub(crate) fn in_same_rom_block(first: u32, second: u32) -> bool {
    first & !ROM_BLOCK_MASK == second & !ROM_BLOCK_MASK
}

/// Cycles of a non-sequential access, by its 2-bit `WAITCNT` setting: one cycle plus 4, 3, 2, or 8
/// wait states.
const FIRST_ACCESS_CYCLES: [u8; 4] = [5, 4, 3, 9];

/// Cycles of a non-sequential and of a sequential halfword in each ROM window, by the window's
/// 3-bit `WAITCNT` field.
const ROM_HALFWORD_CYCLES: [[[u8; 2]; 8]; 3] = {
    // One cycle plus the wait states of the second access.
    let second = [[3, 2], [5, 2], [9, 2]];
    let mut table = [[[0; 2]; 8]; 3];
    let mut window = 0;
    while window < 3 {
        let mut field = 0;
        while field < 8 {
            table[window][field] = [FIRST_ACCESS_CYCLES[field & 3], second[window][field >> 2]];
            field += 1;
        }
        window += 1;
    }
    table
};

/// See [`MemoryMap::access_cycles`].
#[inline(always)]
fn cycles_under(waitcnt: u16, address: u32, width: AccessWidth, kind: AccessKind) -> u32 {
    let halfwords = u32::from(width.halfwords());
    match address >> 24 {
        0x02 => 3 * halfwords,
        0x05 | 0x06 => halfwords,
        region @ 0x08..=0x0D => {
            let window = (region as usize - 0x08) / 2;
            let field = (waitcnt >> (2 + 3 * window)) & 7;
            let [non_sequential, sequential] =
                ROM_HALFWORD_CYCLES[window][usize::from(field)].map(u32::from);
            let starts_burst = kind == AccessKind::NonSequential || address & ROM_BLOCK_MASK == 0;
            let first = if starts_burst { non_sequential } else { sequential };
            first + (halfwords - 1) * sequential
        }
        // An 8-bit bus that transfers one byte. GBATEK gives the cost of a byte access only;
        // that wide accesses take the same is an assumption.
        0x0E | 0x0F => u32::from(FIRST_ACCESS_CYCLES[usize::from(waitcnt & 3)]),
        _ => 1,
    }
}

/// The most cycles a sequential halfword takes at `address` under any wait-state setting.
pub(crate) fn slowest_sequential_halfword(address: u32) -> u32 {
    (0..1 << 11)
        .map(|waitcnt| cycles_under(waitcnt, address, AccessWidth::Halfword, AccessKind::Sequential))
        .max()
        .unwrap_or(0)
}

impl MemoryMap {
    /// Cycles of one CPU access to `address`, wait states included. This is the only place that
    /// applies wait states. Every data access of the CPU is priced here, and so is every opcode
    /// fetch, except one that the prefetch buffer serves: that costs what is left of the buffer's
    /// own reads, which are priced here. DMA, BIOS services, and host reads are not.
    ///
    /// External work RAM, palette RAM, VRAM, and cartridge ROM have a 16-bit bus, so a word takes
    /// two accesses (GBATEK, "GBA Memory Map"). The cartridge follows `WAITCNT` (GBATEK, "GBA
    /// System Control"), which is read on every access so that no derived value can go stale.
    #[inline(always)]
    pub fn access_cycles(&self, address: u32, width: AccessWidth, kind: AccessKind) -> u32 {
        cycles_under(self.waitcnt(), address, width, kind)
    }

    /// Whether `WAITCNT` turns the cartridge prefetch buffer on.
    #[inline(always)]
    pub fn prefetch_enabled(&self) -> bool {
        self.waitcnt() & (1 << 14) != 0
    }

    #[inline(always)]
    fn waitcnt(&self) -> u16 {
        const OFFSET: usize = (WAITCNT_ADDR - IO_BASE) as usize;
        u16::from_le_bytes([self.io[OFFSET], self.io[OFFSET + 1]])
    }
}

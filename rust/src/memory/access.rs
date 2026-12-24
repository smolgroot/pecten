use super::*;

/// Size of one CPU access.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessWidth {
    Byte,
    Halfword,
    Word,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessKind {
    NonSequential,
    /// Follows the previous access at the next address, in the same burst.
    Sequential,
}

impl MemoryMap {
    /// Cycles of one CPU access to `address`, wait states included. This is the only place that
    /// prices an access: every opcode fetch and data access of the CPU goes through it, and DMA,
    /// BIOS services, and host reads do not.
    ///
    /// External work RAM, palette RAM, and VRAM have a 16-bit bus, so a word takes two accesses
    /// (GBATEK, "GBA Memory Map"). Cartridge ROM and save memory cost 1 cycle for now.
    #[inline(always)]
    pub fn access_cycles(&self, address: u32, width: AccessWidth, _kind: AccessKind) -> u32 {
        let halfwords = if width == AccessWidth::Word { 2 } else { 1 };
        match address >> 24 {
            0x02 => 3 * halfwords,
            0x05 | 0x06 => halfwords,
            _ => 1,
        }
    }
}

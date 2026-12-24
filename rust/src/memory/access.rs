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
    /// BIOS services, and host reads do not. Every region costs 1 cycle for now.
    #[inline(always)]
    pub fn access_cycles(&self, _address: u32, _width: AccessWidth, _kind: AccessKind) -> u32 {
        1
    }
}

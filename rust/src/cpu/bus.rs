//! The CPU's side of the bus. Data accesses are charged to the running instruction as they are
//! made. Its internal cycles and the opcode fetches that follow are charged when it ends.

use super::*;
use crate::memory::{AccessKind, AccessWidth, in_same_rom_block};

/// The opcode fetches that follow an instruction's data accesses and internal cycles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CodeFetches {
    /// One that continues the burst.
    Sequential,
    /// One after a data access or an internal cycle. The ARM7TDMI marks some of these as
    /// sequential, but on the cartridge bus the burst has ended (GBATEK, "Prefetch Disable Bug").
    NonSequential,
    /// Three at the new program counter: two that refill the pipeline, and the one after them.
    Refill,
    /// None: the cost of a BIOS service covers everything.
    BiosService,
}

/// Bytes between two opcodes.
#[inline(always)]
fn opcode_size(thumb: bool) -> u32 {
    if thumb { 2 } else { 4 }
}

#[inline(always)]
fn is_cartridge_rom(address: u32) -> bool {
    matches!(address >> 24, 0x08..=0x0D)
}

impl ThumbCpu {
    fn charge_data(
        &mut self,
        memory: &MemoryMap,
        address: u32,
        width: AccessWidth,
        kind: AccessKind,
    ) {
        let cycles = memory.access_cycles(address, width, kind);
        self.cycles += cycles;
        self.end_code_burst();
        if self.prefetch.is_some() {
            self.interleave_data_with_prefetch(memory, address, cycles);
        }
    }

    /// Every instruction that loads, `SWP` included, has one internal cycle, however many words it
    /// transfers. It comes after all the data accesses, so [`Self::end_instruction`] charges it.
    fn charge_read(
        &mut self,
        memory: &MemoryMap,
        address: u32,
        width: AccessWidth,
        kind: AccessKind,
    ) {
        self.internal_cycles = 1;
        self.charge_data(memory, address, width, kind);
    }

    /// Adds internal cycles, which [`Self::end_instruction`] charges.
    pub(super) fn charge_internal(&mut self, cycles: u32) {
        self.internal_cycles += cycles;
        self.end_code_burst();
    }

    /// A pipeline refill keeps its own sequence, even when a charge comes after it.
    fn end_code_burst(&mut self) {
        if self.code_fetches == CodeFetches::Sequential {
            self.code_fetches = CodeFetches::NonSequential;
        }
    }

    /// Charges a BIOS service its estimate, in place of any access.
    pub(super) fn charge_bios_service(&mut self, cycles: u32) {
        self.cycles = cycles;
        self.code_fetches = CodeFetches::BiosService;
    }

    #[inline(always)]
    pub(super) fn begin_instruction(&mut self, memory: &MemoryMap) {
        self.cycles = 0;
        self.internal_cycles = 0;
        self.code_fetches = CodeFetches::Sequential;
        // DMA and BIOS services can clear the bit too.
        if self.prefetch.is_some() && !memory.prefetch_enabled() {
            self.prefetch = None;
        }
    }

    /// Charges what follows the data accesses of the instruction at `address`, which ran in Thumb
    /// state if `thumb`: its internal cycles, then the opcode fetches. Returns the cycles of the
    /// whole instruction.
    ///
    /// Every instruction gets here, and most run while the prefetch buffer is off, so this handles
    /// the common cases only. It adds up in a local: updating `self.cycles` for each part would make
    /// each update wait for the one before.
    #[inline(always)]
    pub(super) fn end_instruction(&mut self, memory: &MemoryMap, address: u32, thumb: bool) -> u32 {
        if self.code_fetches == CodeFetches::BiosService {
            return self.cycles;
        }
        let (address, width, kind) = self.next_fetch(address, thumb);
        let refill = self.code_fetches == CodeFetches::Refill;
        let last = address.wrapping_add(2 * width.bytes());
        if self.prefetch.is_some()
            || (is_cartridge_rom(address) && memory.prefetch_enabled())
            || (refill && !in_same_rom_block(address, last))
        {
            return self.end_instruction_slow(memory, address, width, kind);
        }
        let cycles =
            self.cycles + self.internal_cycles + memory.access_cycles(address, width, kind);
        if refill {
            // Within a block, sequential fetches cost the same.
            cycles + 2 * memory.access_cycles(last, width, AccessKind::Sequential)
        } else {
            cycles
        }
    }

    /// The general path of [`Self::end_instruction`], for the cases it does not handle itself: the
    /// prefetch buffer runs or is about to, or a refill crosses into another block of cartridge
    /// ROM. It adds the data and internal cycles too, prices one fetch at a time, and starts,
    /// advances, or stops the buffer. The first fetch is at `address`.
    #[inline(never)]
    fn end_instruction_slow(
        &mut self,
        memory: &MemoryMap,
        mut address: u32,
        width: AccessWidth,
        mut kind: AccessKind,
    ) -> u32 {
        let mut cycles = self.cycles + self.internal_cycles;
        self.advance_prefetch(memory, self.internal_cycles);
        let fetches = if self.code_fetches == CodeFetches::Refill {
            3
        } else {
            1
        };
        for _ in 0..fetches {
            cycles += if is_cartridge_rom(address) && memory.prefetch_enabled() {
                self.buffered_fetch_cycles(memory, address, width)
            } else {
                self.prefetch = None;
                memory.access_cycles(address, width, kind)
            };
            address = address.wrapping_add(width.bytes());
            kind = AccessKind::Sequential;
        }
        cycles
    }

    /// The first opcode fetch that follows the instruction at `address`. The kind applies when the
    /// prefetch buffer is off.
    ///
    /// The fetch that runs alongside an instruction was charged to the one before it. The pipeline
    /// is two instructions ahead of the one that executes, so the next fetch is three ahead.
    #[inline(always)]
    fn next_fetch(&self, address: u32, thumb: bool) -> (u32, AccessWidth, AccessKind) {
        let refill = self.code_fetches == CodeFetches::Refill;
        let (address, thumb) = if refill {
            // The state may have changed with the program counter (BX, exception return).
            (self.registers[15], self.is_thumb())
        } else {
            (address.wrapping_add(3 * opcode_size(thumb)), thumb)
        };
        let kind = if refill || self.code_fetches == CodeFetches::NonSequential {
            AccessKind::NonSequential
        } else {
            AccessKind::Sequential
        };
        if thumb {
            (address & !1, AccessWidth::Halfword, kind)
        } else {
            (address & !3, AccessWidth::Word, kind)
        }
    }

    /// Cycles of an opcode fetch from cartridge ROM while the prefetch buffer is on.
    fn buffered_fetch_cycles(
        &mut self,
        memory: &MemoryMap,
        address: u32,
        width: AccessWidth,
    ) -> u32 {
        let halfwords = width.halfwords();
        match &mut self.prefetch {
            Some(buffer) if buffer.address() == address => buffer.take(memory, halfwords),
            _ => {
                let next = address + 2 * u32::from(halfwords);
                self.prefetch = Some(PrefetchBuffer::start(memory, next));
                memory.access_cycles(address, width, AccessKind::NonSequential)
            }
        }
    }

    /// Lets the prefetch buffer read on during a data access of `cycles`, or stops it if the access
    /// needs the cartridge bus.
    #[inline(never)]
    fn interleave_data_with_prefetch(&mut self, memory: &MemoryMap, address: u32, cycles: u32) {
        if is_cartridge_rom(address) {
            let buffer = self.prefetch.take();
            self.cycles += u32::from(buffer.is_some_and(|buffer| buffer.in_last_cycle()));
        } else if matches!(address >> 24, 0x0E | 0x0F) {
            // Save memory. That it stops the buffer without an extra cycle is an assumption.
            self.prefetch = None;
        } else {
            self.advance_prefetch(memory, cycles);
        }
    }

    /// Lets the prefetch buffer read on while the CPU does not use the cartridge bus.
    #[inline(always)]
    fn advance_prefetch(&mut self, memory: &MemoryMap, cycles: u32) {
        if let Some(buffer) = &mut self.prefetch {
            buffer.advance(memory, cycles);
        }
    }

    /// Writes the program counter, aligned for the current state, and refills the pipeline. Every
    /// jump goes through here, except those of BIOS services (`SoftReset`) and exception entry,
    /// whose costs cover the refill.
    pub(super) fn write_pc(&mut self, value: u32) {
        self.registers[15] = value & if self.is_thumb() { !1 } else { !3 };
        self.code_fetches = CodeFetches::Refill;
        self.prefetch = None;
    }

    pub(super) fn read_byte(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        self.charge_read(
            memory,
            address,
            AccessWidth::Byte,
            AccessKind::NonSequential,
        );
        u32::from(memory.read_u8(address))
    }

    /// Reads the aligned word that holds `address`, without rotating it.
    pub(super) fn read_word(&mut self, memory: &MemoryMap, address: u32, kind: AccessKind) -> u32 {
        self.pop_word(memory, address & !3, kind)
    }

    /// Reads a word for `POP`, which does not align SP: save memory returns the byte that SP
    /// addresses. The access is priced at its aligned address, as every other.
    pub(super) fn pop_word(&mut self, memory: &MemoryMap, address: u32, kind: AccessKind) -> u32 {
        self.charge_read(memory, address & !3, AccessWidth::Word, kind);
        memory.read_u32(address)
    }

    pub(super) fn write_byte(&mut self, memory: &mut MemoryMap, address: u32, value: u32) {
        self.charge_data(
            memory,
            address,
            AccessWidth::Byte,
            AccessKind::NonSequential,
        );
        memory.write_u8(address, value as u8);
    }

    pub(super) fn write_halfword(&mut self, memory: &mut MemoryMap, address: u32, value: u32) {
        let address = address & !1;
        self.charge_data(
            memory,
            address,
            AccessWidth::Halfword,
            AccessKind::NonSequential,
        );
        memory.write_u16(address, value as u16);
    }

    pub(super) fn write_word(
        &mut self,
        memory: &mut MemoryMap,
        address: u32,
        value: u32,
        kind: AccessKind,
    ) {
        self.push_word(memory, address & !3, value, kind);
    }

    /// Writes a word for `PUSH`, which does not align SP either ([`Self::pop_word`]).
    pub(super) fn push_word(
        &mut self,
        memory: &mut MemoryMap,
        address: u32,
        value: u32,
        kind: AccessKind,
    ) {
        self.charge_data(memory, address & !3, AccessWidth::Word, kind);
        memory.write_u32(address, value);
    }

    /// Word load; a misaligned address rotates the aligned word right by the byte offset.
    pub(super) fn load_word(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        self.read_word(memory, address, AccessKind::NonSequential)
            .rotate_right((address & 3) * 8)
    }

    /// Halfword load; a misaligned address rotates the aligned halfword right by 8 (ARM7TDMI).
    pub(super) fn load_halfword(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        let aligned = address & !1;
        self.charge_read(
            memory,
            aligned,
            AccessWidth::Halfword,
            AccessKind::NonSequential,
        );
        u32::from(memory.read_u16(aligned)).rotate_right((address & 1) * 8)
    }

    pub(super) fn load_signed_byte(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        self.read_byte(memory, address) as i8 as u32
    }

    /// Signed halfword load; a misaligned address loads the sign-extended byte instead (ARM7TDMI).
    pub(super) fn load_signed_halfword(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        if address & 1 != 0 {
            self.load_signed_byte(memory, address)
        } else {
            self.load_halfword(memory, address) as i16 as u32
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::cpu::*;
    use crate::memory::WAITCNT_ADDR;

    const CODE: u32 = 0x0300_0100;
    const TARGET: u32 = 0x0300_0200;
    const DATA: u32 = 0x0300_1000;

    /// A machine about to run `opcodes` at `code`, which may be in cartridge ROM. The flags are
    /// clear, r1 and SP hold `data`, r7 and LR hold `target`, as does the word at `DATA`, and r2 to
    /// r6 are multipliers that take 1, 2, 3, 4, and (signed) 1 internal cycles.
    #[derive(Clone, Copy)]
    struct Setup<'a> {
        state: ExecutionState,
        waitcnt: u16,
        code: u32,
        opcodes: &'a [u32],
        data: u32,
        target: u32,
    }

    /// Everything in internal work RAM, where every cycle costs 1.
    const ARM: Setup = Setup {
        state: ExecutionState::Arm,
        waitcnt: 0,
        code: CODE,
        opcodes: &[],
        data: DATA,
        target: TARGET,
    };
    const THUMB: Setup = Setup {
        state: ExecutionState::Thumb,
        ..ARM
    };

    impl Setup<'_> {
        fn machine(&self) -> (ThumbCpu, MemoryMap) {
            let mut memory = MemoryMap::new();
            let mut rom = vec![0; 0x6_0000];
            let mut address = self.code;
            let thumb = self.state == ExecutionState::Thumb;
            for &opcode in self.opcodes {
                let bytes = &opcode.to_le_bytes()[..if thumb { 2 } else { 4 }];
                if address >= ROM_BASE {
                    let offset = (address & 0x01FF_FFFF) as usize;
                    rom[offset..offset + bytes.len()].copy_from_slice(bytes);
                } else if thumb {
                    memory.write_u16(address, opcode as u16);
                } else {
                    memory.write_u32(address, opcode);
                }
                address += bytes.len() as u32;
            }
            memory.load_cartridge(&rom);
            memory.write_u16(WAITCNT_ADDR, self.waitcnt);
            memory.write_u32(DATA, self.target);
            let mut cpu = ThumbCpu::boot_hle();
            if thumb {
                cpu.cpsr |= CPSR_THUMB;
            }
            cpu.registers[..9].copy_from_slice(&[
                0,
                self.data,
                0x12,
                0x1234,
                0x12_3456,
                0x1234_5678,
                0xFFFF_FF80,
                self.target,
                0,
            ]);
            cpu.registers[13] = self.data;
            cpu.registers[14] = self.target;
            cpu.registers[15] = self.code;
            (cpu, memory)
        }

        /// Cycles of each of the opcodes, stepped in order.
        fn steps(&self) -> Vec<u32> {
            let (mut cpu, mut memory) = self.machine();
            self.opcodes
                .iter()
                .map(|_| cpu.step_with_cycles(&mut memory).unwrap())
                .collect()
        }

        /// Cycles of all the opcodes together.
        fn total(&self) -> u32 {
            self.steps().iter().sum()
        }

        /// Cycles of `opcode` alone.
        fn step(&self, opcode: u32) -> u32 {
            let opcodes = &[opcode];
            Setup { opcodes, ..*self }.steps()[0]
        }
    }

    /// Steps each case in internal work RAM and compares its cycles with the sum of the expected
    /// sequential, non-sequential, and internal ones.
    fn check(setup: Setup, cases: &[(&str, u32, [u32; 3])]) {
        let wrong: Vec<_> = cases
            .iter()
            .filter_map(|&(name, opcode, sni)| {
                let cycles = setup.step(opcode);
                let expected: u32 = sni.iter().sum();
                (cycles != expected).then(|| format!("{name}: {cycles}, expected {expected}"))
            })
            .collect();
        assert!(wrong.is_empty(), "{:?} {wrong:#?}", setup.state);
    }

    // Expected S, N, and I cycles: ARM7TDMI data sheet, "Instruction Cycle Operations". An empty
    // register list transfers one word, PC.

    #[test]
    fn arm_instructions_take_the_cycles_of_the_arm7tdmi_manual() {
        check(
            ARM,
            &[
                ("MOV r0, #1", 0xE3A0_0001, [1, 0, 0]),
                ("CMP r0, #0", 0xE350_0000, [1, 0, 0]),
                ("ADD r0, r0, r2, LSL r2", 0xE080_0212, [1, 0, 1]),
                ("MOV pc, r7", 0xE1A0_F007, [2, 1, 0]),
                ("MOV pc, r7, LSL r8", 0xE1A0_F817, [2, 1, 1]),
                ("MRS r0, cpsr", 0xE10F_0000, [1, 0, 0]),
                ("MSR cpsr_f, r0", 0xE128_F000, [1, 0, 0]),
                ("B", 0xEA00_0000, [2, 1, 0]),
                ("B to the next instruction", 0xEAFF_FFFF, [2, 1, 0]),
                ("BL", 0xEB00_0000, [2, 1, 0]),
                ("BX r7", 0xE12F_FF17, [2, 1, 0]),
                ("MOVEQ, not taken", 0x03A0_0001, [1, 0, 0]),
                ("BEQ, not taken", 0x0A00_0000, [1, 0, 0]),
                ("LDREQ, not taken", 0x0591_0000, [1, 0, 0]),
                ("LDR r0, [r1]", 0xE591_0000, [1, 1, 1]),
                ("LDRB r0, [r1]", 0xE5D1_0000, [1, 1, 1]),
                ("LDRH r0, [r1]", 0xE1D1_00B0, [1, 1, 1]),
                ("LDRSB r0, [r1]", 0xE1D1_00D0, [1, 1, 1]),
                ("LDRSH r0, [r1]", 0xE1D1_00F0, [1, 1, 1]),
                ("LDR pc, [r1]", 0xE591_F000, [2, 2, 1]),
                ("LDRH pc, [r1]", 0xE1D1_F0B0, [2, 2, 1]),
                ("STR r0, [r1]", 0xE581_0000, [0, 2, 0]),
                ("STRB r0, [r1]", 0xE5C1_0000, [0, 2, 0]),
                ("STRH r0, [r1]", 0xE1C1_00B0, [0, 2, 0]),
                ("LDMIA r1, {r0}", 0xE891_0001, [1, 1, 1]),
                ("LDMIA r1, {r0, r2-r4}", 0xE891_001D, [4, 1, 1]),
                ("LDMIA r1, {pc}", 0xE891_8000, [2, 2, 1]),
                ("LDMIA r1, {r0, pc}", 0xE891_8001, [3, 2, 1]),
                ("LDMIA r1, {}", 0xE891_0000, [2, 2, 1]),
                ("STMIA r1, {r0}", 0xE881_0001, [0, 2, 0]),
                ("STMIA r1, {r0, r2-r4}", 0xE881_001D, [3, 2, 0]),
                ("STMIA r1, {}", 0xE881_0000, [0, 2, 0]),
                ("SWP r0, r2, [r1]", 0xE101_0092, [1, 2, 1]),
                ("SWPB r0, r2, [r1]", 0xE141_0092, [1, 2, 1]),
                ("MUL, m = 1", 0xE000_0290, [1, 0, 1]),
                ("MUL, m = 2", 0xE000_0392, [1, 0, 2]),
                ("MUL, m = 3", 0xE000_0492, [1, 0, 3]),
                ("MUL, m = 4", 0xE000_0592, [1, 0, 4]),
                ("MUL, negative, m = 1", 0xE000_0692, [1, 0, 1]),
                ("MLA, m = 2", 0xE020_4392, [1, 0, 3]),
                ("UMULL, m = 2", 0xE080_7392, [1, 0, 3]),
                ("UMLAL, m = 2", 0xE0A0_7392, [1, 0, 4]),
                ("SMULL, m = 2", 0xE0C0_7392, [1, 0, 3]),
                ("SMLAL, m = 2", 0xE0E0_7392, [1, 0, 4]),
                ("SMULL, negative, m = 1", 0xE0C0_7692, [1, 0, 2]),
                ("UMULL, high bits set, m = 4", 0xE080_7692, [1, 0, 5]),
            ],
        );
    }

    #[test]
    fn thumb_instructions_take_the_cycles_of_the_arm7tdmi_manual() {
        check(
            THUMB,
            &[
                ("MOV r0, #1", 0x2001, [1, 0, 0]),
                ("LSL r0, r2, #1", 0x0050, [1, 0, 0]),
                ("ADD r0, r0, r2", 0x1880, [1, 0, 0]),
                ("ADD r0, pc, #0", 0xA000, [1, 0, 0]),
                ("ADD sp, #4", 0xB001, [1, 0, 0]),
                ("AND r0, r2", 0x4010, [1, 0, 0]),
                ("LSL r0, r2", 0x4090, [1, 0, 1]),
                ("LSR r0, r2", 0x40D0, [1, 0, 1]),
                ("ASR r0, r2", 0x4110, [1, 0, 1]),
                ("ROR r0, r2", 0x41D0, [1, 0, 1]),
                ("MUL r6, r2, m = 1", 0x4356, [1, 0, 1]),
                ("MUL r3, r2, m = 2", 0x4353, [1, 0, 2]),
                ("MUL r5, r2, m = 4", 0x4355, [1, 0, 4]),
                ("ADD r0, r8", 0x4440, [1, 0, 0]),
                ("CMP r0, r8", 0x4540, [1, 0, 0]),
                ("ADD pc, r8", 0x44C7, [2, 1, 0]),
                ("MOV pc, r7", 0x46BF, [2, 1, 0]),
                ("BX r7", 0x4738, [2, 1, 0]),
                ("LDR r0, [pc, #0]", 0x4800, [1, 1, 1]),
                ("LDR r4, [r1, r0]", 0x580C, [1, 1, 1]),
                ("LDRB r4, [r1, r0]", 0x5C0C, [1, 1, 1]),
                ("LDRH r4, [r1, r0]", 0x5A0C, [1, 1, 1]),
                ("LDSB r4, [r1, r0]", 0x560C, [1, 1, 1]),
                ("LDSH r4, [r1, r0]", 0x5E0C, [1, 1, 1]),
                ("STR r4, [r1, r0]", 0x500C, [0, 2, 0]),
                ("STRH r4, [r1, r0]", 0x520C, [0, 2, 0]),
                ("STRB r4, [r1, r0]", 0x540C, [0, 2, 0]),
                ("LDR r0, [r1]", 0x6808, [1, 1, 1]),
                ("STR r0, [r1]", 0x6008, [0, 2, 0]),
                ("LDRB r0, [r1]", 0x7808, [1, 1, 1]),
                ("STRB r0, [r1]", 0x7008, [0, 2, 0]),
                ("LDRH r0, [r1]", 0x8808, [1, 1, 1]),
                ("STRH r0, [r1]", 0x8008, [0, 2, 0]),
                ("LDR r0, [sp]", 0x9800, [1, 1, 1]),
                ("STR r0, [sp]", 0x9000, [0, 2, 0]),
                ("PUSH {r0}", 0xB401, [0, 2, 0]),
                ("PUSH {r0, r2, lr}", 0xB505, [2, 2, 0]),
                ("PUSH {}", 0xB400, [0, 2, 0]),
                ("POP {r0}", 0xBC01, [1, 1, 1]),
                ("POP {r0, r2}", 0xBC05, [2, 1, 1]),
                ("POP {pc}", 0xBD00, [2, 2, 1]),
                ("POP {r0, pc}", 0xBD01, [3, 2, 1]),
                ("POP {}", 0xBC00, [2, 2, 1]),
                ("LDMIA r1!, {r0}", 0xC901, [1, 1, 1]),
                ("LDMIA r1!, {r0, r2, r3}", 0xC90D, [3, 1, 1]),
                ("LDMIA r1!, {}", 0xC900, [2, 2, 1]),
                ("STMIA r1!, {r0}", 0xC101, [0, 2, 0]),
                ("STMIA r1!, {r0, r2, r3}", 0xC10D, [2, 2, 0]),
                ("STMIA r1!, {}", 0xC100, [0, 2, 0]),
                ("BEQ, not taken", 0xD000, [1, 0, 0]),
                ("BNE, taken", 0xD100, [2, 1, 0]),
                ("BNE to the next instruction", 0xD1FF, [2, 1, 0]),
                ("B", 0xE000, [2, 1, 0]),
                ("BL, first half", 0xF000, [1, 0, 0]),
                ("BL, second half", 0xF800, [2, 1, 0]),
            ],
        );
    }

    /// Mapped addresses and mirrors with the cycles of an 8-, 16-, and 32-bit access: GBATEK, "GBA
    /// Memory Map". GBATEK gives no cost for unmapped addresses; Pecten charges them 1 cycle.
    const REGION_COSTS: [(&str, &[u32], [u32; 3]); 8] = [
        ("BIOS", &[0x0000_0000, 0x0000_3FFC], [1, 1, 1]),
        (
            "external work RAM",
            &[0x0200_0000, 0x0204_0000, 0x02FF_FFFC],
            [3, 3, 6],
        ),
        (
            "internal work RAM",
            &[0x0300_4000, 0x0300_C000, 0x03FF_FFF0],
            [1, 1, 1],
        ),
        ("I/O", &[0x0400_0000, 0x0400_0130], [1, 1, 1]),
        (
            "palette RAM",
            &[0x0500_0000, 0x0500_0400, 0x05FF_FFFC],
            [1, 1, 2],
        ),
        (
            "VRAM",
            &[0x0600_0000, 0x0601_7FFC, 0x0601_8000, 0x06FF_FFFC],
            [1, 1, 2],
        ),
        ("OAM", &[0x0700_0000, 0x0700_0400, 0x07FF_FFFC], [1, 1, 1]),
        (
            "unmapped",
            &[
                0x0000_4000,
                0x0100_0000,
                0x0400_0400,
                0x1200_0000,
                0xFFFF_FFFC,
            ],
            [1, 1, 1],
        ),
    ];

    #[test]
    fn single_transfers_cost_what_the_region_and_width_take() {
        // Width, opcode, and the cycles besides the data access: the opcode fetch, and for loads
        // the internal cycle.
        let transfers = [
            ("LDRB", 0, 0xE5D1_0000, 2),
            ("LDRSB", 0, 0xE1D1_00D0, 2),
            ("LDRH", 1, 0xE1D1_00B0, 2),
            ("LDRSH", 1, 0xE1D1_00F0, 2),
            ("LDR", 2, 0xE591_0000, 2),
            ("STRB", 0, 0xE5C1_0000, 1),
            ("STRH", 1, 0xE1C1_00B0, 1),
            ("STR", 2, 0xE581_0000, 1),
        ];
        for (region, addresses, costs) in REGION_COSTS {
            for &address in addresses {
                for (name, width, opcode, other) in transfers {
                    assert_eq!(
                        Setup { data: address, ..ARM }.step(opcode),
                        costs[width] + other,
                        "{name} at {address:#010X} ({region})"
                    );
                }
            }
        }
    }

    #[test]
    fn block_transfers_and_swaps_pay_the_region_for_every_access() {
        // Setup, opcode, width, number of data accesses, and the cycles besides them.
        let transfers = [
            ("LDMIA r1, {r0, r2-r4}", ARM, 0xE891_001D, 2, 4, 2),
            ("STMIA r1, {r0, r2-r4}", ARM, 0xE881_001D, 2, 4, 1),
            ("SWP r0, r2, [r1]", ARM, 0xE101_0092, 2, 2, 2),
            ("SWPB r0, r2, [r1]", ARM, 0xE141_0092, 0, 2, 2),
            ("POP {r0, r2}", THUMB, 0xBC05, 2, 2, 2),
            ("PUSH {r0, r2, lr}", THUMB, 0xB505, 2, 3, 1),
            ("LDMIA r1!, {r0, r2, r3}", THUMB, 0xC90D, 2, 3, 2),
            ("STMIA r1!, {r0, r2, r3}", THUMB, 0xC10D, 2, 3, 1),
        ];
        for (region, addresses, costs) in REGION_COSTS {
            // The base leaves room on both sides, so that a transfer stays in the region.
            for base in addresses.iter().take(2).map(|address| address + 0x10) {
                for (name, setup, opcode, width, count, other) in transfers {
                    assert_eq!(
                        Setup { data: base, ..setup }.step(opcode),
                        count * costs[width] + other,
                        "{name} at {base:#010X} ({region})"
                    );
                }
            }
        }
    }

    #[test]
    fn a_branch_refills_the_pipeline_at_the_cost_of_the_target() {
        for (region, addresses, [_, halfword, word]) in REGION_COSTS {
            for &target in addresses.iter().take(2) {
                // Three fetches at the target in the target's state: 2S + 1N, and outside the
                // cartridge both kinds cost the same.
                for (setup, bx) in [(ARM, 0xE12F_FF17), (THUMB, 0x4738)] {
                    let state = setup.state;
                    assert_eq!(
                        Setup { target, ..setup }.step(bx),
                        3 * word,
                        "{state:?} BX to ARM code at {target:#010X} ({region})"
                    );
                    let target = target | 1;
                    assert_eq!(
                        Setup { target, ..setup }.step(bx),
                        3 * halfword,
                        "{state:?} BX to Thumb code at {target:#010X} ({region})"
                    );
                }
            }
        }
    }

    #[test]
    fn code_pays_for_its_own_fetches_where_it_runs() {
        const EWRAM_DATA: u32 = 0x0200_1000;
        // Cycles of one ARM fetch (32-bit) and one Thumb fetch (16-bit).
        for (code, arm, thumb) in [
            (0x0200_0100, 6, 3),
            (0x0204_0100, 6, 3),
            (0x0300_0100, 1, 1),
            (0x0500_0100, 2, 1),
            (0x0600_0100, 2, 1),
            (0x0601_8100, 2, 1),
            (0x0700_0100, 1, 1),
        ] {
            let arm_step = |opcode, data| Setup { code, data, ..ARM }.step(opcode);
            let thumb_step = |opcode, data| Setup { code, data, ..THUMB }.step(opcode);
            assert_eq!(arm_step(0xE3A0_0001, 0), arm, "MOV at {code:#010X}");
            assert_eq!(thumb_step(0x2001, 0), thumb, "Thumb MOV at {code:#010X}");
            // Data: 1 cycle in internal work RAM, 6 in external work RAM. Loads add 1 internal.
            assert_eq!(arm_step(0xE591_0000, DATA), arm + 2, "LDR at {code:#010X}");
            assert_eq!(
                thumb_step(0x6808, DATA),
                thumb + 2,
                "Thumb LDR at {code:#010X}"
            );
            assert_eq!(
                arm_step(0xE581_0000, EWRAM_DATA),
                arm + 6,
                "STR at {code:#010X}"
            );
            assert_eq!(
                thumb_step(0x6008, EWRAM_DATA),
                thumb + 6,
                "Thumb STR at {code:#010X}"
            );
            // All three fetches of the jump are in internal work RAM.
            assert_eq!(arm_step(0xE12F_FF17, 0), 3, "BX at {code:#010X}");
        }
    }

    /// Cycles of one instruction in internal work RAM that accesses `data`.
    fn data_step(waitcnt: u16, opcode: u32, data: u32) -> u32 {
        Setup { waitcnt, data, ..ARM }.step(opcode)
    }

    const NOP: u32 = 0xE1A0_0000; // MOV r0, r0
    const THUMB_NOP: u32 = 0x46C0; // MOV r8, r8

    /// GBATEK, "GBA System Control": wait states of the first access for each 2-bit setting.
    const FIRST_WAITS: [u32; 4] = [4, 3, 2, 8];
    /// Windows with the position of their 3-bit field and the wait states of the second access.
    const ROM_WINDOWS: [(u32, u32, [u32; 2]); 3] = [
        (0x0800_0000, 2, [2, 1]),
        (0x0A00_0000, 5, [4, 1]),
        (0x0C00_0000, 8, [8, 1]),
    ];

    #[test]
    fn each_rom_window_follows_its_own_waitcnt_setting() {
        for (window, shift, second_waits) in ROM_WINDOWS {
            for first in 0..4 {
                for second in 0..2 {
                    let field = (first | second << 2) << shift;
                    let n = 1 + FIRST_WAITS[first as usize];
                    let s = 1 + second_waits[second as usize];
                    // The other bits, except the read-only one, must not matter.
                    for waitcnt in [field, field | (!(7 << shift) & 0x7FFF)] {
                        for data in [window + 0x100, window + 0x0100_0100] {
                            let context = format!("{data:#010X}, WAITCNT {waitcnt:#06X}");
                            let step = |opcode| data_step(waitcnt as u16, opcode, data);
                            assert_eq!(step(0xE5D1_0000), 2 + n, "LDRB {context}");
                            assert_eq!(step(0xE1D1_00B0), 2 + n, "LDRH {context}");
                            assert_eq!(step(0xE591_0000), 2 + n + s, "LDR {context}");
                            assert_eq!(step(0xE1C1_00B0), 1 + n, "STRH {context}");
                            assert_eq!(step(0xE581_0000), 1 + n + s, "STR {context}");
                            // LDMIA r1, {r0, r2-r4}: 8 halfwords in one burst.
                            assert_eq!(step(0xE891_001D), 2 + n + 7 * s, "LDM {context}");
                            // SWP r0, r2, [r1]: two bursts.
                            assert_eq!(step(0xE101_0092), 2 + 2 * (n + s), "SWP {context}");

                            // Fetches: BX to ARM and to Thumb code in the window, where the
                            // burst is 6 and 3 halfwords long.
                            let bx = |target| {
                                let waitcnt = waitcnt as u16;
                                Setup { waitcnt, target, ..ARM }.step(0xE12F_FF17)
                            };
                            assert_eq!(bx(data), n + 5 * s, "BX to ARM {context}");
                            assert_eq!(bx(data | 1), n + 2 * s, "BX to Thumb {context}");
                        }
                    }
                }
            }
        }
    }

    /// GBATEK gives a cost for byte accesses only. That a wide access takes the same is an
    /// assumption: the 8-bit bus transfers one byte whatever the width.
    #[test]
    fn save_memory_follows_its_waitcnt_setting() {
        for (setting, waits) in (0u16..).zip(FIRST_WAITS) {
            for waitcnt in [setting, setting | 0x7FFC] {
                for data in [0x0E00_0000, 0x0E00_0100, 0x0F00_0100] {
                    let step = |opcode| data_step(waitcnt, opcode, data);
                    let context = format!("{data:#010X}, WAITCNT {waitcnt:#06X}");
                    for load in [0xE5D1_0000, 0xE1D1_00B0, 0xE591_0000] {
                        assert_eq!(step(load), 2 + 1 + waits, "{load:#010X} {context}");
                    }
                    for store in [0xE5C1_0000, 0xE1C1_00B0, 0xE581_0000] {
                        assert_eq!(step(store), 1 + 1 + waits, "{store:#010X} {context}");
                    }
                    // A block transfer has no cheaper sequential accesses.
                    assert_eq!(step(0xE891_001D), 2 + 4 * (1 + waits), "LDM {context}");
                }
            }
        }
    }

    /// Steps `opcode` in the first ROM window with branch targets there too, and data in internal
    /// work RAM. Cases give the number of sequential and of non-sequential fetches, then the cycles
    /// of the data accesses and internal cycles together.
    fn check_in_rom(setup: Setup, cases: &[(&str, u32, [u32; 2], u32)]) {
        let state = setup.state;
        // WAITCNT with the cycles of a first and a second halfword (GBATEK).
        for (waitcnt, n, s) in [(0x0000, 5, 3), (0x0010, 5, 2), (0x0018, 3, 2), (0x000C, 9, 3)] {
            let (n, s) = match state {
                ExecutionState::Arm => (n + s, 2 * s),
                ExecutionState::Thumb => (n, s),
            };
            // BX stays in the same state.
            let thumb_bit = u32::from(state == ExecutionState::Thumb);
            let setup = Setup {
                waitcnt,
                code: 0x0800_0100,
                target: 0x0800_0200 | thumb_bit,
                ..setup
            };
            for &(name, opcode, [sequential, non_sequential], other) in cases {
                assert_eq!(
                    setup.step(opcode),
                    sequential * s + non_sequential * n + other,
                    "{state:?} {name}, WAITCNT {waitcnt:#06X}"
                );
            }
        }
    }

    // Expected fetches: ARM7TDMI data sheet, "Instruction Cycle Operations", with the fetch after
    // a data access or internal cycle non-sequential (GBATEK, "Prefetch Disable Bug").

    #[test]
    fn arm_code_in_rom_breaks_its_burst_after_data_and_internal_cycles() {
        check_in_rom(
            ARM,
            &[
                ("MOV r0, #1", 0xE3A0_0001, [1, 0], 0),
                ("LDREQ, not taken", 0x0591_0000, [1, 0], 0),
                ("ADD r0, r0, r2, LSL r2", 0xE080_0212, [0, 1], 1),
                ("MUL, m = 2", 0xE000_0392, [0, 1], 2),
                ("MLA, m = 2", 0xE020_4392, [0, 1], 3),
                ("UMULL, m = 2", 0xE080_7392, [0, 1], 3),
                ("SMLAL, m = 2", 0xE0E0_7392, [0, 1], 4),
                ("LDR", 0xE591_0000, [0, 1], 2),
                ("LDRB", 0xE5D1_0000, [0, 1], 2),
                ("LDRH", 0xE1D1_00B0, [0, 1], 2),
                ("LDRSB", 0xE1D1_00D0, [0, 1], 2),
                ("STR", 0xE581_0000, [0, 1], 1),
                ("STRB", 0xE5C1_0000, [0, 1], 1),
                ("STRH", 0xE1C1_00B0, [0, 1], 1),
                ("LDMIA r1, {r0, r2-r4}", 0xE891_001D, [0, 1], 5),
                ("STMIA r1, {r0, r2-r4}", 0xE881_001D, [0, 1], 4),
                ("SWP", 0xE101_0092, [0, 1], 3),
                ("SWPB", 0xE141_0092, [0, 1], 3),
                ("B", 0xEA00_0000, [2, 1], 0),
                ("BL", 0xEB00_0000, [2, 1], 0),
                ("BX r7", 0xE12F_FF17, [2, 1], 0),
                ("MOV pc, r7", 0xE1A0_F007, [2, 1], 0),
                ("MOV pc, r7, LSL r8", 0xE1A0_F817, [2, 1], 1),
                ("LDR pc, [r1]", 0xE591_F000, [2, 1], 2),
                ("LDMIA r1, {pc}", 0xE891_8000, [2, 1], 2),
            ],
        );
    }

    #[test]
    fn thumb_code_in_rom_breaks_its_burst_after_data_and_internal_cycles() {
        check_in_rom(
            THUMB,
            &[
                ("MOV r0, #1", 0x2001, [1, 0], 0),
                ("LSL r0, r2, #1", 0x0050, [1, 0], 0),
                ("BEQ, not taken", 0xD000, [1, 0], 0),
                ("BL, first half", 0xF000, [1, 0], 0),
                ("LSL r0, r2", 0x4090, [0, 1], 1),
                ("MUL r3, r2, m = 2", 0x4353, [0, 1], 2),
                ("LDR r0, [r1]", 0x6808, [0, 1], 2),
                ("LDRB r0, [r1]", 0x7808, [0, 1], 2),
                ("LDRH r0, [r1]", 0x8808, [0, 1], 2),
                ("LDSH r4, [r1, r0]", 0x5E0C, [0, 1], 2),
                ("LDR r0, [sp]", 0x9800, [0, 1], 2),
                ("STR r0, [r1]", 0x6008, [0, 1], 1),
                ("STRB r0, [r1]", 0x7008, [0, 1], 1),
                ("STRH r0, [r1]", 0x8008, [0, 1], 1),
                ("PUSH {r0, r2, lr}", 0xB505, [0, 1], 3),
                ("POP {r0, r2}", 0xBC05, [0, 1], 3),
                ("LDMIA r1!, {r0, r2, r3}", 0xC90D, [0, 1], 4),
                ("STMIA r1!, {r0, r2, r3}", 0xC10D, [0, 1], 3),
                ("BNE, taken", 0xD100, [2, 1], 0),
                ("B", 0xE000, [2, 1], 0),
                ("BL, second half", 0xF800, [2, 1], 0),
                ("BX r7", 0x4738, [2, 1], 0),
                ("MOV pc, r7", 0x46BF, [2, 1], 0),
                ("POP {pc}", 0xBD00, [2, 1], 2),
            ],
        );
    }

    #[test]
    fn data_in_rom_costs_a_burst_of_its_own() {
        // At reset a halfword takes 5 cycles, or 3 in a burst. Data, internal cycle, next fetch.
        let (code, data) = (0x0800_0100, 0x0800_0300);
        let arm = |opcode| Setup { code, data, ..ARM }.step(opcode);
        assert_eq!(arm(0xE1D1_00B0), 5 + 1 + 8, "LDRH");
        assert_eq!(arm(0xE591_0000), 8 + 1 + 8, "LDR");
        assert_eq!(arm(0xE891_001D), 8 + 3 * 6 + 1 + 8, "LDM of 4");
        let literal = Setup { code, ..THUMB }.step(0x4800);
        assert_eq!(literal, 8 + 1 + 5, "LDR r0, [pc, #0]");
    }

    /// GBATEK, "GBA System Control": the first access of each 128 KiB block is non-sequential.
    /// The cost at reset: 5 and 3 cycles in the first window, 5 and 5 in the second, 5 and 9 in
    /// the third, where the exception is faster.
    #[test]
    fn a_fetch_that_starts_a_128k_block_is_non_sequential() {
        for (window, n, s) in [
            (0x0800_0000, 5, 3),
            (0x0A00_0000, 5, 5),
            (0x0C00_0000, 5, 9),
        ] {
            for block in [window + 0x2_0000, window + 0x4_0000] {
                // The pipeline holds two opcodes, so the fetch after an instruction is the one
                // 6 bytes ahead in Thumb state: the second instruction meets the block.
                let thumb = Setup {
                    code: block - 8,
                    opcodes: &[THUMB_NOP; 6],
                    ..THUMB
                };
                assert_eq!(thumb.steps(), [s, n, s, s, s, s], "Thumb before {block:#010X}");
                // It is 12 bytes ahead in ARM state, so the second one does too.
                let arm = Setup {
                    code: block - 16,
                    opcodes: &[NOP; 6],
                    ..ARM
                };
                let (n, s) = (n + s, 2 * s);
                assert_eq!(arm.steps(), [s, n, s, s, s, s], "ARM before {block:#010X}");
            }
        }
    }

    /// Code addresses with `WAITCNT` and the cycles of an N and an S fetch, for a halfword and for a
    /// word. In the cartridge a word is two halfwords: N + S, then S + S.
    const FETCH_COSTS: [(u32, u16, [u32; 2], [u32; 2]); 6] = [
        (CODE, 0x0000, [1, 1], [1, 1]),
        (0x0200_0100, 0x0000, [3, 3], [6, 6]),
        (0x0800_0100, 0x0000, [5, 3], [8, 6]),
        (0x0800_0100, 0x0014, [4, 2], [6, 4]),
        (0x0A00_0100, 0x0000, [5, 5], [10, 10]),
        (0x0C00_0100, 0x0000, [5, 9], [14, 18]),
    ];

    /// The bus sees the same accesses in the same order whichever instruction pays for a fetch, so
    /// a sequence takes the sum of them: one fetch per instruction and two more per jump
    /// (ARM7TDMI data sheet, "Instruction Cycle Operations"), at the costs GBATEK gives.
    #[test]
    fn a_sequence_takes_the_sum_of_its_bus_accesses() {
        // All data is in internal work RAM. The fetch after an instruction marked N is
        // non-sequential, as is the first of the three after a jump: 8 N and 4 S for 12 fetches.
        let arm = &[
            0xE3A0_0001, // MOV r0, #1
            0xE591_0000, // N: LDR r0, [r1]           1 access, 1 internal cycle
            0xE080_0212, // N: ADD r0, r0, r2, LSL r2 1 internal cycle
            0xE000_0392, // N: MUL r0, r2, r3         2 internal cycles
            0xE581_0000, // N: STR r0, [r1]           1 access
            0xEAFF_FFFF, // B to the next instruction
            0xE101_0092, // N: SWP r0, r2, [r1]       2 accesses, 1 internal cycle
            0xE891_001D, // N: LDMIA r1, {r0, r2-r4}  4 accesses, 1 internal cycle
            0xE881_001D, // N: STMIA r1, {r0, r2-r4}  4 accesses
            NOP,
        ];
        let arm_data_and_internal = 12 + 6;
        // 10 N and 7 S for 17 fetches.
        let thumb = &[
            0x2001, // MOV r0, #1
            0x6808, // N: LDR r0, [r1]             1 access, 1 internal cycle
            0x4090, // N: LSL r0, r2               1 internal cycle
            0x4353, // N: MUL r3, r2               2 internal cycles
            0x6008, // N: STR r0, [r1]             1 access
            0xE7FF, // B to the next instruction
            0xF000, // BL to the next instruction, first half
            0xF800, // second half, which jumps
            0xBC05, // N: POP {r0, r2}             2 accesses, 1 internal cycle
            0xB505, // N: PUSH {r0, r2, lr}        3 accesses
            0xC90D, // N: LDMIA r1!, {r0, r2, r3}  3 accesses, 1 internal cycle
            0xC10D, // N: STMIA r1!, {r0, r2, r3}  3 accesses
            THUMB_NOP,
        ];
        let thumb_data_and_internal = 13 + 6;
        for (code, waitcnt, [n, s], [word_n, word_s]) in FETCH_COSTS {
            let setup = |opcodes, state| Setup { code, waitcnt, opcodes, state, ..ARM };
            assert_eq!(
                setup(arm, ExecutionState::Arm).total(),
                8 * word_n + 4 * word_s + arm_data_and_internal,
                "ARM at {code:#010X}, WAITCNT {waitcnt:#06X}"
            );
            assert_eq!(
                setup(thumb, ExecutionState::Thumb).total(),
                10 * n + 7 * s + thumb_data_and_internal,
                "Thumb at {code:#010X}, WAITCNT {waitcnt:#06X}"
            );
        }
    }

    /// As above, for a load into PC: its data access, its internal cycle, and N + S + S at the
    /// target, which is the next instruction. The NOP there adds an S.
    #[test]
    fn a_sequence_with_a_load_into_pc_takes_the_sum_of_its_bus_accesses() {
        for (code, waitcnt, [n, s], [word_n, word_s]) in FETCH_COSTS {
            let arm = Setup {
                code,
                waitcnt,
                opcodes: &[0xE591_F000, NOP], // LDR pc, [r1]
                target: code + 4,
                ..ARM
            };
            assert_eq!(
                arm.total(),
                2 + word_n + 3 * word_s,
                "ARM at {code:#010X}, WAITCNT {waitcnt:#06X}"
            );
            let thumb = Setup {
                opcodes: &[0xBD00, THUMB_NOP], // POP {pc}
                target: code + 2,
                state: ExecutionState::Thumb,
                ..arm
            };
            assert_eq!(
                thumb.total(),
                2 + n + 3 * s,
                "Thumb at {code:#010X}, WAITCNT {waitcnt:#06X}"
            );
        }
    }

    /// As above, for a `BX` into Thumb state and one back: each pays for its target in the state
    /// of the target.
    #[test]
    fn a_sequence_that_changes_state_takes_the_sum_of_its_bus_accesses() {
        for (code, waitcnt, [n, s], [word_n, word_s]) in FETCH_COSTS {
            let setup = Setup {
                code,
                waitcnt,
                opcodes: &[
                    0xE28F_7001, // ADD r7, pc, #1  S word
                    0xE12F_FF17, // BX r7           N + S + S halfwords
                    0x0000_4778, // BX pc (Thumb)   N + S + S words; the upper half never runs
                    NOP,         //                 S word
                ],
                ..ARM
            };
            let (mut cpu, mut memory) = setup.machine();
            let mut states = Vec::new();
            let mut total = 0;
            for _ in setup.opcodes {
                states.push(cpu.is_thumb());
                total += cpu.step_with_cycles(&mut memory).unwrap();
            }
            assert_eq!(states, [false, false, true, false]);
            assert_eq!(cpu.registers[15], code + 16);
            assert_eq!(
                total,
                (n + 2 * s) + (word_n + 4 * word_s),
                "at {code:#010X}, WAITCNT {waitcnt:#06X}"
            );
        }
    }

    /// As above, for a jump to work RAM and one back: each pays the costs of its target's region.
    #[test]
    fn a_sequence_across_regions_takes_the_sum_of_its_bus_accesses() {
        // Target, and the cycles of a halfword and a word there, where N and S cost the same.
        for (target, target_halfword, target_word) in [(TARGET, 1, 1), (0x0200_0200, 3, 6)] {
            for (code, waitcnt, [n, s], [word_n, word_s]) in FETCH_COSTS {
                let total = |setup: Setup, jump_back: u32| {
                    let (mut cpu, mut memory) = setup.machine();
                    memory.write_u32(target, jump_back);
                    // Three instructions at `code` and the jump back.
                    let total: u32 = (0..4)
                        .map(|_| cpu.step_with_cycles(&mut memory).unwrap())
                        .sum();
                    let size = if cpu.is_thumb() { 2 } else { 4 };
                    assert_eq!(cpu.registers[15], code + 3 * size);
                    total
                };
                let arm = Setup {
                    code,
                    waitcnt,
                    target,
                    opcodes: &[0xE1A0_E00F, 0xE12F_FF17, NOP], // MOV lr, pc; BX r7; NOP
                    ..ARM
                };
                // S, three at the target, N + S + S back at the NOP, S.
                assert_eq!(
                    total(arm, 0xE12F_FF1E), // BX lr
                    3 * target_word + word_n + 4 * word_s,
                    "ARM at {code:#010X} to {target:#010X}, WAITCNT {waitcnt:#06X}"
                );
                let thumb = Setup {
                    opcodes: &[0x467E, 0x46BF, THUMB_NOP], // MOV r6, pc; MOV pc, r7; NOP
                    state: ExecutionState::Thumb,
                    ..arm
                };
                assert_eq!(
                    total(thumb, 0x46B7), // MOV pc, r6
                    3 * target_halfword + n + 4 * s,
                    "Thumb at {code:#010X} to {target:#010X}, WAITCNT {waitcnt:#06X}"
                );
            }
        }
    }

    /// An interrupt between two NOPs in the first ROM window at reset (GBATEK: 5 and 3 cycles for
    /// an N and an S halfword, 8 and 6 for a word). The BIOS, the stack, and the handler are in
    /// memory that takes 1 cycle per access. Accesses: ARM7TDMI data sheet, "Instruction Cycle
    /// Operations", with every jump as N + S + S at its target.
    #[test]
    fn an_interrupt_in_cartridge_code_takes_the_sum_of_its_bus_accesses() {
        let dispatch_and_handle = [
            3,         // B to the dispatcher
            6 + 1,     // STMFD sp!, {r0-r3, r12, lr}: 6 accesses, a fetch
            1,         // MOV r0, #0x04000000
            1,         // ADD lr, pc, #0
            1 + 1 + 3, // LDR pc, [r0, #-4]: an access, an internal cycle, a jump
            3,         // BX lr, the whole handler
            6 + 1 + 1, // LDMFD sp!, {r0-r3, r12, lr}: 6 accesses, an internal cycle, a fetch
        ];
        // With the prefetch bit the first fetch is N, since it finds the buffer stopped. The entry
        // empties the buffer, so the return pays for N + S + S either way.
        for (setup, waitcnt, nop, s, n, first) in [
            (ARM, 0, NOP, 6, 8, 6),
            (THUMB, 0, THUMB_NOP, 3, 5, 3),
            (ARM, PREFETCH, NOP, 6, 8, 8),
            (THUMB, PREFETCH, THUMB_NOP, 3, 5, 5),
        ] {
            let setup = Setup {
                code: 0x0800_0100,
                waitcnt,
                opcodes: &[nop, nop],
                ..setup
            };
            let (mut cpu, mut memory) = setup.machine();
            memory.write_u32(TARGET, 0xE12F_FF1E); // the handler: BX lr
            memory.write_u32(0x0300_7FFC, TARGET);
            memory.write_u16(crate::memory::IE_ADDR, 1 << 3);
            memory.write_u8(IME_ADDR, 1);
            // The interrupted instruction pays for the fetch after it, which the entry discards.
            let mut cycles = vec![cpu.step_with_cycles(&mut memory).unwrap()];
            memory.io[0x202] = 1 << 3; // timer 0 request
            cycles.push(cpu.step_with_cycles(&mut memory).unwrap());
            assert_eq!(cpu.registers[15], IRQ_VECTOR);
            memory.io[0x202] = 0; // a real handler would acknowledge it
            // The dispatcher and the handler, SUBS pc, lr, #4, and the second NOP.
            for _ in 0..dispatch_and_handle.len() + 2 {
                cycles.push(cpu.step_with_cycles(&mut memory).unwrap());
            }

            let mut expected = vec![first, 3]; // the first NOP, the entry
            expected.extend(dispatch_and_handle);
            expected.extend([n + s + s, s]); // the return to the cartridge, the second NOP
            assert_eq!(cycles, expected, "{:?}", setup.state);
            // 31 cycles do not depend on the cartridge: the entry, the dispatcher, the handler.
            assert_eq!(cycles.iter().sum::<u32>(), 31 + first + n + 3 * s, "{:?}", setup.state);
        }
    }

    /// The fetch after a data access and the one that starts a block are both non-sequential. One
    /// that is both costs no more. At reset: 5 and 3 cycles for a halfword, 8 and 6 for a word.
    #[test]
    fn a_fetch_after_data_at_a_128k_block_is_not_charged_twice() {
        const BLOCK: u32 = 0x0802_0000;
        const STRH: u32 = 0x8008; // STRH r0, [r1]
        const LDR: u32 = 0xE591_0000; // LDR r0, [r1]
        let thumb = |code| {
            let opcodes = &[STRH, THUMB_NOP, THUMB_NOP];
            Setup { code, opcodes, ..THUMB }.steps()
        };
        // The store, then the fetch 6 bytes ahead; the NOPs fetch the halfwords after that.
        assert_eq!(thumb(0x0800_0100), [1 + 5, 3, 3]);
        assert_eq!(thumb(BLOCK - 4), [1 + 5, 3, 3]);
        assert_eq!(thumb(BLOCK - 6), [1 + 5, 3, 3]);
        assert_eq!(thumb(BLOCK - 8), [1 + 5, 5, 3]);

        let arm = |code| {
            let opcodes = &[LDR, NOP, NOP];
            Setup { code, opcodes, ..ARM }.steps()
        };
        // The load and its internal cycle, then the fetch 12 bytes ahead.
        assert_eq!(arm(0x0800_0100), [2 + 8, 6, 6]);
        assert_eq!(arm(BLOCK - 8), [2 + 8, 6, 6]);
        assert_eq!(arm(BLOCK - 12), [2 + 8, 6, 6]);
        assert_eq!(arm(BLOCK - 16), [2 + 8, 8, 6]);
    }

    #[test]
    fn a_branch_near_a_128k_block_pays_for_the_block() {
        const BLOCK: u32 = 0x0802_0000;
        const BX: u32 = 0xE12F_FF17;
        let bx = |target| Setup { target, ..ARM }.step(BX);
        assert_eq!(bx(BLOCK), 8 + 6 + 6);
        assert_eq!(bx(BLOCK - 4), 8 + 8 + 6);
        assert_eq!(bx(BLOCK - 8), 8 + 6 + 8);
        assert_eq!(bx(BLOCK - 12), 8 + 6 + 6);
        assert_eq!(bx(BLOCK | 1), 5 + 3 + 3);
        assert_eq!(bx((BLOCK - 2) | 1), 5 + 5 + 3);
        assert_eq!(bx((BLOCK - 4) | 1), 5 + 3 + 5);
        // The fetch that the branch throws away starts the block. It belongs to the instruction
        // before the branch.
        let discarded = Setup {
            code: BLOCK - 12,
            opcodes: &[NOP, BX],
            target: 0x0800_0200,
            ..ARM
        };
        assert_eq!(discarded.steps(), [8, 8 + 6 + 6]);
    }

    #[test]
    fn a_block_transfer_restarts_its_burst_at_a_128k_block() {
        const BLOCK: u32 = 0x0802_0000;
        let ldm = |data| data_step(0, 0xE891_001D, data); // LDMIA r1, {r0, r2-r4}
        assert_eq!(ldm(BLOCK - 16), 2 + 8 + 6 + 6 + 6);
        assert_eq!(ldm(BLOCK - 12), 2 + 8 + 6 + 6 + 8);
        assert_eq!(ldm(BLOCK - 8), 2 + 8 + 6 + 8 + 6);
        assert_eq!(ldm(BLOCK), 2 + 8 + 6 + 6 + 6);
        // A word starts the block with its first halfword only.
        assert_eq!(data_step(0, 0xE591_0000, BLOCK), 2 + 8);
        assert_eq!(data_step(0, 0xE591_0000, BLOCK - 4), 2 + 8);
        // POP {r0, r2} with a misaligned SP pays for the aligned words.
        let pop = |data| Setup { data, ..THUMB }.step(0xBC05);
        assert_eq!(pop(BLOCK - 3), 2 + 8 + 8);
        assert_eq!(pop(BLOCK - 7), 2 + 8 + 6);
    }

    /// Third window, where `WAITCNT` can make a first access faster (5, 4, or 3 cycles) than a
    /// second one (9).
    #[test]
    fn a_fetch_after_data_can_be_faster_than_the_burst_it_ends() {
        const BLOCK: u32 = 0x0C02_0000;
        for (waitcnt, n) in [(0x0000, 5), (0x0100, 4), (0x0200, 3)] {
            // Data access and internal cycle of STRH r0, [r1] and LDRH r0, [r1].
            for (opcode, other) in [(0x8008, 1), (0x8808, 2)] {
                let steps = |code| {
                    let opcodes = &[THUMB_NOP, opcode, THUMB_NOP];
                    Setup { waitcnt, code, opcodes, ..THUMB }.steps()
                };
                // Each step fetches 6 bytes ahead. The one at the start of the block is fast too.
                assert_eq!(steps(BLOCK - 0x100), [9, other + n, 9]);
                assert_eq!(steps(BLOCK - 6), [n, other + n, 9]);
                assert_eq!(steps(BLOCK - 8), [9, other + n, 9]);
                assert_eq!(steps(BLOCK - 10), [9, other + n, n]);
            }
        }
    }

    /// Cycles of the data access of `LDRH r0, [r1]` in the first ROM window: 5 at reset.
    fn rom_halfword(memory: &mut MemoryMap) -> u32 {
        memory.write_u32(CODE, 0xE1D1_00B0);
        let mut cpu = ThumbCpu::boot_hle();
        cpu.registers[1] = 0x0800_0100;
        cpu.registers[15] = CODE;
        cpu.step_with_cycles(memory).unwrap() - 2
    }

    #[test]
    fn a_waitcnt_write_applies_from_the_next_access() {
        for (name, store, value, address, expected) in [
            ("STRB", 0xE5C1_0000, 0x0C, WAITCNT_ADDR, 9),
            ("STRH", 0xE1C1_00B0, 0x0C, WAITCNT_ADDR, 9),
            ("STR", 0xE581_0000, 0x0C, WAITCNT_ADDR, 9),
            ("STRB to the high byte", 0xE5C1_0000, 0x0C, WAITCNT_ADDR + 1, 5),
        ] {
            let setup = Setup {
                opcodes: &[store],
                data: address,
                ..ARM
            };
            let (mut cpu, mut memory) = setup.machine();
            cpu.registers[0] = value;
            cpu.step(&mut memory).unwrap();
            assert_eq!(rom_halfword(&mut memory), expected, "{name}");
        }
        // The high byte alone selects the third window's timing: 8 wait states.
        let mut memory = MemoryMap::new();
        memory.write_u8(WAITCNT_ADDR + 1, 0x03);
        memory.write_u32(CODE, 0xE1D1_00B0);
        let mut cpu = ThumbCpu::boot_hle();
        cpu.registers[1] = 0x0C00_0100;
        cpu.registers[15] = CODE;
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 2 + 9);
    }

    #[test]
    fn rom_code_that_writes_waitcnt_speeds_up_after_the_store() {
        let setup = Setup {
            code: 0x0800_0100,
            opcodes: &[0x8008, THUMB_NOP], // STRH r0, [r1]; NOP
            data: WAITCNT_ADDR,
            ..THUMB
        };
        let (mut cpu, mut memory) = setup.machine();
        cpu.registers[0] = 0x0014; // 4 and 2 cycles
        let mut step = || cpu.step_with_cycles(&mut memory).unwrap();
        // The store, then a non-sequential fetch at 4, already with the new setting.
        assert_eq!(step(), 1 + 4);
        assert_eq!(step(), 2);
        assert_eq!(memory.read_u16(WAITCNT_ADDR), 0x0014);
    }

    #[test]
    fn dma_to_waitcnt_applies_to_the_next_instruction() {
        let mut memory = MemoryMap::new();
        memory.write_u16(DATA, 0x000C);
        start_dma3(&mut memory, DATA, WAITCNT_ADDR);
        ThumbCpu::boot_hle().step(&mut memory).unwrap(); // the transfer
        assert_eq!(memory.read_u16(WAITCNT_ADDR), 0x000C);
        assert_eq!(rom_halfword(&mut memory), 9);
    }

    #[test]
    fn bios_register_reset_restores_the_reset_timing() {
        // RegisterRamReset with the flag for other registers, then with the one for sound.
        for (flags, expected) in [(0x80, 5), (0x40, 9)] {
            let (mut cpu, mut memory) = Setup { waitcnt: 0x000C, ..ARM }.machine();
            assert_eq!(rom_halfword(&mut memory), 9);
            memory.write_u32(CODE, 0xEF01_0000);
            cpu.registers[0] = flags;
            cpu.step(&mut memory).unwrap();
            assert_eq!(rom_halfword(&mut memory), expected, "flags {flags:#04X}");
        }
    }

    #[test]
    fn the_prefetch_enable_bit_reads_back() {
        for setting in [0x0000, 0x0014] {
            let mut memory = MemoryMap::new();
            memory.write_u16(WAITCNT_ADDR, setting | 0x4000);
            assert_eq!(memory.read_u16(WAITCNT_ADDR), setting | 0x4000);
        }
    }

    // The prefetch buffer: GBATEK, "GBA GamePak Prefetch", and the rules listed in
    // `doc/rust-core/memory-map.md`. Each test names its rule and derives the cycles from it. The
    // CPU starts with the buffer stopped, so the first instruction pays for a non-sequential fetch.

    /// Prefetch on; the first window at reset: 5 cycles for an N halfword and 3 for an S one.
    const PREFETCH: u16 = 0x4000;
    const ROM_CODE: u32 = 0x0800_0100;
    const THUMB_ROM: Setup = Setup {
        waitcnt: PREFETCH,
        code: ROM_CODE,
        ..THUMB
    };
    const ARM_ROM: Setup = Setup {
        waitcnt: PREFETCH,
        code: ROM_CODE,
        ..ARM
    };

    #[test]
    fn an_opcode_in_the_buffer_takes_one_cycle_while_the_buffer_reads_on() {
        let thumb = Setup {
            opcodes: &[
                THUMB_NOP, // 5, and the buffer starts
                0x4355,    // MUL r5, r2: 4 internal. A halfword arrives after 3, the next has 2 left.
                THUMB_NOP, // the fetch of the MUL took 1, so 1 is left
                THUMB_NOP, // a whole read
            ],
            ..THUMB_ROM
        };
        assert_eq!(thumb.steps(), [5, 4 + 1, 1, 3]);
        let arm = Setup {
            opcodes: &[
                NOP,         // 5 + 3, and the buffer starts
                0xE0A0_7692, // UMLAL r7, r0, r2, r6: 6 internal. Both halfwords arrive.
                NOP,         // the fetch of the UMLAL took 1, so 2 + 3 are left
                NOP,         // two whole reads
            ],
            ..ARM_ROM
        };
        assert_eq!(arm.steps(), [8, 6 + 1, 2 + 3, 6]);
    }

    #[test]
    fn an_opcode_still_being_read_takes_the_cycles_left() {
        let thumb = Setup {
            opcodes: &[
                THUMB_NOP, // 5, and the buffer starts
                THUMB_NOP, // a whole read
                0x4353,    // MUL r3, r2: 2 internal, which leave 1 of 3
                THUMB_NOP, // the next read starts when the CPU has its opcode
            ],
            ..THUMB_ROM
        };
        assert_eq!(thumb.steps(), [5, 3, 2 + 1, 3]);
        let arm = Setup {
            opcodes: &[
                NOP,         // 5 + 3, and the buffer starts
                0xE000_0392, // MUL r0, r2, r3: 2 internal, which leave 1 + 3 of 3 + 3
                0xE000_0592, // MUL r0, r2, r5: 4 internal. One halfword arrives, 2 are left.
                NOP,         // two whole reads
            ],
            ..ARM_ROM
        };
        assert_eq!(arm.steps(), [8, 2 + 4, 4 + 2, 6]);
    }

    /// The bit is set, but the fetch does not find a running buffer. With the bit clear, the same
    /// fetch continues the burst.
    #[test]
    fn a_fetch_while_the_buffer_is_stopped_is_non_sequential_and_starts_it() {
        let thumb = |waitcnt| Setup { waitcnt, opcodes: &[THUMB_NOP; 3], ..THUMB_ROM }.steps();
        assert_eq!(thumb(0), [3, 3, 3]);
        assert_eq!(thumb(PREFETCH), [5, 3, 3]);
        let arm = |waitcnt| Setup { waitcnt, opcodes: &[NOP; 3], ..ARM_ROM }.steps();
        assert_eq!(arm(0), [6, 6, 6]);
        assert_eq!(arm(PREFETCH), [8, 6, 6]);
    }

    /// In the third window at reset a sequential halfword takes 9 cycles. A transfer that takes
    /// less leaves the rest to the fetch, so the step takes 9 cycles wherever the data is. In ARM
    /// state the second halfword adds 9.
    #[test]
    fn the_buffer_reads_on_during_data_accesses_outside_the_cartridge() {
        for (region, addresses, _) in REGION_COSTS {
            for &data in addresses {
                let steps = |setup: Setup, nop, opcode| {
                    let (code, opcodes) = (0x0C00_0100, &[nop, opcode]);
                    Setup { code, data, opcodes, ..setup }.steps()
                };
                for transfer in [0x7808, 0x8808, 0x6808, 0x7008, 0x8008, 0x6008] {
                    let context = format!("{transfer:#06X} at {data:#010X} ({region})");
                    assert_eq!(steps(THUMB_ROM, THUMB_NOP, transfer), [5, 9], "{context}");
                }
                for transfer in [0xE5D1_0000, 0xE1D1_00B0, 0xE591_0000, 0xE581_0000] {
                    let context = format!("{transfer:#010X} at {data:#010X} ({region})");
                    assert_eq!(steps(ARM_ROM, NOP, transfer), [5 + 9, 9 + 9], "{context}");
                }
            }
        }
    }

    /// With 1 wait state a halfword takes 2 cycles, so the buffer is full after 16 of the 18 or 24
    /// cycles that the store takes.
    #[test]
    fn a_full_buffer_pauses_until_an_opcode_is_taken() {
        const EWRAM: u32 = 0x0200_1000;
        // The fetches from the store on, one cycle each, start at 0, 1, 2, and so on. The first
        // eight find the opcodes held. Reading resumes at 0, so the opcodes after them arrive at
        // 2, 4, 6, up to 14 and 16: the fetches at 8 to 15 take one cycle, and the one at 16 waits
        // until 18. From then on each waits for a whole read.
        let mut opcodes = vec![THUMB_NOP, 0xC10D]; // STMIA r1!, {r0, r2, r3}: 3 words
        opcodes.resize(20, THUMB_NOP);
        let mut expected = vec![5, 18 + 1];
        expected.extend([1; 15]);
        expected.extend([2, 2, 2]);
        let thumb = Setup {
            waitcnt: PREFETCH | 0x0010,
            opcodes: &opcodes,
            data: EWRAM,
            ..THUMB_ROM
        };
        assert_eq!(thumb.steps(), expected);

        // The first four words are held. Those after them arrive at 4, 8, and 12: the fetch at 4
        // takes one cycle, the one at 5 waits until 8, and the next until 12.
        let arm = Setup {
            waitcnt: PREFETCH | 0x0010,
            opcodes: &[NOP, 0xE881_001D, NOP, NOP, NOP, NOP, NOP, NOP], // STMIA r1, {r0, r2-r4}
            data: EWRAM,
            ..ARM_ROM
        };
        assert_eq!(arm.steps(), [7, 24 + 1, 1, 1, 1, 1, 3, 4]);
    }

    #[test]
    fn a_data_access_to_cartridge_rom_empties_and_stops_the_buffer() {
        const ROM_DATA: u32 = 0x0800_0300;
        // The access, for a load an internal cycle, and an N fetch that starts the buffer again.
        let thumb = |opcode| {
            let opcodes = &[THUMB_NOP, THUMB_NOP, opcode, THUMB_NOP];
            Setup { data: ROM_DATA, opcodes, ..THUMB_ROM }.steps()
        };
        assert_eq!(thumb(0x8808), [5, 3, 5 + 1 + 5, 3], "LDRH r0, [r1]");
        assert_eq!(thumb(0x6808), [5, 3, 8 + 1 + 5, 3], "LDR r0, [r1]");
        assert_eq!(thumb(0x8008), [5, 3, 5 + 5, 3], "STRH r0, [r1]");
        let arm = |opcode| {
            let opcodes = &[NOP, NOP, opcode, NOP];
            Setup { data: ROM_DATA, opcodes, ..ARM_ROM }.steps()
        };
        assert_eq!(arm(0xE1D1_00B0), [8, 6, 5 + 1 + 8, 6], "LDRH r0, [r1]");
        assert_eq!(arm(0xE581_0000), [8, 6, 8 + 8, 6], "STR r0, [r1]");
    }

    #[test]
    fn a_data_access_to_cartridge_rom_takes_a_cycle_more_in_the_last_cycle_of_a_read() {
        const ROM_DATA: u32 = 0x0800_0300;
        // The multiply leaves 2 or 1 cycles of a 3-cycle read: 3 or 4 internal cycles and the
        // cycle of its own fetch, of the 6 that two reads take.
        let thumb = |multiply, opcode| {
            let opcodes = &[THUMB_NOP, multiply, opcode, THUMB_NOP];
            Setup { data: ROM_DATA, opcodes, ..THUMB_ROM }.steps()
        };
        const TWO_LEFT: u32 = 0x4354; // MUL r4, r2: 3 internal
        const ONE_LEFT: u32 = 0x4355; // MUL r5, r2: 4 internal
        assert_eq!(thumb(TWO_LEFT, 0x8808), [5, 3 + 1, 5 + 1 + 5, 3], "LDRH");
        assert_eq!(thumb(ONE_LEFT, 0x8808), [5, 4 + 1, 1 + 5 + 1 + 5, 3], "LDRH");
        assert_eq!(thumb(ONE_LEFT, 0x8008), [5, 4 + 1, 1 + 5 + 5, 3], "STRH");
        // LDMIA r1!, {r0, r2}: only the first access finds the buffer running.
        assert_eq!(thumb(ONE_LEFT, 0xC905), [5, 4 + 1, 1 + 8 + 6 + 1 + 5, 3], "LDMIA");

        // In ARM state a block load through SP, in internal work RAM, gives the buffer its time.
        const LDRH: u32 = 0xE1D1_00B0;
        let arm = |block_load| {
            let opcodes = &[NOP, block_load, LDRH];
            let setup = Setup { data: ROM_DATA, opcodes, ..ARM_ROM };
            let (mut cpu, mut memory) = setup.machine();
            cpu.registers[13] = DATA;
            opcodes
                .iter()
                .map(|_| cpu.step_with_cycles(&mut memory).unwrap())
                .collect::<Vec<_>>()
        };
        // LDMIA sp, {r0, r2-r7}: 7 accesses, 1 internal cycle, and the cycle of the fetch are three
        // whole reads. One register less leaves 1 cycle of the third.
        assert_eq!(arm(0xE89D_00FD), [8, 8 + 1, 5 + 1 + 8]);
        assert_eq!(arm(0xE89D_007D), [8, 7 + 1, 1 + 5 + 1 + 8]);
    }

    /// A block load that runs from OAM (1 cycle) into ROM, whose first word is non-sequential.
    /// With its internal cycle first, the read would end during the OAM access.
    #[test]
    fn the_internal_cycle_of_a_load_comes_after_its_data_accesses() {
        let thumb = Setup {
            // MUL r4, r2 leaves 2 cycles of a read. LDMIA r1!, {r0, r2}: OAM, ROM in the last
            // cycle, internal, and an N fetch.
            opcodes: &[THUMB_NOP, 0x4354, 0xC905],
            data: 0x07FF_FFFC,
            ..THUMB_ROM
        };
        assert_eq!(thumb.steps(), [5, 3 + 1, 1 + (1 + 8) + 1 + 5]);
        let arm = Setup {
            // UMLAL leaves 2 cycles too. LDMIA r1, {r0, r2}.
            opcodes: &[NOP, 0xE0A0_7692, 0xE891_0005],
            data: 0x07FF_FFFC,
            ..ARM_ROM
        };
        assert_eq!(arm.steps(), [8, 6 + 1, 1 + (1 + 8) + 1 + 8]);
    }

    /// A full buffer has no read that the access could interrupt.
    #[test]
    fn a_data_access_to_cartridge_rom_takes_no_cycle_more_when_the_buffer_is_full() {
        // A halfword takes 2 cycles. STMIA r7, {r0, r2-r4} to external work RAM fills the buffer
        // and its fetch takes 2 halfwords, with 1 cycle left on the next. LDMIA r1, {r0, r2-r5}:
        // the last two halfwords arrive during the first 3 of 4 accesses to OAM. Then ROM, 5 + 2.
        let setup = Setup {
            waitcnt: PREFETCH | 0x0010,
            opcodes: &[NOP, 0xE887_001D, 0xE891_003D],
            data: 0x07FF_FFF0,
            target: 0x0200_1000,
            ..ARM_ROM
        };
        assert_eq!(setup.steps(), [7, 24 + 1, 4 + 7 + 1 + 7]);
    }

    /// An assumption: no reference covers it. Save memory shares the cartridge bus.
    #[test]
    fn a_data_access_to_save_memory_empties_and_stops_the_buffer_without_the_extra_cycle() {
        for data in [0x0E00_0000, 0x0F00_0100] {
            // The multiplies leave 1 cycle of a read. Save memory takes 5 cycles, the internal
            // cycle of the load 1, and the N fetch 5.
            let thumb = |opcode| {
                let opcodes = &[THUMB_NOP, 0x4355, opcode, THUMB_NOP];
                Setup { data, opcodes, ..THUMB_ROM }.steps()
            };
            assert_eq!(thumb(0x7808), [5, 4 + 1, 5 + 1 + 5, 3], "LDRB r0, [r1]");
            assert_eq!(thumb(0x7008), [5, 4 + 1, 5 + 5, 3], "STRB r0, [r1]");
            let arm = Setup {
                data,
                opcodes: &[NOP, NOP, 0xE5D1_0000, NOP], // LDRB r0, [r1]
                ..ARM_ROM
            };
            assert_eq!(arm.steps(), [8, 6, 5 + 1 + 8, 6]);
        }
    }

    /// Every jump goes to the opcode that the buffer holds or reads next, 6 bytes after the jump in
    /// Thumb state and 12 in ARM state. It still pays for N + S + S, and for no extra cycle although
    /// a read is in its last one.
    #[test]
    fn a_jump_empties_and_stops_the_buffer() {
        // The second instruction leaves 1 cycle of a read, which costs the jump nothing extra. In
        // Thumb state it is a multiply: 4 internal cycles and 1 for its fetch are 5 of two reads.
        // In ARM state it is STMDB r1, {r0-r6} to internal work RAM: 7 + 1 are 8 of three reads.
        for (name, jump, other) in [
            ("B", 0xE001, 0),
            ("BNE, taken", 0xD101, 0),
            ("BL, second half", 0xF800, 0),
            ("BX r7", 0x4738, 0),
            ("MOV pc, r7", 0x46BF, 0),
            ("POP {pc}", 0xBD00, 2),
        ] {
            let thumb = Setup {
                opcodes: &[THUMB_NOP, 0x4355, jump, 0, 0, THUMB_NOP],
                target: (ROM_CODE + 10) | 1,
                ..THUMB_ROM
            };
            let (mut cpu, mut memory) = thumb.machine();
            let steps = [(); 4].map(|_| cpu.step_with_cycles(&mut memory).unwrap());
            assert_eq!(steps, [5, 4 + 1, other + 5 + 3 + 3, 3], "Thumb {name}");
            assert_eq!(cpu.registers[15] & !1, ROM_CODE + 12, "Thumb {name}");
        }
        for (name, jump, other) in [
            ("B", 0xEA00_0001, 0),
            ("BX r7", 0xE12F_FF17, 0),
            ("MOV pc, r7", 0xE1A0_F007, 0),
            ("LDR pc, [r1]", 0xE591_F000, 2),
            ("LDMIA r1, {pc}", 0xE891_8000, 2),
        ] {
            let arm = Setup {
                opcodes: &[NOP, 0xE901_007F, jump, 0, 0, NOP],
                target: ROM_CODE + 20,
                ..ARM_ROM
            };
            let (mut cpu, mut memory) = arm.machine();
            let steps = [(); 4].map(|_| cpu.step_with_cycles(&mut memory).unwrap());
            assert_eq!(steps, [8, 7 + 1, other + 8 + 6 + 6, 6], "ARM {name}");
            assert_eq!(cpu.registers[15], ROM_CODE + 24, "ARM {name}");
        }
    }

    /// `SoftReset` writes the program counter without a jump's fetches. The service leaves the
    /// buffer as it is, but the write empties it.
    #[test]
    fn a_soft_reset_empties_and_stops_the_buffer() {
        // The SWI is at 6, so the buffer goes on at 12: the first fetch of the ARM instruction at
        // the entry, 0x46C0_46C0, whose condition fails.
        let setup = Setup {
            code: ROM_BASE,
            opcodes: &[THUMB_NOP, THUMB_NOP, THUMB_NOP, 0xDF00, 0],
            ..THUMB_ROM
        };
        assert_eq!(setup.steps(), [5, 3, 3, 3, 5 + 3]);
    }

    #[test]
    fn clearing_the_prefetch_bit_empties_and_stops_the_buffer() {
        // The first multiply leaves 1 cycle of a read. STRH r0, [r1] clears the bit, so its own
        // fetch is already an ordinary one. The LDRH r0, [r7] from ROM finds no read to interrupt,
        // although 2 more cycles would have left 1.
        let thumb = Setup {
            opcodes: &[THUMB_NOP, 0x4355, 0x8008, 0x4353, 0x8838, THUMB_NOP],
            data: WAITCNT_ADDR,
            target: 0x0800_0300,
            ..THUMB_ROM
        };
        assert_eq!(thumb.steps(), [5, 4 + 1, 1 + 5, 2 + 5, 5 + 1 + 5, 3]);
        let arm = Setup {
            opcodes: &[NOP, NOP, 0xE1C1_00B0, NOP], // STRH r0, [r1]
            data: WAITCNT_ADDR,
            ..ARM_ROM
        };
        assert_eq!(arm.steps(), [8, 6, 1 + 8, 6]);
    }

    #[test]
    fn setting_the_prefetch_bit_applies_from_the_next_fetch() {
        let setup = Setup {
            waitcnt: 0,
            opcodes: &[THUMB_NOP, 0x8008, 0x4355, THUMB_NOP], // STRH r0, [r1]; MUL r5, r2
            data: WAITCNT_ADDR,
            ..THUMB_ROM
        };
        let (mut cpu, mut memory) = setup.machine();
        cpu.registers[0] = u32::from(PREFETCH);
        let steps = [(); 4].map(|_| cpu.step_with_cycles(&mut memory).unwrap());
        assert_eq!(steps, [3, 1 + 5, 4 + 1, 1]);
    }

    /// DMA can clear the bit between two instructions. The next one finds the buffer stopped.
    #[test]
    fn dma_that_clears_the_prefetch_bit_empties_and_stops_the_buffer() {
        let setup = Setup {
            // The multiply leaves 1 cycle of a read, which would add 1 to LDRH r0, [r7].
            opcodes: &[THUMB_NOP, 0x4355, 0x8838],
            target: 0x0800_0300,
            ..THUMB_ROM
        };
        let (mut cpu, mut memory) = setup.machine();
        cpu.run_steps(&mut memory, 2).unwrap();
        start_dma3(&mut memory, DATA + 4, WAITCNT_ADDR); // a halfword of zeros
        cpu.step(&mut memory).unwrap(); // the transfer
        assert_eq!(memory.read_u16(WAITCNT_ADDR), 0);
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 5 + 1 + 5);
    }

    /// `RegisterRamReset` clears the bit with the flag for other registers. With the one for sound,
    /// the buffer still runs after the service.
    #[test]
    fn a_bios_service_that_clears_the_prefetch_bit_empties_and_stops_the_buffer() {
        // The second instruction leaves 1 cycle of a read. In Thumb state it is a multiply: 4
        // internal cycles and 1 for its fetch are 5 of two reads. In ARM state it is an STMIA of 7
        // words to internal work RAM: 7 + 1 are 8 of three reads. The service takes no cycle from
        // the buffer. If that still runs, the LDRH r0, [r7] from ROM pays 1 more than its 5, 1
        // internal, and a non-sequential fetch.
        for (flags, waitcnt, extra) in [(0x80, 0, 0), (0x40, PREFETCH, 1)] {
            for (setup, opcodes, fetch) in [
                (THUMB_ROM, [THUMB_NOP, 0x4355, 0xDF01, 0x8838], 5),
                (ARM_ROM, [NOP, 0xE881_007F, 0xEF01_0000, 0xE1D7_00B0], 5 + 3),
            ] {
                let setup = Setup {
                    opcodes: &opcodes,
                    target: 0x0800_0300,
                    ..setup
                };
                let (mut cpu, mut memory) = setup.machine();
                cpu.run_steps(&mut memory, 2).unwrap();
                cpu.registers[0] = flags;
                cpu.step(&mut memory).unwrap(); // the service
                assert_eq!(memory.read_u16(WAITCNT_ADDR), waitcnt);
                assert_eq!(
                    cpu.step_with_cycles(&mut memory).unwrap(),
                    extra + 5 + 1 + fetch,
                    "{:?}, flags {flags:#04X}",
                    setup.state
                );
            }
        }
    }

    /// Copies one halfword at the next step.
    fn start_dma3(memory: &mut MemoryMap, source: u32, destination: u32) {
        let dma3 = crate::memory::DMA0_ADDR + 3 * 12;
        memory.write_u32(dma3, source);
        memory.write_u32(dma3 + 4, destination);
        memory.write_u32(dma3 + 8, 0x8000_0001);
    }

    /// GBATEK, "GBA System Control": every setting of every window.
    #[test]
    fn the_buffer_follows_the_waitcnt_setting_of_its_rom_window() {
        const VRAM: u32 = 0x0600_1000; // 2 cycles for a word
        for (window, shift, second_waits) in ROM_WINDOWS {
            for first in 0..4 {
                for second in 0..2 {
                    let waitcnt = PREFETCH | ((first | second << 2) << shift) as u16;
                    let n = 1 + FIRST_WAITS[first as usize];
                    let s = 1 + second_waits[second as usize];
                    // STMIA of s - 1 words: 2s - 2 cycles. With the cycle of its Thumb fetch, that
                    // leaves 1 cycle of two reads.
                    let list = (1 << (s - 1)) - 1;
                    let setup = Setup {
                        waitcnt,
                        code: window + 0x100,
                        data: VRAM,
                        target: window + 0x300,
                        ..THUMB
                    };
                    let context = format!("{window:#010X}, WAITCNT {waitcnt:#06X}");
                    let thumb = Setup {
                        // The LDRH r0, [r7] interrupts the read in its last cycle.
                        opcodes: &[THUMB_NOP, THUMB_NOP, 0xC100 | list, 0x8838, THUMB_NOP],
                        ..setup
                    };
                    let expected = [n, s, 2 * s - 2 + 1, 1 + n + 1 + n, s];
                    assert_eq!(thumb.steps(), expected, "Thumb at {context}");
                    let arm = Setup {
                        // The opcode after the STMIA takes two reads, so 2 cycles are left.
                        opcodes: &[NOP, NOP, 0xE881_0000 | list, 0xE1D7_00B0, NOP],
                        state: ExecutionState::Arm,
                        ..setup
                    };
                    let expected = [n + s, 2 * s, 2 * s - 2 + 2, n + 1 + n + s, 2 * s];
                    assert_eq!(arm.steps(), expected, "ARM at {context}");
                }
            }
        }
    }

    /// GBATEK, "GBA System Control": the first halfword of a block is non-sequential. That is 5
    /// cycles in place of 3 in the first window at reset, and in place of 9 in the third.
    #[test]
    fn the_buffer_reads_the_first_halfword_of_a_128k_block_non_sequentially() {
        for (window, s) in [(0x0800_0000, 3), (0x0C00_0000, 9)] {
            let block = window + 0x2_0000;
            // The first fetch is the last halfword or word of the old block. The multiplies, of 4
            // and 2 internal cycles, leave the rest of the read to their own fetch.
            let thumb = Setup {
                code: block - 8,
                opcodes: &[THUMB_NOP, 0x4355, THUMB_NOP],
                ..THUMB_ROM
            };
            assert_eq!(thumb.steps(), [5, 5, s], "Thumb before {block:#010X}");
            let arm = Setup {
                code: block - 16,
                opcodes: &[NOP, 0xE000_0392, NOP],
                ..ARM_ROM
            };
            assert_eq!(arm.steps(), [5 + s, 5 + s, 2 * s], "ARM before {block:#010X}");
        }
        // The block starts 3 halfwords ahead. The reads arrive at 3, 6, 9, 14 (the block), 17, and
        // 20. STMIA r1!, {r0, r2} to external work RAM takes 12 cycles. The fetches after it start
        // at 12 to 16, for one cycle each, and the one at 17 waits until 20.
        let ahead = Setup {
            code: 0x0802_0000 - 14,
            opcodes: &[THUMB_NOP, 0xC105, THUMB_NOP, THUMB_NOP, THUMB_NOP, THUMB_NOP, THUMB_NOP],
            data: 0x0200_1000,
            ..THUMB_ROM
        };
        assert_eq!(ahead.steps(), [5, 12 + 1, 1, 1, 1, 1, 3]);
        // A new window is a new block, with its own setting: BX to its last two halfwords before.
        let setup = Setup {
            waitcnt: PREFETCH | 0x0020, // 4 cycles for an N halfword in the second window
            target: 0x09FF_FFFC | 1,
            ..ARM
        };
        assert_eq!(setup.step(0xE12F_FF17), 5 + 3 + 4);
    }

    /// Between the instructions something else takes time. In both programs the buffer has 2 cycles
    /// left on a read before it. The last instruction loads from OAM, then from ROM in the last
    /// cycle of that read, which costs a cycle more.
    fn check_buffer_is_unchanged_by(
        name: &str,
        service: Option<u32>,
        between: impl Fn(&mut ThumbCpu, &mut MemoryMap),
    ) {
        // MUL r4, r2 and LDMIA r1!, {r0, r2}; UMLAL r7, r0, r2, r6 and LDMIA r1, {r0, r2}.
        for (setup, nop, multiply, swi_0, service_shift, load, n) in [
            (THUMB_ROM, THUMB_NOP, 0x4354, 0xDF00, 0, 0xC905, 5),
            (ARM_ROM, NOP, 0xE0A0_7692, 0xEF00_0000, 16, 0xE891_0005, 8),
        ] {
            let mut opcodes = vec![nop, multiply];
            opcodes.extend(service.map(|service| swi_0 | service << service_shift));
            opcodes.push(load);
            let setup = Setup {
                opcodes: &opcodes,
                data: 0x07FF_FFFC,
                ..setup
            };
            let (mut cpu, mut memory) = setup.machine();
            cpu.run_steps(&mut memory, opcodes.len() as u32 - 1).unwrap();
            between(&mut cpu, &mut memory);
            assert_eq!(
                cpu.step_with_cycles(&mut memory).unwrap(),
                1 + (1 + 8) + 1 + n,
                "{:?} after {name}",
                setup.state
            );
        }
    }

    #[test]
    fn dma_leaves_the_buffer_unchanged() {
        for source in [DATA, 0x0800_0300] {
            check_buffer_is_unchanged_by("DMA", None, |cpu, memory| {
                start_dma3(memory, source, DATA + 0x100);
                assert_ne!(memory.read_u16(source), 0xFFFF);
                assert_eq!(cpu.step_with_cycles(memory).unwrap(), 4); // the transfer
            });
        }
    }

    #[test]
    fn halting_leaves_the_buffer_unchanged() {
        check_buffer_is_unchanged_by("Halt", Some(0x02), |cpu, memory| {
            let halted = cpu.registers[15];
            assert!(cpu.step_with_cycles(memory).unwrap() > 100, "waits for an event");
            assert_eq!(cpu.registers[15], halted);
            memory.write_u16(crate::memory::IE_ADDR, 1 << 3);
            memory.io[0x202] = 1 << 3; // timer 0 request; IME is off, so no exception follows
        });
    }

    #[test]
    fn bios_services_leave_the_buffer_unchanged() {
        check_buffer_is_unchanged_by("Sqrt", Some(0x08), |_, _| ());
        check_buffer_is_unchanged_by("GetBiosChecksum", Some(0x0D), |_, _| ());
    }

    #[test]
    fn skipping_an_idle_loop_leaves_the_buffer_unchanged() {
        let setup = Setup {
            opcodes: &[0x6808, 0x2800, 0xD1FC], // loop: LDR r0, [r1]; CMP r0, #0; BNE loop
            ..THUMB_ROM
        };
        let (mut cpu, mut memory) = setup.machine();
        let steps: Vec<u32> = (0..12)
            .map(|_| cpu.step_with_cycles(&mut memory).unwrap())
            .collect();
        let (skips, run): (Vec<u32>, _) = steps.iter().partition(|&&cycles| cycles > 100);
        assert_eq!(skips.len(), 2, "{steps:?}");
        // The jump leaves a whole read. The access and the internal cycle of the LDR leave 1 cycle
        // of it, the CMP waits for the next, and the BNE pays for N + S + S.
        let mut expected = vec![2 + 5, 3, 11];
        expected.extend([2 + 1, 3, 11].repeat(2));
        expected.push(2 + 1);
        assert_eq!(run, expected);
    }

    #[test]
    fn the_prefetch_bit_changes_nothing_for_code_outside_the_cartridge() {
        for code in [CODE, 0x0200_0100, 0x0600_0100] {
            for data in [DATA, 0x0800_0300, 0x0E00_0000] {
                for setting in [0x0000, 0x0014, 0x03FF] {
                    let steps = |setup: Setup, waitcnt, opcodes| {
                        Setup { code, data, waitcnt, opcodes, ..setup }.steps()
                    };
                    // MOV r0, #1; LDR, STR, MUL, LDMIA or POP, B to the next instruction; NOP.
                    let thumb = &[0x2001, 0x6808, 0x6008, 0x4355, 0xBC05, 0xE7FF, THUMB_NOP];
                    let arm = &[
                        0xE3A0_0001,
                        0xE591_0000,
                        0xE581_0000,
                        0xE000_0592,
                        0xE891_001D,
                        0xEAFF_FFFF,
                        NOP,
                    ];
                    for (setup, opcodes) in [(THUMB, thumb), (ARM, arm)] {
                        assert_eq!(
                            steps(setup, setting | PREFETCH, opcodes),
                            steps(setup, setting, opcodes),
                            "{:?} at {code:#010X}, data at {data:#010X}",
                            setup.state
                        );
                    }
                }
            }
        }
    }

    /// The vector is in the BIOS, whose first instruction is a jump, so programs cannot tell when
    /// the buffer empties. This enters an exception at the next opcode in the cartridge instead,
    /// whose fetch the buffer would serve.
    #[test]
    fn exception_entry_empties_and_stops_the_buffer() {
        let setup = Setup {
            opcodes: &[NOP, NOP],
            ..ARM_ROM
        };
        let (mut cpu, mut memory) = setup.machine();
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 8);
        cpu.enter_exception(CPSR_IRQ_MODE, ROM_CODE + 4, 0);
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 8);
    }

    /// Services run in Rust and touch memory without a bus access of the CPU, so they keep their
    /// documented estimates (`doc/rust-core/bios.md`).
    #[test]
    fn bios_services_and_exception_entry_keep_their_estimates() {
        assert_eq!(ARM.step(0xEF08_0000), 3); // SWI Sqrt
        assert_eq!(THUMB.step(0xDF08), 3);

        let mut memory = MemoryMap::new();
        memory.write_u32(CODE, 0xEF0B_0000); // SWI CpuSet
        let mut cpu = ThumbCpu::boot_hle();
        cpu.registers[..3].copy_from_slice(&[DATA, DATA + 0x100, 4]);
        cpu.registers[15] = CODE;
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 3 + 2 * 4);

        memory.write_u16(crate::memory::IE_ADDR, 1 << 3);
        memory.write_u8(IME_ADDR, 1);
        memory.io[0x202] = 1 << 3;
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 3);
        assert_eq!(cpu.registers[15], IRQ_VECTOR);
    }
}

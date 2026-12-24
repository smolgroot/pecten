//! The CPU's side of the bus: data accesses, internal cycles, and opcode fetches, each charged to
//! the running instruction as it is made.

use super::*;
use crate::memory::{AccessKind, AccessWidth};

/// The opcode fetches an instruction still has to be charged for when it ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CodeFetches {
    /// One fetch that continues the burst of the previous one.
    Sequential,
    /// One fetch after a data access or an internal cycle. The ARM7TDMI marks some of these as
    /// sequential, but on the cartridge bus the burst has ended (GBATEK, "Prefetch Disable Bug").
    NonSequential,
    /// One sequential fetch that is thrown away, then two that refill the pipeline at the new
    /// program counter.
    Refill,
    /// None: the cost of a BIOS service covers everything.
    BiosService,
}

impl ThumbCpu {
    fn charge_data(
        &mut self,
        memory: &MemoryMap,
        address: u32,
        width: AccessWidth,
        kind: AccessKind,
    ) {
        self.cycles += memory.access_cycles(address, width, kind);
        self.end_code_burst();
    }

    pub(super) fn charge_internal(&mut self, cycles: u32) {
        self.cycles += cycles;
        self.end_code_burst();
    }

    /// A pipeline refill keeps its own sequence, even when internal cycles are charged after it.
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

    /// Charges the opcode fetches of the instruction at `address`, which ran in Thumb state if
    /// `thumb`. Runs after the instruction, since a non-sequential fetch follows its data accesses.
    #[inline(always)]
    pub(super) fn charge_code_fetches(&mut self, memory: &MemoryMap, address: u32, thumb: bool) {
        use AccessKind::{NonSequential, Sequential};

        let fetch = |address: u32, thumb: bool, kind| {
            if thumb {
                memory.access_cycles(address & !1, AccessWidth::Halfword, kind)
            } else {
                memory.access_cycles(address & !3, AccessWidth::Word, kind)
            }
        };
        // The pipeline is two instructions ahead of the one that executes.
        let prefetch = address.wrapping_add(if thumb { 4 } else { 8 });
        self.cycles += match self.code_fetches {
            CodeFetches::Sequential => fetch(prefetch, thumb, Sequential),
            CodeFetches::NonSequential => fetch(prefetch, thumb, NonSequential),
            CodeFetches::Refill => {
                // The state may have changed with the program counter (BX, exception return).
                let target = self.registers[15];
                let thumb_target = self.is_thumb();
                let next = target.wrapping_add(if thumb_target { 2 } else { 4 });
                fetch(prefetch, thumb, Sequential)
                    + fetch(target, thumb_target, NonSequential)
                    + fetch(next, thumb_target, Sequential)
            }
            CodeFetches::BiosService => 0,
        };
    }

    /// Writes the program counter, aligned for the current state. Every write to it by an
    /// instruction goes through here, since each one refills the pipeline.
    pub(super) fn write_pc(&mut self, value: u32) {
        self.registers[15] = value & if self.is_thumb() { !1 } else { !3 };
        self.code_fetches = CodeFetches::Refill;
    }

    pub(super) fn read_byte(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        self.charge_data(
            memory,
            address,
            AccessWidth::Byte,
            AccessKind::NonSequential,
        );
        u32::from(memory.read_u8(address))
    }

    /// Reads the aligned word that holds `address`, without rotating it.
    pub(super) fn read_word(&mut self, memory: &MemoryMap, address: u32, kind: AccessKind) -> u32 {
        self.charge_data(memory, address & !3, AccessWidth::Word, kind);
        memory.read_u32(address & !3)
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
        self.charge_data(memory, address & !3, AccessWidth::Word, kind);
        memory.write_u32(address & !3, value);
    }

    /// Word load; a misaligned address rotates the aligned word right by the byte offset.
    pub(super) fn load_word(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        self.read_word(memory, address, AccessKind::NonSequential)
            .rotate_right((address & 3) * 8)
    }

    /// Halfword load; a misaligned address rotates the aligned halfword right by 8 (ARM7TDMI).
    pub(super) fn load_halfword(&mut self, memory: &MemoryMap, address: u32) -> u32 {
        let aligned = address & !1;
        self.charge_data(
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

    const CODE: u32 = 0x0300_0100;
    const TARGET: u32 = 0x0300_0200;
    const DATA: u32 = 0x0300_1000;
    const STACK: u32 = 0x0300_2000;

    /// Sequential, non-sequential, and internal cycles.
    type Sni = [u32; 3];

    /// Steps `opcode` once in internal work RAM, where every cycle costs 1. The flags are clear,
    /// both data pointers lead to a word holding `TARGET`, and r2 to r6 are multipliers that take
    /// 1, 2, 3, 4, and (signed) 1 internal cycles.
    fn step_in_iwram(state: ExecutionState, opcode: u32) -> u32 {
        let mut memory = MemoryMap::new();
        memory.write_u32(CODE, opcode);
        memory.write_u32(DATA, TARGET);
        memory.write_u32(STACK, TARGET);
        let mut cpu = ThumbCpu::boot_hle();
        if state == ExecutionState::Thumb {
            cpu.cpsr |= CPSR_THUMB;
        }
        cpu.registers[..9].copy_from_slice(&[
            0,
            DATA,
            0x12,
            0x1234,
            0x12_3456,
            0x1234_5678,
            0xFFFF_FF80,
            TARGET,
            0,
        ]);
        cpu.registers[13] = STACK;
        cpu.registers[14] = TARGET;
        cpu.registers[15] = CODE;
        cpu.step_with_cycles(&mut memory).unwrap()
    }

    fn check(state: ExecutionState, cases: &[(&str, u32, Sni)]) {
        let wrong: Vec<_> = cases
            .iter()
            .filter_map(|&(name, opcode, sni)| {
                let cycles = step_in_iwram(state, opcode);
                let expected: u32 = sni.iter().sum();
                (cycles != expected).then(|| format!("{name}: {cycles}, expected {expected}"))
            })
            .collect();
        assert!(wrong.is_empty(), "{state:?} {wrong:#?}");
    }

    // Expected S, N, and I cycles: ARM7TDMI data sheet, "Instruction Cycle Operations". An empty
    // register list transfers one word, PC.

    #[test]
    fn arm_instructions_take_the_cycles_of_the_arm7tdmi_manual() {
        check(
            ExecutionState::Arm,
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
            ExecutionState::Thumb,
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

    /// Services run in Rust and touch memory without a bus access of the CPU, so they keep their
    /// documented estimates (`doc/rust-core/bios.md`).
    #[test]
    fn bios_services_and_exception_entry_keep_their_estimates() {
        assert_eq!(step_in_iwram(ExecutionState::Arm, 0xEF08_0000), 3); // SWI Sqrt
        assert_eq!(step_in_iwram(ExecutionState::Thumb, 0xDF08), 3);

        let mut memory = MemoryMap::new();
        memory.write_u32(CODE, 0xEF0B_0000); // SWI CpuSet
        let mut cpu = ThumbCpu::boot_hle();
        cpu.registers[..3].copy_from_slice(&[DATA, STACK, 4]);
        cpu.registers[15] = CODE;
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 3 + 2 * 4);

        memory.write_u16(crate::memory::IE_ADDR, 1 << 3);
        memory.write_u8(IME_ADDR, 1);
        memory.io[0x202] = 1 << 3;
        assert_eq!(cpu.step_with_cycles(&mut memory).unwrap(), 3);
        assert_eq!(cpu.registers[15], IRQ_VECTOR);
    }
}

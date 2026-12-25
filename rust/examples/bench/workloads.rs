//! The benchmark's workloads. Also included by `tests/bench_workloads.rs`.

#[path = "../../tests/common/mod.rs"]
mod common;

use pecten::{CpuError, GbaCore};

pub struct Workload {
    pub name: &'static str,
    /// Whether the program never waits, so each frame is full of CPU work.
    #[allow(dead_code)] // Only the test reads it.
    pub cpu_bound: bool,
    pub rom: Vec<u8>,
}

pub fn workloads() -> Vec<Workload> {
    let synthetic = |name, program| Workload {
        name,
        cpu_bound: true,
        rom: synthetic_rom(program),
    };
    let vendored = |name, rom: &[u8]| Workload {
        name,
        cpu_bound: false,
        rom: rom.to_vec(),
    };
    vec![
        synthetic("arm-loop", &ARM_LOOP),
        synthetic("thumb-loop", &THUMB_LOOP),
        synthetic(
            "thumb-loop-prefetch",
            &[&PREFETCH_ON[..], &THUMB_LOOP].concat(),
        ),
        synthetic("memory-copy", &MEMORY_COPY),
        vendored(
            "gba-tests-arm",
            include_bytes!("../../tests/fixtures/gba-tests/arm.gba"),
        ),
        vendored(
            "gba-tests-thumb",
            include_bytes!("../../tests/fixtures/gba-tests/thumb.gba"),
        ),
        vendored(
            "gba-tests-memory",
            include_bytes!("../../tests/fixtures/gba-tests/memory.gba"),
        ),
        vendored(
            "mgba-suite-menu",
            include_bytes!("../../tests/fixtures/mgba-suite/suite.gba"),
        ),
    ]
}

/// Counts the CPU steps of a run, without drawing. The program runs exactly as it does under
/// `GbaCore::step_frame`, which needs no counter of its own for this. `on_step` gets the cycles
/// of each step.
pub fn count_steps(
    core: &mut GbaCore,
    frames: u32,
    mut on_step: impl FnMut(u32),
) -> Result<u64, CpuError> {
    let mut steps = 0;
    for _ in 0..frames {
        let frame = core.memory.vblanks_started();
        while core.memory.vblanks_started() == frame {
            on_step(core.cpu.step_with_cycles(&mut core.memory)?);
            steps += 1;
        }
        core.memory.apu.take_samples();
    }
    Ok(steps)
}

/// `MEMORY_COPY` reads the first 4 KiB of the cartridge.
const SYNTHETIC_ROM_SIZE: usize = 0x2000;

/// The screen stays blank, so these measure the CPU rather than drawing.
fn synthetic_rom(program: &[u32]) -> Vec<u8> {
    let mut rom = common::arm_rom(program);
    rom.resize(SYNTHETIC_ROM_SIZE, 0);
    rom
}

/// ARM code in IWRAM, where games keep their hot loops: ALU operations, shifts, a multiply,
/// conditional instructions, and loads and stores in IWRAM.
#[rustfmt::skip]
const ARM_LOOP: [u32; 28] = [
    0xE28F0028, //       adr   r0, kernel
    0xE3A01403, //       mov   r1, #0x03000000
    0xE3A02010, //       mov   r2, #16
    0xE4903004, // copy: ldr   r3, [r0], #4
    0xE4813004, //       str   r3, [r1], #4
    0xE2522001, //       subs  r2, r2, #1
    0x1AFFFFFB, //       bne   copy
    0xE3A0C403, //       mov   r12, #0x03000000
    0xE28CBA01, //       add   r11, r12, #0x1000
    0xE3A00000, //       mov   r0, #0
    0xE3A04001, //       mov   r4, #1
    0xE12FFF1C, //       bx    r12
    0xE2800001, // kernel: add r0, r0, #1
    0xE0244180, //       eor   r4, r4, r0, lsl #3
    0xE0050094, //       mul   r5, r4, r0
    0xE20060FC, //       and   r6, r0, #0xFC
    0xE79B7006, //       ldr   r7, [r11, r6]
    0xE08773E5, //       add   r7, r7, r5, ror #7
    0xE78B7006, //       str   r7, [r11, r6]
    0xE3170001, //       tst   r7, #1
    0x10844007, //       addne r4, r4, r7
    0x02444003, //       subeq r4, r4, #3
    0xE1540005, //       cmp   r4, r5
    0x83844001, //       orrhi r4, r4, #1
    0xE7DB8006, //       ldrb  r8, [r11, r6]
    0xE0844008, //       add   r4, r4, r8
    0xEAFFFFF0, //       b     kernel
    0xE1A08008, //       nop
];

/// Thumb code in the cartridge, where games keep most of their code: ALU operations, a call
/// with a stack frame, a multiply, and loads and stores in IWRAM.
#[rustfmt::skip]
const THUMB_LOOP: [u32; 21] = [
    0xE28F0018, //       adr   r0, kernel
    0xE2800001, //       add   r0, r0, #1
    0xE3A07403, //       mov   r7, #0x03000000
    0xE3A0D403, //       mov   sp, #0x03000000
    0xE28DDC7F, //       add   sp, sp, #0x7F00
    0xE3A04001, //       mov   r4, #1
    0xE3A05000, //       mov   r5, #0
    0xE12FFF10, //       bx    r0
    0x00E81C6D, // kernel: adds r5, r5, #1     ; lsls r0, r5, #3
    0x00214044, //       eors  r4, r0          ; movs r1, r4
    0xF805F000, //       bl    function
    0x42AC1824, //       adds  r4, r4, r0      ; cmp  r4, r5
    0x1FE4D8F6, //       bhi   kernel          ; subs r4, r4, #7
    0xB510E7F4, //       b     kernel          ; function: push {r4, lr}
    0x0E92062A, //       lsls  r2, r5, #24     ; lsrs r2, r2, #26
    0x58BB0092, //       lsls  r2, r2, #2      ; ldr  r3, [r7, r2]
    0x185B4359, //       muls  r1, r3          ; adds r3, r3, r1
    0x50BB1D5B, //       adds  r3, r3, #5      ; str  r3, [r7, r2]
    0xBC105CB8, //       ldrb  r0, [r7, r2]    ; pop  {r4}
    0x4708BC02, //       pop   {r1}            ; bx   r1
    0x000046C0, //       nop
];

/// Goes before `THUMB_LOOP`, which does not depend on its own address. Turns the prefetch buffer
/// on and leaves the wait states at their reset values, so both runs differ only by the buffer.
#[rustfmt::skip]
const PREFETCH_ON: [u32; 4] = [
    0xE3A01301, //       mov   r1, #0x04000000
    0xE2811F81, //       add   r1, r1, #0x204
    0xE3A02901, //       mov   r2, #0x4000
    0xE1C120B0, //       strh  r2, [r1]        ; WAITCNT
];

/// Memory traffic: 4 KiB from the cartridge to EWRAM in blocks of eight words, then 2 KiB
/// within EWRAM by halfwords.
#[rustfmt::skip]
const MEMORY_COPY: [u32; 15] = [
    0xE3A08302, // start: mov  r8, #0x08000000
    0xE3A09402, //       mov   r9, #0x02000000
    0xE3A0A080, //       mov   r10, #128
    0xE8B800FF, // block: ldmia r8!, {r0-r7}
    0xE8A900FF, //       stmia r9!, {r0-r7}
    0xE25AA001, //       subs  r10, r10, #1
    0x1AFFFFFB, //       bne   block
    0xE3A08402, //       mov   r8, #0x02000000
    0xE2889801, //       add   r9, r8, #0x10000
    0xE3A0AB01, //       mov   r10, #1024
    0xE0D800B2, // half: ldrh  r0, [r8], #2
    0xE0C900B2, //       strh  r0, [r9], #2
    0xE25AA001, //       subs  r10, r10, #1
    0x1AFFFFFB, //       bne   half
    0xEAFFFFF0, //       b     start
];

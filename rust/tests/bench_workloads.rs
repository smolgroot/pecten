//! Checks that the benchmark (`examples/bench`) measures what it claims to.

#[path = "../examples/bench/workloads.rs"]
mod workloads;

use pecten::GbaCore;
use workloads::{count_steps, workloads};

const FRAMES: u32 = 10;

/// Separates instructions from skips. The longest instruction here moves eight words, which stays
/// well below this even with the wait states of real hardware. Skipping an idle loop or a halted
/// CPU jumps to the next event in one step, up to 1006 cycles away.
const MAX_INSTRUCTION_CYCLES: u32 = 200;

fn boot(rom: &[u8]) -> GbaCore {
    let mut core = GbaCore::new();
    core.load_rom(rom).unwrap();
    core
}

#[test]
fn cpu_bound_workloads_never_wait_or_skip() {
    let mut checked = 0;
    for workload in workloads().iter().filter(|workload| workload.cpu_bound) {
        let mut longest = 0;
        count_steps(&mut boot(&workload.rom), FRAMES, |cycles| {
            longest = longest.max(cycles);
        })
        .unwrap();
        assert!(
            longest <= MAX_INSTRUCTION_CYCLES,
            "{}: a step took {longest} cycles",
            workload.name
        );
        checked += 1;
    }
    assert!(checked > 0);
}

#[test]
fn counting_steps_runs_the_same_program_as_timing_does() {
    for workload in workloads() {
        let mut timed = boot(&workload.rom);
        for _ in 0..FRAMES {
            timed.step_frame().unwrap();
        }
        let mut counted = boot(&workload.rom);
        count_steps(&mut counted, FRAMES, |_| ()).unwrap();
        assert_eq!(
            timed.cpu.registers, counted.cpu.registers,
            "{}",
            workload.name
        );
        assert_eq!(
            timed.memory.frame_cycle(),
            counted.memory.frame_cycle(),
            "{}",
            workload.name
        );
    }
}

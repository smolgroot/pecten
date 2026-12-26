//! Checks that the benchmark (`examples/bench`) measures what it claims to.

#[path = "../examples/bench/workloads.rs"]
mod workloads;

use pecten::{GbaCore, WAITCNT_ADDR};
use workloads::{Workload, count_steps, workloads};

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

fn workload(name: &str) -> Workload {
    workloads()
        .into_iter()
        .find(|workload| workload.name == name)
        .unwrap_or_else(|| panic!("no workload named {name}"))
}

/// Both run the same loop from the cartridge with the same wait states, so only the prefetch
/// buffer can fit more of it into a frame.
#[test]
fn the_prefetch_workload_differs_from_the_thumb_loop_only_by_the_buffer() {
    let run = |name| {
        let mut core = boot(&workload(name).rom);
        let steps = count_steps(&mut core, FRAMES, |_| ()).unwrap();
        (core.memory.read_u16(WAITCNT_ADDR), steps)
    };
    let (setting_off, steps_off) = run("thumb-loop");
    let (setting_on, steps_on) = run("thumb-loop-prefetch");
    assert_eq!(setting_off, 0);
    assert_eq!(setting_on, 1 << 14);
    // Without the buffer the counts differ only by the few steps that turn it on.
    assert!(
        steps_on > steps_off + steps_off / 10,
        "{steps_on} steps with the buffer, {steps_off} without"
    );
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

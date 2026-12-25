//! Runs the MIT-licensed jsmolka/gba-tests ROMs vendored under `tests/fixtures/gba-tests`.
//!
//! Each ROM ends in an ARM `B .` idle loop with the number of the first failed
//! test in its result register (0 when every test passed): r12 for the ARM-state
//! suites and r7 for `thumb.gba`.

mod common;

use pecten::{GbaCore, SCREEN_WIDTH, StateError};

const IDLE_LOOP: u32 = 0xEAFF_FFFE;
const STEP_LIMIT: u32 = 2_000_000;
/// FNV-1a hash of the RGBA frame showing "All tests passed" in Mode 4.
const PASSED_SCREEN_HASH: u64 = 0xe5ab_36d2_fca9_6065;
const FRAMES_TO_RESULT_SCREEN: usize = 10;

fn run_until_idle(rom: &[u8], result_register: usize) -> Result<u32, String> {
    let mut core = GbaCore::new();
    core.load_rom(rom).map_err(|error| error.to_string())?;

    for _ in 0..STEP_LIMIT {
        let pc = core.cpu.registers[15];
        if !core.cpu.is_thumb() && core.memory.read_u32(pc) == IDLE_LOOP {
            return Ok(core.cpu.registers[result_register]);
        }
        core.cpu
            .step_with_cycles(&mut core.memory)
            .map_err(|error| error.to_string())?;
    }
    Err(format!(
        "did not reach the idle loop within {STEP_LIMIT} steps (pc=0x{:08X})",
        core.cpu.registers[15]
    ))
}

fn assert_passes(name: &str, rom: &[u8], result_register: usize) {
    match run_until_idle(rom, result_register) {
        Ok(0) => {}
        Ok(failed) => panic!("{name}: failed test {failed}"),
        Err(error) => panic!("{name}: {error}"),
    }
}

#[test]
fn jsmolka_arm_suite_passes() {
    assert_passes("arm.gba", include_bytes!("fixtures/gba-tests/arm.gba"), 12);
}

#[test]
fn jsmolka_thumb_suite_passes() {
    assert_passes(
        "thumb.gba",
        include_bytes!("fixtures/gba-tests/thumb.gba"),
        7,
    );
}

#[test]
fn jsmolka_memory_suite_passes() {
    assert_passes(
        "memory.gba",
        include_bytes!("fixtures/gba-tests/memory.gba"),
        12,
    );
}

fn frame_hash(frame: &[u8]) -> u64 {
    frame.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

/// Boots through the same frame API the browser uses and checks the rendered result screen.
fn assert_renders_passed_screen(name: &str, rom: &[u8]) {
    let mut core = GbaCore::new();
    core.load_rom(rom).unwrap();
    let mut frame = Vec::new();
    for _ in 0..FRAMES_TO_RESULT_SCREEN {
        frame = core
            .step_frame()
            .unwrap_or_else(|error| panic!("{name}: {error}"));
    }

    // White background with black text confined to the 8-pixel line drawn at y = 76.
    let text_pixels: Vec<(usize, usize)> = frame
        .chunks_exact(4)
        .enumerate()
        .filter(|(_, pixel)| *pixel != [255, 255, 255, 255])
        .map(|(index, _)| (index % SCREEN_WIDTH, index / SCREEN_WIDTH))
        .collect();
    assert!(!text_pixels.is_empty(), "{name}: blank screen");
    assert!(
        text_pixels
            .iter()
            .all(|&(x, y)| (56..184).contains(&x) && (76..84).contains(&y)),
        "{name}: pixels outside the result text line"
    );
    assert_eq!(
        frame_hash(&frame),
        PASSED_SCREEN_HASH,
        "{name}: result screen differs"
    );
}

#[test]
fn jsmolka_suites_render_the_passed_screen_in_mode4() {
    assert_renders_passed_screen("arm.gba", include_bytes!("fixtures/gba-tests/arm.gba"));
    assert_renders_passed_screen("thumb.gba", include_bytes!("fixtures/gba-tests/thumb.gba"));
    assert_renders_passed_screen(
        "memory.gba",
        include_bytes!("fixtures/gba-tests/memory.gba"),
    );
}

/// Pausing is not calling `step_frame`: the core never reads a wall clock, so a run that is
/// paused and resumed must match an uninterrupted run exactly, frame for frame.
#[test]
fn paused_and_resumed_run_matches_an_uninterrupted_run() {
    let rom = include_bytes!("fixtures/gba-tests/arm.gba");
    let mut uninterrupted = GbaCore::new();
    uninterrupted.load_rom(rom).unwrap();
    let mut paused = GbaCore::new();
    paused.load_rom(rom).unwrap();

    let mut expected = Vec::new();
    for _ in 0..FRAMES_TO_RESULT_SCREEN {
        expected.push(uninterrupted.step_frame().unwrap());
    }
    let mut resumed = Vec::new();
    for frame in 0..FRAMES_TO_RESULT_SCREEN {
        if frame == 4 {
            // A paused browser keeps forwarding key releases but does not step.
            paused.set_pressed_keys(0);
        }
        resumed.push(paused.step_frame().unwrap());
    }

    assert_eq!(resumed, expected);
    assert_eq!(paused.cpu.registers, uninterrupted.cpu.registers);
    assert_eq!(
        paused.memory.vblanks_started(),
        FRAMES_TO_RESULT_SCREEN as u64
    );
}

/// Runs `frames` frames and returns every frame plus all audio produced.
fn record(core: &mut GbaCore, frames: usize) -> (Vec<Vec<u8>>, Vec<i16>) {
    let mut video = Vec::new();
    let mut audio = Vec::new();
    for _ in 0..frames {
        video.push(core.step_frame().unwrap());
        audio.extend(core.memory.apu.take_samples());
    }
    (video, audio)
}

/// A state restored into a fresh core must replay exactly like the original run: any
/// machine state the format misses would make the two diverge.
#[test]
fn save_state_restored_in_a_new_core_replays_identically() {
    let rom = include_bytes!("fixtures/gba-tests/arm.gba");
    let mut original = GbaCore::new();
    original.load_rom(rom).unwrap();
    record(&mut original, 3);
    let state = original.save_state();
    let expected = record(&mut original, FRAMES_TO_RESULT_SCREEN);

    let mut restored = GbaCore::new();
    restored.load_rom(rom).unwrap();
    record(&mut restored, 1);
    restored.load_state(&state).unwrap();

    assert_eq!(record(&mut restored, FRAMES_TO_RESULT_SCREEN), expected);
    assert_eq!(restored.cpu.registers, original.cpu.registers);
}

/// Selects cartridge timing, then counts in r0 and shows the count as the backdrop color, so both
/// the picture and the count depend on how long cartridge code takes.
fn counting_rom(waitcnt: u8) -> Vec<u8> {
    common::arm_rom(&[
        0xE3A0_1301,                      // MOV r1, #0x04000000
        0xE281_1F81,                      // ADD r1, r1, #0x204
        0xE3A0_2000 | u32::from(waitcnt), // MOV r2, #waitcnt
        0xE1C1_20B0,                      // STRH r2, [r1]        (WAITCNT)
        0xE3A0_3405,                      // MOV r3, #0x05000000
        0xE280_0001,                      // loop: ADD r0, r0, #1
        0xE1C3_00B0,                      // STRH r0, [r3]
        0xEAFF_FFFC,                      // B loop
    ])
}

fn count_after_five_frames(core: &mut GbaCore) -> u32 {
    record(core, 5);
    core.cpu.registers[0]
}

#[test]
fn save_state_restored_in_a_new_core_replays_with_its_cartridge_timing() {
    const FASTER: u8 = 0x14; // first window: 3 and 1 wait states instead of 4 and 2
    let rom = counting_rom(FASTER);
    let mut original = GbaCore::new();
    original.load_rom(&rom).unwrap();
    record(&mut original, 2);
    let state = original.save_state();
    let expected = record(&mut original, 3);

    // This core has only seen the reset value of WAITCNT when it loads the state.
    let mut restored = GbaCore::new();
    restored.load_rom(&rom).unwrap();
    restored.load_state(&state).unwrap();
    assert!(
        record(&mut restored, 3) == expected,
        "frames or audio differ after the restore"
    );
    assert_eq!(restored.cpu.registers, original.cpu.registers);

    // The count does depend on the setting, so the comparison above can fail.
    let mut slower = GbaCore::new();
    slower.load_rom(&counting_rom(0)).unwrap();
    assert!(count_after_five_frames(&mut slower) < original.cpu.registers[0]);
}

/// The prefetch buffer carries over between instructions. This saves a state at every point of a
/// loop, so the buffer is empty in some, partly filled in others, and in the middle of a read.
#[test]
fn a_state_taken_while_the_prefetch_buffer_fills_replays_identically() {
    let rom = common::arm_rom(&[
        0xE3A0_1301, // MOV r1, #0x04000000
        0xE281_1F81, // ADD r1, r1, #0x204
        0xE3A0_2901, // MOV r2, #0x4000            (prefetch on, reset wait states)
        0xE1C1_20B0, // STRH r2, [r1]              (WAITCNT)
        0xE3A0_3405, // MOV r3, #0x05000000
        0xE3E0_5102, // MVN r5, #0x80000000        (a slow multiplier)
        0xE280_0001, // loop: ADD r0, r0, #1
        0xE0A7_6590, // UMLAL r6, r7, r0, r5       (6 internal cycles)
        0xE1C3_00B0, // STRH r0, [r3]              (show the count as the backdrop color)
        0xEAFF_FFFB, // B loop
    ]);
    const SETUP_STEPS: u32 = 7; // the entry branch and six instructions
    let next_steps = |core: &mut GbaCore| {
        [(); 8].map(|_| core.cpu.step_with_cycles(&mut core.memory).unwrap())
    };
    for steps in SETUP_STEPS..SETUP_STEPS + 8 {
        let mut original = GbaCore::new();
        original.load_rom(&rom).unwrap();
        original.cpu.run_steps(&mut original.memory, steps).unwrap();
        let state = original.save_state();
        let mut restored = GbaCore::new();
        restored.load_rom(&rom).unwrap();
        restored.load_state(&state).unwrap();

        assert_eq!(
            next_steps(&mut restored),
            next_steps(&mut original),
            "cycles after a state taken at step {steps}"
        );
        assert!(
            record(&mut restored, 3) == record(&mut original, 3),
            "frames or audio after a state taken at step {steps}"
        );
        assert_eq!(restored.cpu.registers, original.cpu.registers);
        assert!(restored.save_state() == original.save_state(), "step {steps}");
    }
}

#[test]
fn a_state_with_the_reset_timing_replaces_a_faster_one() {
    let rom = counting_rom(0x14);
    let mut original = GbaCore::new();
    original.load_rom(&rom).unwrap();
    let state = original.save_state();
    let expected = record(&mut original, 3);

    let mut restored = GbaCore::new();
    restored.load_rom(&rom).unwrap();
    record(&mut restored, 2);
    restored.load_state(&state).unwrap();
    assert!(record(&mut restored, 3) == expected);
    assert_eq!(restored.cpu.registers, original.cpu.registers);
}

#[test]
fn loading_a_cartridge_restores_the_reset_timing() {
    let mut fresh = GbaCore::new();
    // This ROM never writes WAITCNT, so a leftover setting would show.
    let silent = common::arm_rom(&[
        0xE3A0_3405, // MOV r3, #0x05000000
        0xE280_0001, // loop: ADD r0, r0, #1
        0xE1C3_00B0, // STRH r0, [r3]
        0xEAFF_FFFC, // B loop
    ]);
    fresh.load_rom(&silent).unwrap();

    let mut reused = GbaCore::new();
    reused.load_rom(&counting_rom(0x14)).unwrap();
    record(&mut reused, 2);
    reused.load_rom(&silent).unwrap();
    assert_eq!(
        count_after_five_frames(&mut reused),
        count_after_five_frames(&mut fresh)
    );
}

/// The BIOS is read-protected: cartridge code reads the last opcode the BIOS fetched, which
/// depends on what ran before the state was saved.
#[test]
fn save_state_restored_in_a_new_core_replays_protected_bios_reads() {
    let rom = common::arm_rom(&[
        0xE3A0_0001,    // MOV r0, #1
        0xE3A0_1001,    // MOV r1, #1
        0xEF06_0000,    // SWI 0x06                    (Div, changes the latch)
        0xE3A0_2000,    // MOV r2, #0
        0xE3A0_3405,    // MOV r3, #0x05000000
        0xE592_1000,    // loop: LDR r1, [r2]          (protected BIOS read)
        0xE1C3_10B0,    // STRH r1, [r3]               (show it as the backdrop color)
        0xEAFF_FFFC,    // B loop
    ]);
    let mut original = GbaCore::new();
    original.load_rom(&rom).unwrap();
    record(&mut original, 2);
    let state = original.save_state();
    let expected = record(&mut original, 3);
    assert_eq!(original.cpu.registers[1], 0xE3A0_2004);

    // No frame runs before the load, so this core has not called the BIOS itself.
    let mut restored = GbaCore::new();
    restored.load_rom(&rom).unwrap();
    restored.load_state(&state).unwrap();

    assert!(
        record(&mut restored, 3) == expected,
        "frames or audio differ after the restore"
    );
    assert_eq!(restored.cpu.registers, original.cpu.registers);
}

#[test]
fn save_state_errors_leave_the_running_core_unchanged() {
    let arm = include_bytes!("fixtures/gba-tests/arm.gba");
    let thumb = include_bytes!("fixtures/gba-tests/thumb.gba");
    let mut other = GbaCore::new();
    other.load_rom(thumb).unwrap();
    let other_state = other.save_state();
    let mut core = GbaCore::new();
    core.load_rom(arm).unwrap();
    record(&mut core, 2);
    let state = core.save_state();
    let before = core.save_state();

    assert_eq!(
        core.load_state(&other_state),
        Err(StateError::DifferentCartridge)
    );
    assert_eq!(
        core.load_state(&state[..state.len() - 1]),
        Err(StateError::Truncated)
    );
    assert_eq!(core.load_state(b"not a state"), Err(StateError::NotAState));
    // Version 1 states have no BIOS latch, and version 2 states no prefetch buffer.
    for found in [1u32, 2] {
        let mut previous = state.clone();
        previous[8..12].copy_from_slice(&found.to_le_bytes());
        let error = core.load_state(&previous).unwrap_err();
        assert_eq!(
            error,
            StateError::UnsupportedVersion {
                found,
                supported: 3
            }
        );
        assert_eq!(
            error.to_string(),
            format!("save state version {found} is not supported (this build reads version 3)")
        );
    }
    let mut future = state.clone();
    future[8..12].copy_from_slice(&99u32.to_le_bytes());
    assert!(matches!(
        core.load_state(&future),
        Err(StateError::UnsupportedVersion { found: 99, .. })
    ));
    assert_eq!(
        core.save_state(),
        before,
        "failed loads must not change the core"
    );
}

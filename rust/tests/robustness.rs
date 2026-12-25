//! Hostile-input checks for the browser-facing API.
//!
//! The release build uses `panic = "abort"`, so a panic in the core kills the WASM instance
//! and the page with it. Arbitrary cartridges, register writes, and save-state bytes must
//! only ever produce `Err` values. These tests drive the core with seeded pseudo-random input
//! (no external crates, fully reproducible) and report the seed of any panic.
//!
//! The default case counts keep `cargo test` fast. For a deeper search, multiply them:
//! `GBA_FUZZ_SCALE=50 RUSTFLAGS="-C overflow-checks=on" cargo test --release --test robustness`.

mod clock_port;
mod common;

use common::arm_rom;
use pecten::{GbaCore, StateError, WAITCNT_ADDR};
use std::panic::{AssertUnwindSafe, catch_unwind};

/// `B .`, so frames advance while devices run on the written state.
const ENDLESS_LOOP: u32 = 0xEAFF_FFFE;
const FRAMES_PER_CASE: usize = 2;

/// xorshift64*: small, deterministic, and good enough to spread bits across opcodes.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn next_u32(&mut self) -> u32 {
        (self.next_u64() >> 32) as u32
    }

    fn below(&mut self, bound: usize) -> usize {
        (self.next_u64() % bound as u64) as usize
    }
}

/// A valid header followed by `body_size` random bytes, where execution starts.
fn random_cartridge(rng: &mut Rng, body_size: usize) -> Vec<u8> {
    let mut rom = arm_rom(&[]);
    rom.extend((0..body_size).map(|_| rng.next_u64() as u8));
    rom
}

/// Runs `case` for every seed and fails with the seeds that panicked.
fn assert_no_panics(cases: u64, case: impl Fn(&mut Rng)) {
    let scale: u64 = std::env::var("GBA_FUZZ_SCALE")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(1);
    let failures: Vec<u64> = (0..cases * scale)
        .filter(|&seed| catch_unwind(AssertUnwindSafe(|| case(&mut Rng::new(seed)))).is_err())
        .collect();
    assert!(failures.is_empty(), "panicked for seeds {failures:?}");
}

fn run_frames(core: &mut GbaCore, rng: &mut Rng) {
    for _ in 0..FRAMES_PER_CASE {
        core.set_pressed_keys(rng.next_u32() as u16 & 0x3FF);
        if core.step_frame().is_err() {
            return;
        }
        let _ = core.memory.apu.take_samples();
    }
}

#[test]
fn random_cartridge_code_never_panics() {
    assert_no_panics(48, |rng| {
        let mut core = GbaCore::new();
        let size = 0x400 << rng.below(6);
        core.load_rom(&random_cartridge(rng, size)).unwrap();
        run_frames(&mut core, rng);
    });
}

#[test]
fn random_io_and_memory_writes_never_panic() {
    assert_no_panics(24, |rng| {
        let mut core = GbaCore::new();
        core.load_rom(&arm_rom(&[ENDLESS_LOOP])).unwrap();
        for _ in 0..4096 {
            // Mostly I/O registers, where device side effects live; the rest anywhere.
            let address = if rng.below(4) != 0 {
                0x0400_0000 | rng.below(0x400) as u32
            } else {
                rng.next_u32()
            };
            match rng.below(3) {
                0 => core.memory.write_u8(address, rng.next_u32() as u8),
                1 => core.memory.write_u16(address, rng.next_u32() as u16),
                _ => core.memory.write_u32(address, rng.next_u32()),
            }
            let _ = core.memory.read_u32(rng.next_u32());
        }
        run_frames(&mut core, rng);
    });
}

#[test]
fn corrupted_save_states_are_rejected_without_panicking() {
    let rom = include_bytes!("fixtures/gba-tests/arm.gba");
    let mut source = GbaCore::new();
    source.load_rom(rom).unwrap();
    for _ in 0..2 {
        source.step_frame().unwrap();
    }
    let state = source.save_state();

    assert_no_panics(64, |rng| {
        let mut core = GbaCore::new();
        core.load_rom(rom).unwrap();
        let mut corrupted = state.clone();
        match rng.below(3) {
            0 => corrupted.truncate(rng.below(state.len())),
            1 => {
                for _ in 0..1 + rng.below(16) {
                    let index = rng.below(corrupted.len());
                    corrupted[index] = rng.next_u64() as u8;
                }
            }
            _ => {
                // Overwrite a 4-byte window with an extreme value, the shape of a bad length
                // or index field.
                let index = rng.below(corrupted.len() - 4);
                let value = [0, u32::MAX, 0x8000_0000, rng.next_u32()][rng.below(4)];
                corrupted[index..index + 4].copy_from_slice(&value.to_le_bytes());
            }
        }
        // Accepted or not, the core must keep running afterwards.
        let _ = core.load_state(&corrupted);
        run_frames(&mut core, rng);
    });
}

fn clock_cartridge() -> Vec<u8> {
    let mut rom = arm_rom(&[ENDLESS_LOOP]);
    rom.extend_from_slice(b"SIIRTC_V001");
    rom
}

/// Random halfword, word, and byte accesses to the clock port, mostly with the chip selected so
/// that transfers get past the command, under arbitrary host times and offsets.
fn poke_clock_port(core: &mut GbaCore, rng: &mut Rng, accesses: usize) {
    for _ in 0..accesses {
        let address = 0x0800_00C0 + rng.below(12) as u32;
        match rng.below(64) {
            0 => core.set_local_time(rng.next_u64() as i64 >> rng.below(64)),
            1 => core.load_clock_offset(rng.next_u64() as i64 >> rng.below(64)),
            2 => core.memory.write_u32(address, rng.next_u32()),
            3 => core.memory.write_u8(address, rng.next_u32() as u8),
            4 => core.memory.write_u16(address, rng.next_u32() as u16),
            // A read or write command with the right fixed code, then random parameter bits.
            5 => clock_port::begin(core, 0x60 | rng.below(16) as u8),
            _ => core.memory.write_u16(clock_port::DATA, clock_port::CS | rng.below(4) as u16),
        }
        let _ = core.memory.read_u32(address);
    }
}

#[test]
fn random_clock_port_writes_never_panic() {
    assert_no_panics(64, |rng| {
        let mut core = GbaCore::new();
        core.load_rom(&clock_cartridge()).unwrap();
        poke_clock_port(&mut core, rng, 4096);
        run_frames(&mut core, rng);
    });
}

/// The clock is a few bytes of a large state, so this finds them and corrupts only those.
#[test]
fn corrupted_clock_states_never_panic() {
    let rom = clock_cartridge();
    let state_after = |accesses| {
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();
        poke_clock_port(&mut core, &mut Rng::new(1), accesses);
        core.save_state()
    };
    let untouched = state_after(0);
    let changed: Vec<usize> = (1..500)
        .flat_map(|accesses| {
            let state = state_after(accesses);
            (0..state.len()).filter(|&i| state[i] != untouched[i]).collect::<Vec<_>>()
        })
        .collect();
    let (first, last) = (*changed.iter().min().unwrap(), *changed.iter().max().unwrap());
    assert!(last - first < 32, "only the clock differs");

    assert_no_panics(512, |rng| {
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();
        let mut corrupted = untouched.clone();
        for _ in 0..1 + rng.below(8) {
            corrupted[first + rng.below(last - first + 1)] = rng.next_u64() as u8;
        }
        let _ = core.load_state(&corrupted);
        poke_clock_port(&mut core, rng, 256);
    });
}

/// Bits of `WAITCNT` that select wait states, and the one that turns the prefetch buffer on.
const WAIT_STATES: u32 = 0x07FF;
const PREFETCH: u32 = 0x4000;

fn next_is_bios_call(core: &GbaCore) -> bool {
    let pc = core.cpu.registers[15];
    if core.cpu.is_thumb() {
        core.memory.read_u16(pc & !1) >> 8 == 0xDF
    } else {
        core.memory.read_u32(pc & !3) >> 24 & 0xF == 0xF
    }
}

/// Runs code from anywhere in the cartridge, its ends included, on registers that point into every
/// region, while `WAITCNT` changes. The buffer is mostly on.
#[test]
fn random_waitcnt_values_with_the_prefetch_buffer_on_never_panic() {
    assert_no_panics(48, |rng| {
        let mut core = GbaCore::new();
        core.load_rom(&random_cartridge(rng, 0x8000)).unwrap();
        for _ in 0..512 {
            let off = rng.below(8) == 0;
            let waitcnt = rng.next_u32() & WAIT_STATES | if off { 0 } else { PREFETCH };
            core.memory.write_u16(WAITCNT_ADDR, waitcnt as u16);
            for register in &mut core.cpu.registers[..15] {
                *register = (rng.below(16) as u32) << 24 | rng.next_u32() & 0xFFFF;
            }
            // One in four starts at the end of a window, where the image has run out: 0xFFFF, which
            // Thumb state runs as the second half of BL.
            let window = 0x0800_0000 + (rng.below(3) as u32) * 0x0200_0000;
            let offset = match rng.below(4) {
                0 => 0x01FF_FFF0 + rng.below(16) as u32,
                _ => rng.below(0x8000) as u32,
            };
            core.cpu.registers[15] = window + offset;
            core.cpu.cpsr = 0x1F | (rng.below(2) as u32) << 5;
            for _ in 0..16 {
                // BIOS services take a length from any register, so random ones run for seconds.
                if next_is_bios_call(&core) || core.cpu.step(&mut core.memory).is_err() {
                    break;
                }
            }
            // A state from any of these points is one the core takes back.
            if rng.below(64) == 0 {
                let state = core.save_state();
                core.load_state(&state).unwrap();
            }
        }
    });
}

/// A running prefetch buffer as a state keeps it: a byte that says it runs, the address, the
/// halfwords held, and the cycles left on a read.
fn saved_buffer(address: u32, held: u8, cycles_left: u8) -> [u8; 7] {
    let [a, b, c, d] = address.to_le_bytes();
    [1, a, b, c, d, held, cycles_left]
}

/// A core whose prefetch buffer runs, and where a state of it keeps the [`saved_buffer`].
fn core_with_running_buffer() -> (GbaCore, usize) {
    let mut core = GbaCore::new();
    core.load_rom(&arm_rom(&[
        0xE1A0_0000, // loop: NOP
        0xE1A0_0000, // NOP
        0xE0A7_6590, // UMLAL r6, r7, r0, r5 (6 internal cycles)
        0xEAFF_FFFB, // B loop
    ]))
    .unwrap();
    core.memory.write_u16(WAITCNT_ADDR, PREFETCH as u16);
    core.cpu.registers[5] = 0x7FFF_FFFF;
    core.cpu.run_steps(&mut core.memory, 4).unwrap(); // the entry branch, the NOPs, the UMLAL

    // The multiply waited 6 cycles for two reads of 3. Its fetch, the next opcode but two, took a
    // cycle of the next read.
    let next = core.cpu.registers[15] + 12;
    let buffer = saved_buffer(next, 0, 2);
    let state = core.save_state();
    let mut found = (0..400).filter(|&offset| state[offset..].starts_with(&buffer));
    let offset = found.next().expect("the state holds the buffer");
    assert_eq!(found.next(), None);
    (core, offset)
}

#[test]
fn states_with_an_impossible_prefetch_buffer_are_refused() {
    let (mut core, offset) = core_with_running_buffer();
    let state = core.save_state();
    let mut load = |address: u32, held: u8, cycles_left: u8| {
        let mut changed = state.clone();
        let buffer = saved_buffer(address, held, cycles_left);
        changed[offset..offset + buffer.len()].copy_from_slice(&buffer);
        let result = core.load_state(&changed);
        if result.is_err() {
            assert!(core.save_state() == state, "a refused state changes nothing");
        } else {
            core.load_state(&state).unwrap();
        }
        result
    };
    const ROM: u32 = 0x0800_0100;
    for (address, held, cycles_left) in [
        (ROM, 0, 3),
        (ROM, 7, 1),
        (ROM, 8, 0),
        (0x0A00_0100, 0, 5),
        (0x0C00_0100, 0, 9),
        (0x0802_0000, 0, 9), // a 128 KiB block, whose first halfword is non-sequential
        (0x0801_FFFE, 1, 9),
        (0x0E00_0000, 0, 9), // after the last opcode of the cartridge
    ] {
        let case = format!("{address:#010X}, {held}, {cycles_left}");
        assert_eq!(load(address, held, cycles_left), Ok(()), "{case}");
    }
    for (address, held, cycles_left) in [
        (ROM + 1, 0, 3), // between two halfwords
        (0, 0, 1),       // outside cartridge ROM
        (0x0300_0100, 0, 1),
        (0x0800_0000, 0, 3), // no opcode in ROM comes before it
        (0x0E00_0002, 0, 5),
        (u32::MAX - 1, 0, 1),
        (ROM, 9, 0), // more than it can hold
        (ROM, 255, 1),
        (ROM, 8, 1), // a full buffer does not read
        (ROM, 0, 0), // one with space always does
        (ROM, 0, 4), // longer than any setting makes a read
        (0x0A00_0100, 0, 6),
        (0x0C00_0100, 0, 10),
        (0x0802_0000, 0, 10),
        (ROM, 3, 255),
    ] {
        assert_eq!(
            load(address, held, cycles_left),
            Err(StateError::Invalid("prefetch buffer")),
            "{address:#010X}, {held}, {cycles_left}"
        );
    }
}

/// The buffer is a few bytes of a large state, so this corrupts only those.
#[test]
fn corrupted_prefetch_buffer_states_never_panic() {
    let (source, offset) = core_with_running_buffer();
    let state = source.save_state();
    assert_no_panics(512, |rng| {
        let mut core = source.clone();
        let mut corrupted = state.clone();
        let buffer = &mut corrupted[offset..offset + saved_buffer(0, 0, 0).len()];
        if rng.below(2) == 0 {
            for _ in 0..1 + rng.below(3) {
                buffer[rng.below(buffer.len())] = rng.next_u64() as u8;
            }
        } else {
            // Values near the limits, most of which are accepted.
            let window = 0x0800_0000 + (rng.below(3) as u32) * 0x0200_0000;
            let block = rng.below(0x100) as u32 * 0x2_0000;
            let address = window + block + 0x100 - 2 * rng.below(0x100) as u32;
            let (held, cycles_left) = (rng.below(10) as u8, rng.below(11) as u8);
            buffer.copy_from_slice(&saved_buffer(address, held, cycles_left));
        }
        let _ = core.load_state(&corrupted);
        let waitcnt = PREFETCH | rng.next_u32() & WAIT_STATES;
        core.memory.write_u16(WAITCNT_ADDR, waitcnt as u16);
        run_frames(&mut core, rng);
    });
}

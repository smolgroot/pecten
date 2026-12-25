# Testing Strategy

The Rust core follows a small, explicit testing strategy tuned for emulator work.

## Principles

- verify each subsystem with a narrow unit test
- keep tests deterministic and pure
- prefer byte-accurate checks over broad assertions
- validate rendering state before integrating with the browser

## Current coverage

Unit tests live next to the code in `rust/src`. They cover the memory map, I/O devices (display status, interrupts, timers, keypad, DMA), CPU instructions and ARM7TDMI edge cases, IRQ entry and return through the [HLE BIOS](./bios.md), BIOS services, cartridge header validation and backup memory, the renderers ([GPU Core](./gpu-core.md#test-coverage)), the APU, and save-state round trips.

`rust/tests/clock_chip.rs` drives the [cartridge clock](./memory-map.md#cartridge-clock) through cartridge memory, as a game does: the port by every access path, the serial protocol, dates at month ends, leap days, and midnight, setting the clock with valid and invalid data, the offset the host stores, and a small program that replays from states taken during a transfer.

Two generated fixtures in `rust/src/lib.rs` exercise the boot path. `generated_arm_mode3_startup_fixture` branches past the header, writes a red Mode 3 pixel, and enables BG2. The halt fixture checks that `SWI Halt` wakes on the exact VBlank request.

`rust/tests/bench_workloads.rs` checks the workloads of the [speed benchmark](./performance.md#workloads).

## External test ROMs

`rust/tests/gba_tests.rs` runs `arm.gba`, `thumb.gba`, and `memory.gba` from [jsmolka/gba-tests](https://github.com/jsmolka/gba-tests) (MIT; commit `a7113b6`). The binaries and license are vendored in `rust/tests/fixtures/gba-tests/`. Each ROM ends in an ARM `B .` loop with the first failed test number in `r12`, or in `r7` for `thumb.gba`. The harness requires `0`, then boots each ROM through `step_frame` and checks the rendered Mode 4 "All tests passed" screen.

`bios.gba` is not vendored. It checks values read from the real BIOS image, which an HLE BIOS cannot reproduce.

## mGBA suite

`rust/tests/mgba_suite.rs` scores [mgba-emu/suite](https://github.com/mgba-emu/suite) (MIT; commit `e694203`). The binary, license, and the exact build command are in `rust/tests/fixtures/mgba-suite/`. The project publishes no release, so the ROM is built with its devkitARM Docker image. The baselines apply to the vendored binary.

The ROM has a menu and no run-all mode. For each suite the harness boots a fresh core with the opt-in [mGBA debug-log device](./memory-map.md#mgba-debug-log) enabled, presses DOWN to reach the suite and A to run it, and steps frames until the suite logs `END: <passed>/<total>`. Every suite finishes within about 220 frames; the budget is 1,000 and the whole file takes seconds in release mode. Each suite is its own `#[test]`.

The counts are a ratchet. A suite fails when its count drops below its `baseline` in the table at the top of the file, and when the total it reports changes. When a count rises, the test prints a reminder (visible with `--nocapture`); raise the baseline in the same change that improved it. A suite that ends in a core error or never logs `END:` scores 0, and the output names the error.

| Suite | Baseline | Total | Notes |
| --- | ---: | ---: | --- |
| Memory | 1374 | 1552 | |
| I/O read | 52 | 130 | |
| Timing | 1604 | 2020 | All 1540 CPU and C loop results pass: 616 from ROM with the [prefetch buffer](./memory-map.md#prefetch-buffer) on, 616 from ROM with it off, and 308 from work RAM. The other 64 passes are DMA results. The 416 failures are [listed below](#timing-failures). |
| Timer count-up | 353 | 936 | |
| Timer IRQ | 0 | 90 | |
| Shifter | 140 | 140 | |
| Carry | 93 | 93 | |
| Multiply long | 52 | 72 | |
| BIOS math | 384 | 615 | Every remaining failure is in `ArcTan2`. |
| DMA | 1092 | 1244 | |
| SIO register R/W | 65 | 90 | |
| SIO timing | 0 | 4 | Serial hardware is not implemented (LINK-01). |
| Misc. edge case | 3 | 12 | |

The suite's last menu entry, Video, has no automatic run: it logs nothing and reports no count, so it is not scored. Its screens can only be judged by eye.

### Timing failures

| Group | Failures | Cause |
| --- | ---: | --- |
| DMA | 256 | Transfers have a flat cost, with no wait states or start-up delay ([DMA](./memory-map.md#dma)). |
| BIOS services (`Div`, `Sqrt`, `ArcTan`, `CpuSet`) | 140 | Their cost is an estimate ([HLE BIOS](./bios.md#timing)). |
| Calibration | 20 | Off by a constant, which the suite subtracts from every other result. The timer start delay is a likely cause, not a confirmed one. |

### Other failures

Reasons for the individual failures of the other suites have not been triaged; a suite that fails here is a lead, not a diagnosis. The suite checks some values only the real BIOS produces, so a full score is not expected under HLE.

## Robustness

The release build aborts on panic, which kills the WASM instance, so hostile input must only ever produce errors. `rust/tests/robustness.rs` drives the core with seeded pseudo-random input: random code behind a valid header, random I/O, memory, and cartridge clock writes, random `WAITCNT` values with the prefetch buffer on, and truncated or corrupted save states, with cases that corrupt only the clock or the prefetch buffer. Any panic fails the test with its seed. For a deeper search, scale the case counts and enable overflow checks:

```sh
GBA_FUZZ_SCALE=50 RUSTFLAGS="-C overflow-checks=on" cargo test --release --test robustness
```

## Frontend tests

`pnpm test` runs Vitest, in jsdom unless a file says otherwise, over `src/**/*.test.{ts,tsx}`: keyboard and touch input (`keypad.test.ts`, `TouchControls.test.tsx`), the audio worklet and output lifecycle (`audio.test.ts`), stored saves and their clock setting (`backupStorage.test.ts`, on an in-memory stand-in for IndexedDB), the ROM library and the merging of its duplicates (`useLibrary.test.tsx`, `lastPlayed.test.tsx`), the My Library page (`LibraryPage.test.tsx`, and `libraryView.test.ts` for searching, filtering, and sorting), deleting a game that is still loaded (`deleteLoadedGame.test.tsx`), play time (`playStats.test.ts`), covers kept for offline use (`coverCache.test.ts`), and the home page cover flow (`coverFlowMotion.test.ts` for the scrolling physics, `featuredGames.test.ts` for matching library ROMs to featured cartridges).

## Commercial ROMs

Commercial ROMs must never be added to the repository; `rom/` is git-ignored for local experiments. Passing tests do not imply that any commercial game boots.

### Smoke run

`rust/examples/smoke.rs` runs every `.gba` file in a directory headlessly, so crashes in real games show up without committing a ROM:

```sh
cd rust
cargo run --release --example smoke -- ../rom 600
```

Each ROM runs for the given number of frames (default 600) with a fixed input script (Start held for 4 frames and A for 4 frames in every 60). One table row per ROM reports the first core error and its frame, whether any frame differs from the first, the share of non-zero audio samples, the detected backup type, and speed relative to real time. Everything except speed is deterministic, so `--no-speed` produces output to diff between commits. The tool only reads from the given directory and writes nothing.

A row describes one scripted run: no error and a changing frame do not mean a game is playable, so do not record results for commercial titles as compatibility claims.

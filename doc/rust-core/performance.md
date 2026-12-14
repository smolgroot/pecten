# Performance

Accuracy work makes the emulator slower. The benchmark shows by how much: it runs fixed workloads natively and in the browser, and this page holds the baseline to compare with.

## Running the benchmark

```sh
pnpm run bench:native
pnpm run bench:browser
```

Run the native benchmark first: it writes the ROMs and its own results to `rust/target/bench/`, and the browser benchmark reads both. The browser benchmark needs an installed Chrome or Chromium (set `CHROME` to its path if it is not found). It builds the WASM module, opens `bench/index.html` from the dev server in headless Chrome, and measures at full speed and with the CPU slowed down 4×. The page is not part of the production build.

Both run every workload for 300 frames, 7 times, each from a fresh core. The browser adds one uncounted run first, while it compiles the module.

| Column | Meaning |
| --- | --- |
| `fps` | Emulated frames per second, median of the runs. Full speed is 59.73. |
| `spread` | Gap between the fastest and slowest run, as a share of the median. |
| `steps/frame` | CPU steps per frame: usually one instruction, sometimes a skipped wait. |
| `ns/step` | Time per CPU step, with drawing and audio included. Compare it only within one workload. |
| `of native` | Browser `fps` as a share of native `fps`. |

Read `fps` and `ns/step` together. With wait states, fewer instructions fit into a frame, so `fps` can rise while each step gets slower.

The benchmark does not run in CI, and a slowdown fails nothing: speeds vary too much between machines.

## Workloads

| Workload | What it runs |
| --- | --- |
| `arm-loop` | ARM code in IWRAM: ALU operations, shifts, a multiply, conditions, loads and stores |
| `thumb-loop` | Thumb code in the cartridge: ALU operations, calls with a stack frame, a multiply, loads and stores |
| `memory-copy` | Block copies from the cartridge to EWRAM, then halfword copies within EWRAM |
| `gba-tests-arm`, `gba-tests-thumb`, `gba-tests-memory`, `mgba-suite-menu` | The vendored [test ROMs](./testing-strategy.md#external-test-roms) |

The first three are generated programs that never wait, with a blank screen and no sound. They are a worst case for the CPU. `rust/tests/bench_workloads.rs` checks that idle-loop skipping never applies to them. The test ROMs soon reach a loop or a menu, so over 300 frames they mainly measure drawing.

## Baseline

Measured on 2026-12-14, before wait states (TIME-02) and the prefetch buffer (TIME-03). Both must report their effect on these numbers, measured before and after on the same machine.

Machine: Intel Core Ultra 5 228V laptop on battery, Linux 7.0, `powersave` governor, rustc 1.100.1, Chrome 159.

| Workload | Native fps | Native ns/step | Chrome fps | Chrome ns/step | Of native | Chrome 4× slowdown fps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 203.7 | 29.13 | 174.8 | 33.94 | 86% | **40.1** |
| `thumb-loop` | 262.9 | 26.46 | 200.3 | 34.72 | 76% | **46.2** |
| `memory-copy` | 302.6 | 31.04 | 248.6 | 37.78 | 82% | **57.1** |
| `gba-tests-arm` | 470.0 | 22.79 | 354.9 | 30.19 | 75% | 81.0 |
| `gba-tests-thumb` | 469.9 | 22.80 | 354.3 | 30.24 | 75% | 80.9 |
| `gba-tests-memory` | 470.2 | 22.79 | 356.1 | 30.08 | 76% | 81.0 |
| `mgba-suite-menu` | 846.3 | 40.41 | 606.1 | 56.44 | 72% | 140.6 |

Bold values are below full speed. The spread was at most 0.5% natively and 3.9% in Chrome. A second session on the same machine gave medians within 2% natively and 4% in Chrome, so treat smaller differences as noise.

The 4× slowdown is Chrome's stand-in for a mid-range phone. **No real phone was measured.** The generated programs miss full speed there, but they keep the CPU busier than a game that waits for VBlank, so this does not show that any particular game runs slowly.

## Profile

`arm-loop` has the lowest frame rate. This is where its time goes in the native build, with `thumb-loop` for comparison. The shares come from sampling the program counter every millisecond of CPU time over 4,000 frames (18,621 samples for `arm-loop`, 15,567 for `thumb-loop`). Inlined code counts toward the function it was written in. The WASM build was not profiled, and its shares may differ.

| Hot path | `arm-loop` | `thumb-loop` |
| --- | ---: | ---: |
| Advancing time: `MemoryMap::advance_video_cycles`, `Apu::timer_overflowed` | 28.9% | 33.7% |
| Counting cycles: `ThumbCpu::instruction_cycles` | 13.4% | 9.2% |
| ARM data processing: `ThumbCpu::arm_data_processing` | 12.8% | – |
| Idle-loop detection: `side_effect_free_instruction`, `track_idle_loop` | 9.4% | 7.2% |
| Memory reads, including opcode fetches: `read_u32`, `read_u16` | 7.4% | 9.2% |

Candidates for follow-up work, none of which may change emulated behavior:

1. **Advance time in batches.** Every step visits all four timers, the sound FIFOs, the audio clock, and the display clock, although most steps reach no event. In these programs the timers are off, yet `timer_overflowed` alone takes 5–7% to report that nothing overflowed. Adding up cycles until the next event would avoid this, but register reads in between must still see the exact time.
2. **Decode once.** `instruction_cycles`, `side_effect_free_instruction`, and the instruction itself each decode the same opcode. TIME-02 changes how cycles are counted, so do this with it or after it.
3. **Check for idle loops less often.** Every instruction is classified, but the result matters only while a loop is being tracked or when the instruction was a short backward branch.

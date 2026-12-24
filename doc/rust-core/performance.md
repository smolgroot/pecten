# Performance

Accuracy work makes the emulator slower. The benchmark shows by how much: it runs fixed workloads natively and in the browser, and this page holds the baseline to compare with.

## Running the benchmark

```sh
pnpm run bench:native
pnpm run bench:browser
```

`bench:browser` runs the native benchmark first and builds the WASM module, so the ratio to native always compares the same core. It then opens `bench/index.html` from the dev server in headless Chrome, and measures at full speed and with the CPU slowed down 4×. It needs an installed Chrome or Chromium (set `CHROME` to its path if it is not found). The page is not part of the production build.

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

The first three are generated programs that never wait, with a blank screen and no sound. They are a worst case for the CPU. `rust/tests/bench_workloads.rs` checks that idle-loop skipping never applies to them. The test ROMs soon reach a loop or a menu, so over 300 frames they mainly measure that:

- The three `gba-tests` ROMs end in a branch to itself. Idle-loop skipping does not cover that, so they measure a single instruction repeated, and their rows are nearly the same. Without drawing they still take 91% of the time, so a change there is mostly a change in CPU stepping.
- `mgba-suite-menu` draws the most, but it also takes 69% of its time without drawing.

## Baseline

Measured on 2026-12-14, before wait states (TIME-02) and the prefetch buffer (TIME-03). Both must report their effect on these numbers, measured before and after on the same machine.

Machine: Intel Core Ultra 5 228V laptop on battery, Linux 7.0, `powersave` governor, rustc 1.100.1, Chrome 159.

Native:

| Workload | fps | spread | steps/frame | ns/step |
| --- | ---: | ---: | ---: | ---: |
| `arm-loop` | 203.7 | 0.5% | 168,501 | 29.13 |
| `thumb-loop` | 262.9 | 0.5% | 143,764 | 26.46 |
| `memory-copy` | 302.6 | 0.2% | 106,454 | 31.04 |
| `gba-tests-arm` | 470.0 | 0.2% | 93,342 | 22.79 |
| `gba-tests-thumb` | 469.9 | 0.4% | 93,340 | 22.80 |
| `gba-tests-memory` | 470.2 | 0.2% | 93,338 | 22.79 |
| `mgba-suite-menu` | 846.3 | 0.4% | 29,236 | 40.41 |

Chrome, at full speed and with the 4× slowdown:

| Workload | fps | spread | ns/step | of native | 4×: fps | 4×: spread | 4×: ns/step |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 174.8 | 1.0% | 33.94 | 86% | **40.1** | 2.7% | 147.93 |
| `thumb-loop` | 200.3 | 1.6% | 34.72 | 76% | **46.2** | 0.5% | 150.43 |
| `memory-copy` | 248.6 | 0.5% | 37.78 | 82% | **57.1** | 2.0% | 164.64 |
| `gba-tests-arm` | 354.9 | 1.8% | 30.19 | 75% | 81.0 | 1.5% | 132.32 |
| `gba-tests-thumb` | 354.3 | 3.5% | 30.24 | 75% | 80.9 | 1.5% | 132.40 |
| `gba-tests-memory` | 356.1 | 2.7% | 30.08 | 76% | 81.0 | 3.7% | 132.21 |
| `mgba-suite-menu` | 606.1 | 3.9% | 56.44 | 72% | 140.6 | 3.8% | 243.30 |

Bold values are below full speed. Medians from other sessions on the same machine were within 2% natively and 4% in Chrome, so treat smaller differences as noise.

The 4× slowdown is Chrome's stand-in for a mid-range phone. **No real phone was measured.** The generated programs miss full speed there, but they keep the CPU busier than a game that waits for VBlank, so this does not show that any particular game runs slowly.

## Profile

`arm-loop` has the lowest frame rate. This is where its time goes in the native build, with `thumb-loop` for comparison:

| Hot path | `arm-loop` | `thumb-loop` |
| --- | ---: | ---: |
| Advancing time: `advance_video_cycles`, `timer_overflowed` | 28.1% | 29.8% |
| ARM data processing: `arm_data_processing` | 12.4% | – |
| Counting cycles: `instruction_cycles` | 12.3% | 9.7% |
| Idle-loop detection: `side_effect_free_instruction`, `track_idle_loop`, `idle_loop_skip` | 9.5% | 7.8% |
| Memory reads, including opcode fetches: `read_u32`, `read_u16` | 8.0% | 8.4% |

To repeat it, build the benchmark with line information and run one workload under a sampling profiler:

```sh
cd rust
CARGO_PROFILE_RELEASE_DEBUG=line-tables-only cargo build --release --example bench
perf record target/release/examples/bench 600 7 arm-loop
```

The shares above were not taken with `perf`, which was not available on this machine. A `SIGPROF` timer sampled the program counter instead (23,851 samples for `arm-loop`, 18,412 for `thumb-loop`), and `addr2line -i` resolved the inlined functions. Each share includes the helpers inlined into the named functions, so another profiler may group them differently. The WASM build was not profiled, and its shares may differ.

Candidates for follow-up work, none of which may change emulated behavior:

1. **Advance time in batches.** Every step visits all four timers, the sound FIFOs, the audio clock, and the display clock, although most steps reach no event. In these programs the timers are off, yet `timer_overflowed` alone takes 5–6% to report that nothing overflowed. Adding up cycles until the next event would avoid this, but register reads in between must still see the exact time.
2. **Decode once.** `side_effect_free_instruction` and the instruction itself each decode the same opcode. The profile above also shows `instruction_cycles`, a third decoder that is gone: instructions now count their own cycles.
3. **Check for idle loops less often.** Every instruction is classified, but the result matters only while a loop is being tracked or when the instruction was a short backward branch.

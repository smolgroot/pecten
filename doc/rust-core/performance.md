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
| `thumb-loop-prefetch` | The loop of `thumb-loop` with the [prefetch buffer](./memory-map.md#prefetch-buffer) on and the same wait states |
| `memory-copy` | Block copies from the cartridge to EWRAM, then halfword copies within EWRAM |
| `gba-tests-arm`, `gba-tests-thumb`, `gba-tests-memory`, `mgba-suite-menu` | The vendored [test ROMs](./testing-strategy.md#external-test-roms) |

The first four are generated programs that never wait, with a blank screen and no sound. They are a worst case for the CPU. `rust/tests/bench_workloads.rs` checks that idle-loop skipping never applies to them, and that the buffer lets `thumb-loop-prefetch` run more steps per frame than `thumb-loop`. The test ROMs soon reach a loop or a menu, so over 300 frames they mainly measure that:

- The three `gba-tests` ROMs end in a branch to itself. Idle-loop skipping does not cover that, so they measure a single instruction repeated, and their rows are nearly the same. Without drawing they take about 60% of the time (about 90% before wait states), so a change there can come from CPU stepping or from drawing.
- `mgba-suite-menu` draws the most, and takes about 70% of its time without drawing.

## Baseline

Measured on 2026-12-24 in one session, for commit 4e5bcb4 (before memory wait states, TIME-02) and commit 041bfc1 (with them). Both are from before the [prefetch buffer](./memory-map.md#prefetch-buffer) (TIME-03), whose effect is not measured yet ([#85](https://github.com/smolgroot/pecten/issues/85)). That takes both commits measured again on one machine, in one session.

Machine: Intel Core Ultra 5 228V laptop on mains power, power-saver profile, Linux 7.0, `powersave` governor, rustc 1.100.1, wasm-pack 0.13.1, Chrome 159.0.8154.58.

Each benchmark ran four times per commit, alternating between the two. The tables give the median of the four results, and the lowest and highest `spread`. **These numbers are noisy:** desktop applications were open, and the spread reached 30%. The medians of the four rounds usually lay within 5% of each other, but up to 18% apart natively and 9% in Chrome. Treat differences below about 10% as unproven.

Native:

| Workload | fps before | fps after | spread before | spread after | steps/frame before | after | ns/step before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 152.4 | 160.6 | 7–10% | 7–20% | 168,501 | 168,500 | 38.9 | 37.0 |
| `thumb-loop` | 200.1 | 527.1 | 3–6% | 5–30% | 143,764 | 51,948 | 34.8 | 36.5 |
| `memory-copy` | 231.4 | 938.2 | 6–22% | 3–12% | 106,454 | 18,972 | 40.6 | 56.2 |
| `gba-tests-arm` | 347.0 | 1303.2 | 8–28% | 7–24% | 93,342 | 14,021 | 30.9 | 54.7 |
| `gba-tests-thumb` | 351.6 | 1340.5 | 2–7% | 4–22% | 93,340 | 14,020 | 30.5 | 53.2 |
| `gba-tests-memory` | 354.1 | 1308.8 | 5–8% | 3–18% | 93,338 | 14,018 | 30.2 | 54.5 |
| `mgba-suite-menu` | 651.2 | 616.0 | 4–12% | 5–29% | 29,236 | 28,507 | 52.5 | 57.0 |

Chrome at full speed:

| Workload | fps before | fps after | spread before | spread after | ns/step before | after | of native before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 133.3 | 137.2 | 3–15% | 5–12% | 44.5 | 43.3 | 87% | 85% |
| `thumb-loop` | 151.6 | 349.7 | 3–13% | 3–21% | 45.9 | 55.0 | 76% | 66% |
| `memory-copy` | 188.3 | 580.9 | 3–15% | 8–15% | 49.9 | 90.7 | 81% | 62% |
| `gba-tests-arm` | 273.1 | 709.3 | 2–4% | 4–10% | 39.2 | 100.5 | 79% | 54% |
| `gba-tests-thumb` | 255.4 | 711.7 | 8–21% | 5–23% | 42.0 | 100.2 | 73% | 53% |
| `gba-tests-memory` | 250.8 | 713.6 | 12–25% | 5–10% | 42.7 | 100.0 | 71% | 55% |
| `mgba-suite-menu` | 442.9 | 419.1 | 6–23% | 6–25% | 77.2 | 83.7 | 68% | 68% |

Chrome with the 4× slowdown:

| Workload | fps before | fps after | spread before | spread after | ns/step before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | **30.2** | **31.1** | 4–7% | 5–9% | 196.5 | 191.0 |
| `thumb-loop` | **34.7** | 79.9 | 4–7% | 4–13% | 200.2 | 241.0 |
| `memory-copy` | **43.1** | 138.1 | 5–8% | 2–14% | 217.6 | 381.6 |
| `gba-tests-arm` | 61.5 | 167.1 | 4–13% | 5–22% | 174.3 | 426.7 |
| `gba-tests-thumb` | 62.0 | 170.3 | 2–7% | 2–9% | 173.0 | 418.7 |
| `gba-tests-memory` | 61.5 | 169.4 | 2–12% | 3–18% | 174.1 | 421.1 |
| `mgba-suite-menu` | 105.5 | 97.5 | 5–18% | 3–4% | 324.0 | 359.7 |

Bold values are below full speed.

The 4× slowdown is Chrome's stand-in for a mid-range phone. **No real phone was measured.** The generated programs keep the CPU busier than a game that waits for VBlank, so missing full speed there does not show that any particular game runs slowly. Reaching it does not show the opposite either.

### What wait states changed

- **Frames got cheaper where memory is slow.** An instruction that fetches from the cartridge or copies through EWRAM now takes more emulated cycles, so fewer steps fill a frame: 64% fewer in `thumb-loop`, 82% in `memory-copy`, and 85% in the `gba-tests` ROMs. Their `fps` rises for that reason, not because the emulator got faster. With the 4× slowdown, `thumb-loop` and `memory-copy` now stay above full speed.
- **`arm-loop` runs as many steps as before,** because every access in IWRAM still takes 1 cycle. Its speed changed by 3–5%, which is within the noise. It is still the slowest workload and the only one below full speed.
- **Most of the rise in `ns/step` is drawing.** Drawing a frame costs about the same as before, but fewer steps now share it. A separate native run without drawing took about 28 ns per step before and 33 ns after in `gba-tests-arm`, 41 and 45 ns in `memory-copy`, and 35 ns both times in `thumb-loop`. What remains is stepping itself; where it comes from was not profiled.
- **`mgba-suite-menu` lost 5% natively and in Chrome, and 8% with the slowdown.** It runs only 2–3% fewer steps, so it gains little from them. The loss is within the noise, but all three measurements agree on its direction.

The [prefetch buffer](./memory-map.md#prefetch-buffer) lets cartridge code run more instructions per frame again in programs that turn it on, so `fps` may fall there. `thumb-loop-prefetch` does so; it was added after this baseline.

## Profile

**Measured before wait states,** on 2026-12-14 on the same laptop, and not repeated since. `instruction_cycles` no longer exists: each data access is now charged as it is made; the internal cycles and the opcode fetches follow when the instruction ends (`rust/src/cpu/bus.rs`).

`arm-loop` has the lowest frame rate. This is where its time went in the native build, with `thumb-loop` for comparison:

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

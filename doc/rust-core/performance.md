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

Measured on 2026-12-26 in one session, for commit 00f0f05 (before the [prefetch buffer](./memory-map.md#prefetch-buffer), TIME-03, with the workload `thumb-loop-prefetch` added) and commit 871b1e6 (with the buffer).

Machine: Intel Core Ultra 5 228V laptop on mains power, performance power profile, Linux 7.0, `powersave` frequency governor (the profile still sets how fast the CPU runs under it), rustc 1.100.1, wasm-pack 0.13.1, Chrome 159.0.8154.58. Earlier versions of this page have baselines from the power-saver profile, which is about half as fast. Do not compare these numbers with them.

Each benchmark ran four times per commit, in alternating order. The tables give the median of the four results, and the lowest and highest `spread`. `of native` is the median of the four ratios, so it can differ from the ratio of the medians. The machine was otherwise idle. The four results of a workload lay within 8% of each other natively, 12% in Chrome, and 3% with the slowdown. The runs with the slowdown are therefore the best evidence for small changes. In Chrome at full speed, treat differences below about 10% as unproven on their own.

Native:

| Workload | fps before | fps after | spread before | spread after | steps/frame before | after | ns/step before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 336.1 | 303.8 | 0–4% | 0–2% | 168,500 | 168,500 | 17.7 | 19.5 |
| `thumb-loop` | 1090.4 | 961.7 | 0–2% | 0–1% | 51,948 | 51,948 | 17.7 | 20.0 |
| `thumb-loop-prefetch` | 1091.3 | 666.0 | 0–2% | 0–2% | 51,948 | 68,595 | 17.6 | 21.9 |
| `memory-copy` | 2032.2 | 1788.9 | 0–2% | 0–1% | 18,972 | 18,972 | 25.9 | 29.5 |
| `gba-tests-arm` | 2791.6 | 2385.4 | 0–1% | 0% | 14,021 | 14,021 | 25.6 | 29.9 |
| `gba-tests-thumb` | 2771.1 | 2372.6 | 0–2% | 0–1% | 14,020 | 14,020 | 25.7 | 30.1 |
| `gba-tests-memory` | 2790.9 | 2388.3 | 0–5% | 0% | 14,018 | 14,018 | 25.6 | 29.9 |
| `mgba-suite-menu` | 1381.8 | 1252.6 | 0–1% | 0–3% | 28,507 | 28,507 | 25.4 | 28.0 |

Chrome at full speed:

| Workload | fps before | fps after | spread before | spread after | ns/step before | after | of native before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 299.2 | 270.1 | 2–14% | 1–9% | 19.8 | 22.0 | 89% | 86% |
| `thumb-loop` | 758.7 | 709.6 | 1–12% | 1–6% | 25.4 | 27.1 | 69% | 72% |
| `thumb-loop-prefetch` | 740.9 | 487.6 | 0–2% | 0–1% | 26.0 | 29.9 | 68% | 73% |
| `memory-copy` | 1291.8 | 1260.1 | 1–6% | 1–2% | 40.8 | 41.8 | 64% | 70% |
| `gba-tests-arm` | 1578.1 | 1497.4 | 2–5% | 2–4% | 45.2 | 47.6 | 56% | 63% |
| `gba-tests-thumb` | 1569.8 | 1481.0 | 2–4% | 2–4% | 45.4 | 48.2 | 57% | 62% |
| `gba-tests-memory` | 1589.8 | 1464.5 | 2–4% | 2–6% | 44.9 | 48.7 | 56% | 62% |
| `mgba-suite-menu` | 934.4 | 836.0 | 1–4% | 1–8% | 37.5 | 42.0 | 68% | 67% |

Chrome with the 4× slowdown:

| Workload | fps before | fps after | spread before | spread after | ns/step before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 71.2 | 65.5 | 1% | 0% | 83.4 | 90.7 |
| `thumb-loop` | 183.3 | 169.7 | 0–4% | 1% | 105.0 | 113.5 |
| `thumb-loop-prefetch` | 182.7 | 115.7 | 1–5% | 2–3% | 105.4 | 126.1 |
| `memory-copy` | 295.4 | 288.2 | 1–3% | 0–2% | 178.4 | 182.8 |
| `gba-tests-arm` | 361.0 | 341.7 | 2–3% | 2% | 197.6 | 208.7 |
| `gba-tests-thumb` | 365.8 | 344.1 | 1–2% | 1–2% | 195.0 | 207.3 |
| `gba-tests-memory` | 366.0 | 344.4 | 1–2% | 2% | 194.9 | 207.1 |
| `mgba-suite-menu` | 217.3 | 205.8 | 0–2% | 1–2% | 161.4 | 170.5 |

All workloads run above full speed on this machine in this profile. In the power-saver profile they do not: `arm-loop` reached 31 fps with the 4× slowdown before the buffer (measured on 2026-12-24).

The 4× slowdown is Chrome's stand-in for a mid-range phone. **No real phone was measured.** The generated programs keep the CPU busier than a game that waits for VBlank, so missing full speed there does not show that any particular game runs slowly. Reaching it does not show the opposite either.

### What the prefetch buffer changed

- **A program that turns the buffer on runs more instructions per frame:** 32% more in `thumb-loop-prefetch`. Each step also takes longer, 24% natively and 15–20% in Chrome, probably because the buffer is updated with every fetch and data access. Together, `fps` falls by 34–39%. Most of that is the emulated program getting more done per frame, as on hardware.
- **Every other workload got slower too, although none turns the buffer on.** They run exactly as many steps as before, but a step takes 10–17% longer natively and 2–12% longer in Chrome, at full speed and with the slowdown. The likely cause is the new bookkeeping in every instruction. The change of 2–3% for `memory-copy` in Chrome is within the noise.
- **Most of that cost came with the buffer itself.** A separate native run of the commit in between (8c01b93) splits it, for the workloads that leave the buffer off: 0–3% came with charging the next opcode fetch instead of the current one, and 5–11% with the buffer. That run was shorter and found 7–13% in total, less than the table above, so take the split as a rough share. Which part of the code causes it was not profiled.

## Profile

**Measured before wait states and the prefetch buffer,** on 2026-12-14 on the same laptop, and not repeated since. `instruction_cycles` no longer exists: each data access is now charged as it is made; the internal cycles and the opcode fetches follow when the instruction ends (`rust/src/cpu/bus.rs`).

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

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

Measured on 2026-12-26 in one session, for three commits:

- **A**, 00f0f05: before the [prefetch buffer](./memory-map.md#prefetch-buffer) (TIME-03), with the workload `thumb-loop-prefetch` added
- **B**, 2cb53df: with the buffer
- **C**, 0af7209: with the buffer, and with opcode fetches priced in one pass while it is off (PERF-03)

Machine: Intel Core Ultra 5 228V laptop on mains power, performance power profile, Linux 7.0, `powersave` frequency governor (the profile still sets how fast the CPU runs under it), rustc 1.100.1, wasm-pack 0.13.1, Chrome 159.0.8154.58. Earlier versions of this page have baselines from the power-saver profile, which is about half as fast. Do not compare these numbers with them.

Each benchmark ran four times per commit, in alternating order. The tables give the median of the four results, and the lowest and highest `spread`. `of native` is the median of the four ratios, so it can differ from the ratio of the medians. The machine was otherwise idle. The four results of a workload lay within 6% of each other natively, 14% in Chrome, and 3% with the slowdown. The runs with the slowdown are therefore the best evidence for small changes. In Chrome at full speed, treat differences below about 10% as unproven on their own.

Native:

| Workload | fps A | B | C | spread A | B | C | steps/frame A | B and C | ns/step A | B | C |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 331.6 | 314.4 | 317.9 | 0–1% | 0–1% | 0–1% | 168,500 | 168,500 | 17.9 | 18.9 | 18.7 |
| `thumb-loop` | 1079.5 | 991.4 | 1032.4 | 0–2% | 0–1% | 0% | 51,948 | 51,948 | 17.8 | 19.4 | 18.6 |
| `thumb-loop-prefetch` | 1084.4 | 687.8 | 663.0 | 0–1% | 0–1% | 0–1% | 51,948 | 68,595 | 17.8 | 21.2 | 22.0 |
| `memory-copy` | 2001.3 | 1843.2 | 1941.7 | 0–1% | 0% | 0–1% | 18,972 | 18,972 | 26.3 | 28.6 | 27.1 |
| `gba-tests-arm` | 2748.4 | 2469.6 | 2712.4 | 0–2% | 0–1% | 1% | 14,021 | 14,021 | 26.0 | 28.9 | 26.3 |
| `gba-tests-thumb` | 2744.6 | 2471.0 | 2716.8 | 0–1% | 0% | 0–1% | 14,020 | 14,020 | 26.0 | 28.9 | 26.2 |
| `gba-tests-memory` | 2756.7 | 2469.8 | 2718.5 | 1% | 0–1% | 0–4% | 14,018 | 14,018 | 25.9 | 28.9 | 26.2 |
| `mgba-suite-menu` | 1367.8 | 1280.6 | 1308.2 | 0–1% | 0–1% | 0–1% | 28,507 | 28,507 | 25.6 | 27.4 | 26.8 |

Chrome at full speed:

| Workload | fps A | B | C | spread A | B | C | ns/step A | B | C | of native A | B | C |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 292.8 | 279.1 | 268.6 | 1–4% | 1–5% | 0–5% | 20.3 | 21.3 | 22.1 | 88% | 88% | 84% |
| `thumb-loop` | 792.6 | 742.6 | 708.5 | 0–2% | 1–11% | 1–4% | 24.3 | 25.9 | 27.2 | 73% | 74% | 69% |
| `thumb-loop-prefetch` | 765.2 | 501.8 | 491.2 | 0–1% | 0–2% | 0–14% | 25.2 | 29.1 | 29.7 | 71% | 72% | 74% |
| `memory-copy` | 1255.4 | 1247.5 | 1241.7 | 1–5% | 1–4% | 2–7% | 42.0 | 42.3 | 42.5 | 62% | 68% | 64% |
| `gba-tests-arm` | 1576.8 | 1478.4 | 1544.2 | 2–6% | 3–7% | 1–4% | 45.3 | 48.2 | 46.2 | 57% | 59% | 57% |
| `gba-tests-thumb` | 1624.8 | 1522.7 | 1588.2 | 2–4% | 2–4% | 1–6% | 43.9 | 46.9 | 44.9 | 59% | 60% | 58% |
| `gba-tests-memory` | 1629.6 | 1517.5 | 1553.4 | 1–3% | 1–3% | 2–5% | 43.8 | 47.0 | 45.9 | 58% | 60% | 58% |
| `mgba-suite-menu` | 927.0 | 854.2 | 858.7 | 1–8% | 1–5% | 1–6% | 37.8 | 41.1 | 40.9 | 68% | 67% | 66% |

Chrome with the 4× slowdown:

| Workload | fps A | B | C | spread A | B | C | ns/step A | B | C |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `arm-loop` | 71.0 | 65.0 | 65.9 | 0–1% | 0–1% | 0–1% | 83.5 | 91.2 | 90.0 |
| `thumb-loop` | 183.3 | 170.1 | 173.5 | 0–1% | 1–2% | 1% | 105.0 | 113.1 | 110.9 |
| `thumb-loop-prefetch` | 183.2 | 116.2 | 119.5 | 0–2% | 2–3% | 1–3% | 105.1 | 125.5 | 122.0 |
| `memory-copy` | 299.8 | 292.1 | 298.0 | 1–2% | 1–2% | 1–3% | 175.8 | 180.4 | 176.9 |
| `gba-tests-arm` | 369.7 | 344.5 | 366.4 | 1–2% | 1–2% | 1–2% | 192.9 | 207.0 | 194.7 |
| `gba-tests-thumb` | 368.6 | 344.9 | 365.6 | 1–2% | 1–2% | 1–2% | 193.5 | 206.8 | 195.1 |
| `gba-tests-memory` | 366.4 | 345.7 | 367.2 | 1–4% | 1–2% | 1–2% | 194.7 | 206.3 | 194.3 |
| `mgba-suite-menu` | 218.3 | 205.6 | 208.3 | 1–2% | 1% | 0–1% | 160.7 | 170.6 | 168.4 |

All workloads run above full speed on this machine in this profile. In the power-saver profile they do not: `arm-loop` reached 31 fps with the 4× slowdown before the buffer (measured on 2026-12-24).

The 4× slowdown is Chrome's stand-in for a mid-range phone. **No real phone was measured.** The generated programs keep the CPU busier than a game that waits for VBlank, so missing full speed there does not show that any particular game runs slowly. Reaching it does not show the opposite either.

### What the prefetch buffer changed

- **A program that turns the buffer on runs more instructions per frame:** 32% more in `thumb-loop-prefetch`. Each step also takes longer than in A: 24% natively and 16–18% in Chrome for C. Together, `fps` falls by 35–39%. Most of that is the emulated program getting more done per frame, as on hardware.
- **With the buffer off, B took longer per step than A,** although the workloads run exactly as many steps: 5–12% natively, 1–9% in Chrome at full speed, and 3–9% with the slowdown.
- **C takes back part of that, natively and with the slowdown.** Against A, a step now takes 1–5% longer natively, and up to 8% longer with the slowdown. The three `gba-tests` ROMs gained the most on B: 9% natively and 6% with the slowdown, where they are within 1% of A. `memory-copy` comes next natively, with 5%. With the slowdown it gained only 2%, like `thumb-loop`, but it had lost less in B, so it is also within 1% of A. `arm-loop`, `thumb-loop`, and `mgba-suite-menu` gained 1–4% on B, and stay 4–5% behind A natively and 5–8% with the slowdown.
- **Chrome at full speed does not confirm the gain.** There, a step takes 1–12% longer in C than in A. `arm-loop`, `thumb-loop`, and `memory-copy` did not get closer to A: they measured 4%, 5%, and 0.4% slower than in B. The `gba-tests` ROMs measured 2–4% faster, and `mgba-suite-menu` 0.5%. All these differences are within the noise of those runs.
- **With the buffer on, C is not clearly faster or slower than B.** A step of `thumb-loop-prefetch` takes 4% longer natively and 2% longer in Chrome at full speed, but 3% less with the slowdown.

## Profile

Taken on 2026-12-26 on the same machine, from native builds of the same three commits. Time per step, in ns:

| Hot path | `arm-loop` A | B | C | `thumb-loop` A | B | C | `gba-tests-arm` A | B | C |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Charging cycles: `begin_instruction`, `charge_data`, `end_instruction` | 1.9 | 3.3 | 2.5 | 4.5 | 6.4 | 5.1 | 6.1 | 9.9 | 6.4 |
| Advancing time: `advance_video_cycles`, `timer_overflowed` | 4.3 | 4.5 | 5.3 | 3.4 | 3.1 | 2.9 | 2.9 | 3.1 | 3.0 |
| Decoding and executing instructions | 4.2 | 4.3 | 4.1 | 1.0 | 3.1 | 2.7 | 0.5 | 0.9 | 0.8 |
| Idle-loop detection: `side_effect_free_instruction`, `track_idle_loop`, `idle_loop_skip` | 1.7 | 1.7 | 2.0 | 1.6 | 1.4 | 1.4 | 1.1 | 1.0 | 1.1 |
| Memory reads, including opcode fetches: `read_u32`, `read_u16` | 1.0 | 1.1 | 1.2 | 0.9 | 1.0 | 0.9 | 0.6 | 0.7 | 0.7 |
| Everything else, drawing included | 4.3 | 4.4 | 3.7 | 5.8 | 5.4 | 5.0 | 14.7 | 13.3 | 14.2 |
| **Whole step** | 17.3 | 19.2 | 18.8 | 17.2 | 20.4 | 18.1 | 25.9 | 28.9 | 26.3 |

**Most of the time that B added is in charging cycles.** That path takes 1.4–3.8 ns more per step than in A, and the whole step 1.8–3.2 ns more. Nearly all of it is in `end_instruction`. That includes the function through which B reads `WAITCNT` there, which takes 0.8 ns in `thumb-loop` and 1.0 ns in `gba-tests-arm`. The time in `charge_data` itself changed by at most 0.1 ns. Asking in `begin_instruction` whether the buffer still runs costs almost nothing: at most 0.04 ns in B. Two things stood out:

- **Adding to `self.cycles` in memory, several times per instruction.** Each addition has to wait for the store of the one before. In `arm-loop`, about 10% of all samples in B fell on these additions and the instructions right after them. C adds up in a local and returns the sum.
- **Pricing each opcode fetch on its own.** A branch prices three. Each of them checked the address and the buffer, and read `WAITCNT` through a function that the compiler had stopped inlining. C checks once, and prices the second and third fetch together, unless a block of cartridge ROM starts between them. Code that runs with the buffer, and a branch across such a boundary, take a separate path.

C still spends 0.4–0.6 ns more per step there than A. Two differences are not explained by the code that changed. In `arm-loop`, advancing time takes 0.8 ns more in C than in B, probably because it now is the first to wait for the sum. In `thumb-loop`, executing instructions takes about 2 ns more in B and C than in A, although its source is the same.

To repeat it, build the benchmark with line information and run one workload under a sampling profiler:

```sh
cd rust
CARGO_PROFILE_RELEASE_DEBUG=line-tables-only cargo build --release --example bench
perf record target/release/examples/bench 600 11 arm-loop
```

The numbers above were not taken with `perf`, which this machine does not let users run. A `SIGPROF` timer sampled the program counter instead (3,400–23,100 samples per column), and `addr2line -i` resolved the inlined functions. Each path includes the helpers inlined into it, so another profiler may group them differently. "Everything else" differs by up to 1.4 ns between the commits, so small differences prove nothing. The WASM build was not profiled, and its shares may differ.

Candidates for follow-up work, none of which may change emulated behavior:

1. **Advance time in batches.** Every step visits all four timers, the sound FIFOs, the audio clock, and the display clock, although most steps reach no event. In these programs the timers are off, yet `timer_overflowed` alone takes 6% in `arm-loop` and 3% in `thumb-loop` to report that nothing overflowed. Adding up cycles until the next event would avoid this, but register reads in between must still see the exact time.
2. **Decode once.** `side_effect_free_instruction` and the instruction itself each decode the same opcode.
3. **Check for idle loops less often.** Every instruction is classified, but the result matters only while a loop is being tracked or when the instruction was a short backward branch.

//! Measures how fast the core emulates fixed workloads.
//!
//! ```sh
//! cargo run --release --example bench -- [frames] [runs] [workload]
//! ```
//!
//! Every workload runs for `frames` frames (default 300), `runs` times (default 7) from a fresh
//! core. The table shows medians; `spread` is the gap between the fastest and slowest run, as a
//! share of the median. `ns/step` is the time per CPU step, with drawing and audio included, so
//! compare it only within one workload.
//!
//! The ROMs and results are also written to `rust/target/bench/`, where the browser benchmark
//! (`pnpm run bench:browser`) reads them. Naming a workload runs only that one, for a profiler,
//! and writes nothing.

mod workloads;

use pecten::GbaCore;
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;
use workloads::{Workload, count_steps, workloads};

const DEFAULT_FRAMES: u32 = 300;
const DEFAULT_RUNS: u32 = 7;

/// Seconds to emulate `frames` frames, doing what the page does for each one except presenting.
fn time_run(workload: &Workload, frames: u32) -> f64 {
    let mut core = GbaCore::new();
    core.load_rom(&workload.rom)
        .expect("the workloads have valid headers");
    let started = Instant::now();
    for _ in 0..frames {
        std::hint::black_box(core.step_frame().expect("the workloads run without errors"));
        std::hint::black_box(core.memory.apu.take_samples());
    }
    started.elapsed().as_secs_f64()
}

fn main() -> ExitCode {
    let mut numbers = [DEFAULT_FRAMES, DEFAULT_RUNS];
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let mut workloads = workloads();
    let only = arguments.get(2);
    if let Some(name) = only {
        workloads.retain(|workload| workload.name == name);
    }
    let valid_numbers = numbers
        .iter_mut()
        .zip(&arguments)
        .all(|(number, argument)| match argument.parse() {
            Ok(value) if value > 0 => {
                *number = value;
                true
            }
            _ => false,
        });
    if !valid_numbers || workloads.is_empty() || arguments.len() > 3 {
        eprintln!("usage: bench [frames] [runs] [workload]");
        return ExitCode::from(2);
    }
    let [frames, runs] = numbers;

    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/bench");
    if let Err(error) = std::fs::create_dir_all(&directory) {
        eprintln!("cannot create {}: {error}", directory.display());
        return ExitCode::FAILURE;
    }

    println!("frames: {frames}, runs: {runs}");
    println!(
        "{:<17}  {:>7}  {:>6}  {:>11}  {:>7}",
        "workload", "fps", "spread", "steps/frame", "ns/step"
    );
    let mut entries = Vec::new();
    for workload in workloads {
        let mut core = GbaCore::new();
        core.load_rom(&workload.rom)
            .expect("the workloads have valid headers");
        let steps =
            count_steps(&mut core, frames, |_| ()).expect("the workloads run without errors");
        let mut times: Vec<f64> = (0..runs).map(|_| time_run(&workload, frames)).collect();
        times.sort_by(f64::total_cmp);
        let median = times[times.len() / 2];
        let fps = f64::from(frames) / median;
        println!(
            "{:<17}  {fps:>7.1}  {:>5.1}%  {:>11}  {:>7.2}",
            workload.name,
            (times[times.len() - 1] - times[0]) / median * 100.0,
            steps / u64::from(frames),
            median * 1e9 / steps as f64,
        );

        if only.is_some() {
            return ExitCode::SUCCESS;
        }
        let name = workload.name;
        if let Err(error) = std::fs::write(directory.join(format!("{name}.gba")), &workload.rom) {
            eprintln!("cannot write the workload {name}: {error}");
            return ExitCode::FAILURE;
        }
        entries.push(format!(
            r#"{{"name":"{name}","steps":{steps},"nativeFps":{fps:.2}}}"#
        ));
    }

    let manifest = format!(
        r#"{{"frames":{frames},"runs":{runs},"workloads":[{}]}}"#,
        entries.join(",")
    );
    if let Err(error) = std::fs::write(directory.join("manifest.json"), manifest) {
        eprintln!("cannot write the benchmark manifest: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

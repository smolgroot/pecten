// Runs the workloads of the native benchmark (rust/examples/bench) in the WebAssembly build.
// Served by the Vite dev server only; see doc/rust-core/performance.md.

import { loadPecten, type PectenModule } from '../src/wasmBridge'

type Manifest = { frames: number; runs: number; workloads: { name: string; steps: number; nativeFps: number }[] }
export type BrowserResult = { name: string; fps: number; spread: number; nsPerStep: number; ofNative: number }

declare global {
  interface Window {
    /** Settles when the benchmark ends; scripts/bench-browser.ts waits for it. */
    benchmark: Promise<BrowserResult[]>
  }
}

// Written by the native benchmark.
const WORKLOADS_URL = '/rust/target/bench/'

async function fetchWorkload(file: string) {
  const response = await fetch(WORKLOADS_URL + file)
  // The dev server answers unknown paths with the app's page.
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error(`${file} not found. Run the native benchmark first: pnpm run bench:native`)
  }
  return response
}

/** Milliseconds to emulate the frames, doing what the app does for each one except presenting. */
function timeRun(wasm: PectenModule, rom: Uint8Array, frames: number) {
  const emulator = wasm.create_emulator(rom, false)
  try {
    const started = performance.now()
    for (let frame = 0; frame < frames; frame += 1) {
      emulator.step_frame()
      emulator.take_audio_samples()
    }
    return performance.now() - started
  } finally {
    emulator.free()
  }
}

function showResult({ name, fps, spread, nsPerStep, ofNative }: BrowserResult) {
  const row = document.createElement('tr')
  for (const text of [name, fps.toFixed(1), `${(spread * 100).toFixed(1)}%`, nsPerStep.toFixed(2), `${(ofNative * 100).toFixed(0)}%`]) {
    row.append(Object.assign(document.createElement('td'), { textContent: text }))
  }
  document.querySelector('#results')?.append(row)
}

async function runBenchmark() {
  const status = document.querySelector('#status')!
  try {
    const { frames, runs, workloads } = await (await fetchWorkload('manifest.json')).json() as Manifest
    const wasm = await loadPecten()
    const results: BrowserResult[] = []
    for (const { name, steps, nativeFps } of workloads) {
      const rom = new Uint8Array(await (await fetchWorkload(`${name}.gba`)).arrayBuffer())
      // Not counted: the browser is still compiling the module's hot code.
      timeRun(wasm, rom, frames)
      const times: number[] = []
      for (let run = 1; run <= runs; run += 1) {
        status.textContent = `${name}: run ${run} of ${runs}`
        // Lets the page draw between runs.
        await new Promise((resolve) => setTimeout(resolve))
        times.push(timeRun(wasm, rom, frames))
      }
      times.sort((a, b) => a - b)
      const median = times[Math.floor(times.length / 2)]
      const fps = frames / (median / 1000)
      const result = { name, fps, spread: (times[times.length - 1] - times[0]) / median, nsPerStep: median * 1e6 / steps, ofNative: fps / nativeFps }
      results.push(result)
      showResult(result)
    }
    status.textContent = `Done: ${frames} frames, ${runs} runs. Full speed is 59.73 fps.`
    return results
  } catch (error) {
    status.textContent = `Failed: ${error instanceof Error ? error.message : String(error)}`
    throw error
  }
}

window.benchmark = runBenchmark()

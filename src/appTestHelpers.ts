// What tests that render the whole app share. Mocks of modules stay in the test files, because Vitest
// has to see `vi.mock` there.

import { act } from 'react'
import { vi } from 'vitest'
import type { PectenEmulator, PectenModule } from './wasmBridge'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const frame = () => new Uint8ClampedArray(240 * 160 * 4)

/** A cartridge without save memory that does nothing, except for `overrides`. */
export function stubEmulator(overrides: Partial<PectenEmulator> = {}): PectenEmulator {
  return {
    step_frame: frame,
    frame,
    backup_type: () => 'none',
    backup_data: () => new Uint8Array(),
    load_backup: () => undefined,
    take_backup_dirty: () => false,
    set_pressed_keys: () => undefined,
    set_local_time: () => undefined,
    clock_offset: () => 0,
    load_clock_offset: () => undefined,
    take_clock_offset_dirty: () => false,
    take_audio_samples: () => new Int16Array(),
    audio_sample_rate: () => 32768,
    save_state: () => new Uint8Array([1]),
    load_state: () => undefined,
    free: () => undefined,
    ...overrides,
  }
}

/** Stands in for `wasmBridge.ts`, with a core that accepts every ROM. */
export function stubWasmBridge(createEmulator: () => PectenEmulator) {
  const core: Partial<PectenModule> = { hello: () => 'ready', inspect_rom: () => 'ROM', create_emulator: createEmulator }
  return { loadPecten: async () => core }
}

/** Stands in for `audio.ts`, with an output that never opens. */
export const stubAudio = () => ({ AudioOutput: { create: () => new Promise(() => undefined) }, resumeOnUserGesture: () => () => undefined })

/** Adds what the app uses and jsdom lacks. Undone by `vi.unstubAllGlobals` and `vi.restoreAllMocks`. */
export function stubBrowser() {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
}

/** Lets a launch, hashing, and the database finish. */
export const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })

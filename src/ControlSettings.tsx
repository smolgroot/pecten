import { useEffect, useState } from 'react'
import { Gamepad2, Keyboard } from 'lucide-react'
import { connectedGamepads, isStandardGamepad, pressedButtons } from './gamepad'
import {
  DEFAULT_INPUT_BINDINGS, GBA_BUTTONS, SLOTS, assignInput, gamepadButtonLabel, isBindableGamepadButton, isBindableKey, keyLabel,
  type GbaButton, type InputBindings,
} from './inputBindings'

type Device = keyof InputBindings
type Slot = { button: GbaButton; slot: 0 | 1 }
type PadStatus = { index: number; name: string; standard: boolean; pressed: string }

const BUTTON_NAMES: Record<GbaButton, string> = { UP: 'Up', DOWN: 'Down', LEFT: 'Left', RIGHT: 'Right', A: 'A', B: 'B', L: 'L', R: 'R', START: 'Start', SELECT: 'Select' }

function readPads(): PadStatus[] {
  return connectedGamepads().map((pad) => ({
    index: pad.index,
    name: pad.id,
    standard: isStandardGamepad(pad),
    // The number is the standard layout's index, for comparing with what a browser should report.
    pressed: pressedButtons(pad).map((button) => `${gamepadButtonLabel(button)} (${button})`).join(', '),
  }))
}

/** Connected controllers and what they are pressing, polled while shown. */
function useGamepadStatus(): PadStatus[] {
  const [pads, setPads] = useState<PadStatus[]>(readPads)
  useEffect(() => {
    let animationFrame = 0
    const poll = () => {
      const next = readPads()
      setPads((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next)
      animationFrame = requestAnimationFrame(poll)
    }
    animationFrame = requestAnimationFrame(poll)
    return () => cancelAnimationFrame(animationFrame)
  }, [])
  return pads
}

/** Settings section that shows and changes which keys and controller buttons press each GBA button. */
export function ControlSettings({ bindings, onChange }: { bindings: InputBindings; onChange: (bindings: InputBindings) => void }) {
  const [device, setDevice] = useState<Device>(() => connectedGamepads().length > 0 ? 'gamepad' : 'keyboard')
  const [capturing, setCapturing] = useState<Slot | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const pads = useGamepadStatus()

  useEffect(() => {
    if (!capturing) return
    const { button, slot } = capturing
    // Captured before the page's own shortcuts see the key.
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) return
      if (event.code === 'Escape') setCapturing(null)
      else if (device !== 'keyboard') return
      else if (!isBindableKey(event.code)) setProblem(`${keyLabel(event.code) || 'That key'} cannot be used. Press another key.`)
      else {
        onChange({ ...bindings, keyboard: assignInput(bindings.keyboard, button, slot, event.code) })
        setCapturing(null)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [capturing, device, bindings, onChange])

  useEffect(() => {
    if (!capturing || device !== 'gamepad') return
    const { button, slot } = capturing
    const heldButtons = () => new Map(connectedGamepads().filter(isStandardGamepad).map((pad) => [pad.index, pressedButtons(pad)]))
    // Only a new press counts, not a button already held when the capture starts.
    let held = heldButtons()
    let animationFrame = 0
    const poll = () => {
      const next = heldButtons()
      const input = [...next].flatMap(([index, buttons]) => buttons.filter((candidate) => !held.get(index)?.includes(candidate))).find(isBindableGamepadButton)
      held = next
      if (input !== undefined) {
        onChange({ ...bindings, gamepad: assignInput(bindings.gamepad, button, slot, input) })
        setCapturing(null)
        return
      }
      animationFrame = requestAnimationFrame(poll)
    }
    animationFrame = requestAnimationFrame(poll)
    return () => cancelAnimationFrame(animationFrame)
  }, [capturing, device, bindings, onChange])

  function capture(next: Slot | null) {
    setCapturing(next)
    setProblem(null)
  }

  function slotLabel(button: GbaButton, slot: 0 | 1) {
    if (device === 'keyboard') {
      const code = bindings.keyboard[button][slot]
      return code === null ? '—' : keyLabel(code)
    }
    const index = bindings.gamepad[button][slot]
    return index === null ? '—' : gamepadButtonLabel(index)
  }

  const devices = [{ id: 'keyboard', label: 'Keyboard', Icon: Keyboard }, { id: 'gamepad', label: 'Controller', Icon: Gamepad2 }] as const

  return (
    <div className="setting-row setting-column">
      <span id="controls-label"><strong>Controls</strong><small>Choose a slot, then press the {device === 'keyboard' ? 'key' : 'controller button'} to use. Each GBA button has two slots.</small></span>
      <div className="speed-options control-devices" role="radiogroup" aria-labelledby="controls-label">
        {devices.map(({ id, label, Icon }) => (
          <button key={id} type="button" role="radio" aria-checked={device === id} className={device === id ? 'speed-option active' : 'speed-option'} onClick={() => { setDevice(id); capture(null) }}>
            <Icon size={22} aria-hidden="true" /><span>{label}</span>
          </button>
        ))}
      </div>
      {device === 'gamepad' && <div className="control-status">
        {pads.length === 0 && <p>No controller detected. Connect one, then press any of its buttons.</p>}
        {pads.map((pad) => <p key={pad.index}><strong>{pad.name}</strong>{pad.standard ? `Pressed: ${pad.pressed || 'nothing'}` : 'Not supported: the browser does not recognise its button layout.'}</p>)}
        <p>Buttons are named by position. The left stick always works as the D-pad.</p>
      </div>}
      <div className="control-bindings">
        {GBA_BUTTONS.map((button) => (
          <div className="control-binding" key={button}>
            <span>{BUTTON_NAMES[button]}</span>
            {SLOTS.map((slot) => {
              const active = capturing?.button === button && capturing.slot === slot
              return (
                <button key={slot} type="button" className={active ? 'control-slot active' : 'control-slot'} aria-pressed={active} aria-label={`${BUTTON_NAMES[button]}, slot ${slot + 1}: ${active ? 'waiting for a press' : slotLabel(button, slot)}`} onClick={() => capture(active ? null : { button, slot })}>
                  {active ? 'Press…' : slotLabel(button, slot)}
                </button>
              )
            })}
          </div>
        ))}
      </div>
      <p className="control-hint" role="status">{problem ?? (capturing ? 'Press Escape or choose the slot again to cancel.' : '')}</p>
      <button type="button" className="secondary-button" onClick={() => { capture(null); onChange({ ...bindings, [device]: DEFAULT_INPUT_BINDINGS[device] }) }}>Reset {device === 'keyboard' ? 'keyboard' : 'controller'} to defaults</button>
    </div>
  )
}

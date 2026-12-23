import { useId } from 'react'

// Drawn at 4 units per millimetre, after the original Game Boy Advance (AGB-001): 144.5 x 82 mm.
const BODY = 'M120 14C200 7 380 7 460 14C508 18 546 36 562 80C576 120 578 188 566 238C556 284 528 305 486 311C400 323 180 323 94 311C52 305 24 284 14 238C2 188 4 120 18 80C34 36 72 18 120 14Z'
const LENS = 'M152 34H428C446 34 455 42 457 60C463 110 463 180 453 231C450 249 441 257 424 260C340 272 240 272 156 260C139 257 130 249 127 231C117 180 117 110 123 60C125 42 134 34 152 34Z'
const LEFT_SHOULDER = 'M126 15C80 18 40 34 20 78'
const RIGHT_SHOULDER = 'M454 15C500 18 540 34 560 78'
const DPAD = 'M55 103Q55 100 58 100H76Q79 100 79 103V121H97Q100 121 100 124V142Q100 145 97 145H79V163Q79 166 76 166H58Q55 166 55 163V145H37Q34 145 34 142V124Q34 121 37 121H55Z'
const SPEAKER_SLOTS = [0, 1, 2, 3, 4, 5]

/** The console on the home page. */
export function HandheldIllustration() {
  const id = useId()
  const fill = (name: string) => `url(#${id}${name})`
  return (
    <svg className="handheld" viewBox="0 0 580 330" role="img" aria-label="Pecten handheld console illustration">
      <defs>
        <linearGradient id={`${id}shell`} x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stopColor="#8178c4" /><stop offset=".45" stopColor="#6158a6" /><stop offset="1" stopColor="#463e82" /></linearGradient>
        <linearGradient id={`${id}shoulder`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#d5d3df" /><stop offset="1" stopColor="#85829a" /></linearGradient>
        <linearGradient id={`${id}lens`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2a2932" /><stop offset=".4" stopColor="#131218" /><stop offset="1" stopColor="#0b0a0f" /></linearGradient>
        <radialGradient id={`${id}screen`}><stop offset="0" stopColor="#5d4673" /><stop offset=".7" stopColor="#35273f" /><stop offset="1" stopColor="#221a29" /></radialGradient>
        <linearGradient id={`${id}button`} x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stopColor="#dcdae5" /><stop offset="1" stopColor="#9d9ab0" /></linearGradient>
        <radialGradient id={`${id}well`}><stop offset=".6" stopColor="#37306b" /><stop offset="1" stopColor="#5a519d" /></radialGradient>
        <clipPath id={`${id}body`}><path d={BODY} /></clipPath>
      </defs>

      {/* Tilted here, not in CSS, so the edges stay smooth. */}
      <g transform="rotate(-5 290 165)">
        <g fill="none" stroke={fill('shoulder')} strokeWidth="17" strokeLinecap="round"><path d={LEFT_SHOULDER} /><path d={RIGHT_SHOULDER} /></g>
        <path d={BODY} fill={fill('shell')} />
        <g clipPath={fill('body')} fill="none">
          <path d={BODY} stroke="#2b2559" strokeWidth="12" opacity=".5" transform="translate(-2 -5)" />
          <path d={BODY} stroke="#c9c3ff" strokeWidth="4" opacity=".5" transform="translate(1 2)" />
        </g>

        <path d={LENS} fill={fill('lens')} stroke="#352e68" strokeWidth="3" />
        <path d="M152 37H428C443 37 452 44 454 60" fill="none" stroke="#fff" strokeOpacity=".16" strokeWidth="1.5" />
        <rect x="167" y="58" width="246" height="164" rx="2" fill={fill('screen')} stroke="#000" strokeWidth="3" />
        <image href={`${import.meta.env.BASE_URL}logo.png`} x="248" y="86" width="84" height="76" className="handheld-logo" />
        <text x="290" y="194" className="handheld-prompt">PRESS START</text>
        <text x="290" y="248" className="handheld-brand">PECTEN <tspan>ADVANCE</tspan></text>

        <circle cx="67" cy="133" r="42" fill={fill('well')} />
        <path d={DPAD} fill="#28224f" transform="translate(1 4)" />
        <path d={DPAD} fill={fill('button')} />
        <circle cx="67" cy="133" r="8" fill="#a9a6ba" />

        <g className="handheld-label">
          {[['START', 91, 211], ['SELECT', 88, 237]].map(([label, x, y]) => (
            <g key={label} transform={`translate(${x} ${y})`}><circle r="10" fill="#39326e" /><circle cy="1.5" r="7.5" fill="#28224f" /><circle r="7.5" fill={fill('button')} /><text x="-14" y="3" textAnchor="end">{label}</text></g>
          ))}
          {[['B', 493, 150], ['A', 538, 124]].map(([label, x, y]) => (
            <g key={label} transform={`translate(${x} ${y})`}><circle r="21" fill={fill('well')} /><circle cx="1" cy="3" r="17" fill="#28224f" /><circle r="17" fill={fill('button')} /><text y="5" textAnchor="middle" className="handheld-face">{label}</text></g>
          ))}
          <rect x="502" y="66" width="16" height="6" rx="3" fill="#8dff7a" className="handheld-led" />
          <text x="510" y="84" textAnchor="middle">POWER</text>
        </g>

        <g strokeLinecap="round" strokeWidth="5">
          {SPEAKER_SLOTS.map((slot) => <g key={slot} transform={`translate(${478 + slot * 11} ${235 + slot * 3})`}><path d="M1 32L21 1" stroke="#8c84cf" /><path d="M0 30L20 -1" stroke="#28224f" /></g>)}
        </g>
      </g>
    </svg>
  )
}

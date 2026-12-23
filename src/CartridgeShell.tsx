import { useId } from 'react'

// Drawn at 10 units per millimetre, after a Game Boy Advance game pak: about 57 x 35 mm, with a lip
// along the top that is wider than the part that goes into the console.
const SHELL = 'M34 34Q36 16 56 14Q285 -4 514 14Q534 16 536 34L562 40Q568 42 568 50V104Q568 112 560 112H546V330Q546 346 530 346H40Q24 346 24 330V112H10Q2 112 2 104V50Q2 42 8 40Z'

/** The plastic of a cartridge; the label goes on top (see `.cartridge-label`). */
export function CartridgeShell() {
  const id = useId()
  return (
    <svg className="cartridge-shell" viewBox="0 0 570 350" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}plastic`} x1="0" y1="0" x2=".3" y2="1"><stop offset="0" stopColor="#77757e" /><stop offset=".4" stopColor="#5b5962" /><stop offset="1" stopColor="#414048" /></linearGradient>
        <clipPath id={`${id}shell`}><path d={SHELL} /></clipPath>
      </defs>
      <path d={SHELL} fill={`url(#${id}plastic)`} />
      <g clipPath={`url(#${id}shell)`} fill="none">
        <path d={SHELL} stroke="#232228" strokeWidth="14" opacity=".55" transform="translate(-2 -4)" />
        <path d={SHELL} stroke="#c9c7d2" strokeWidth="6" opacity=".45" transform="translate(1 2)" />
        <path d="M24 112V350M546 112V350" stroke="#2a292f" strokeWidth="5" />
      </g>
      <rect x="118" y="26" width="334" height="42" rx="21" fill="#4a4851" stroke="#35343b" strokeWidth="3" />
      <text x="285" y="55" className="cartridge-brand">PECTEN ADVANCE</text>
      <rect x="58" y="84" width="454" height="244" rx="16" fill="#35343b" />
    </svg>
  )
}

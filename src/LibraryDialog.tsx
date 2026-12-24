import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'

type LibraryDialogProps = {
  title: string
  /** The accessible name of the button in the corner. */
  closeLabel: string
  onClose: () => void
  /** Gets the focus when the dialog opens. The dialog itself does by default. */
  initialFocus?: RefObject<HTMLElement | null>
  children: ReactNode
}

/** A dialog of My Library. Escape and a click outside close it, and the focus returns to where it was. */
export function LibraryDialog({ title, closeLabel, onClose, initialFocus, children }: LibraryDialogProps) {
  const titleId = useId()
  const dialog = useRef<HTMLElement>(null)
  // Read before anything in the dialog can take the focus.
  const [opener] = useState(() => document.activeElement)

  useEffect(() => {
    const target = initialFocus ?? dialog
    target.current?.focus()
    return () => {
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [initialFocus, opener])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section ref={dialog} className="settings-modal leave-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onMouseDown={(event) => event.stopPropagation()}>
        <div className="settings-modal-heading"><div><p className="eyebrow">MY LIBRARY</p><h2 id={titleId}>{title}</h2></div><button className="modal-close" onClick={onClose} aria-label={closeLabel}><X size={18} /></button></div>
        {children}
      </section>
    </div>
  )
}

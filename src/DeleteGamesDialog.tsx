import { useEffect, useRef, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import type { SavedGame } from './savedGames'

/** Asks before games are deleted. Give it a new mount each time, so that erasing progress is never preselected. */
export function DeleteGamesDialog({ games, onCancel, onDelete }: { games: SavedGame[]; onCancel: () => void; onDelete: (options: { eraseProgress: boolean }) => void }) {
  const [eraseProgress, setEraseProgress] = useState(false)
  const keepRef = useRef<HTMLButtonElement | null>(null)
  const several = games.length > 1
  const their = several ? 'Their' : 'Its'

  // Gives the focus back to where it was, such as the menu button of the game.
  useEffect(() => {
    const opener = document.activeElement
    keepRef.current?.focus()
    return () => {
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={onCancel}>
      <section className="settings-modal leave-modal" role="dialog" aria-modal="true" aria-labelledby="delete-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="settings-modal-heading"><div><p className="eyebrow">MY LIBRARY</p><h2 id="delete-title">{several ? `Delete ${games.length} games?` : 'Delete game?'}</h2></div><button className="modal-close" onClick={onCancel} aria-label="Cancel"><X size={18} /></button></div>
        <p>{several ? `${games.length} games` : games[0].name} will be deleted from your library. {eraseProgress
          ? `${their} saves, save states, and play time will be erased too.`
          : `${their} saves and play time are kept and come back if you load the same ROM again.`}</p>
        <label className="setting-row"><span><strong>Also delete saves and save states</strong><small>Erases all progress, including play time. This cannot be undone.</small></span><input type="checkbox" checked={eraseProgress} onChange={(event) => setEraseProgress(event.target.checked)} /></label>
        <div className="leave-actions">
          <button type="button" className="secondary-button" onClick={onCancel} ref={keepRef}>{several ? 'Keep them' : 'Keep it'}</button>
          <button type="button" className="primary-button danger-button" onClick={() => onDelete({ eraseProgress })}><Trash2 size={17} /> Delete</button>
        </div>
      </section>
    </div>
  )
}

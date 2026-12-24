import { useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { LibraryDialog } from './LibraryDialog'
import type { SavedGame } from './savedGames'

/** Asks before games are deleted. Give it a new mount each time, so that erasing progress is never preselected. */
export function DeleteGamesDialog({ games, onCancel, onDelete }: { games: SavedGame[]; onCancel: () => void; onDelete: (options: { eraseProgress: boolean }) => void }) {
  const [eraseProgress, setEraseProgress] = useState(false)
  const keepRef = useRef<HTMLButtonElement>(null)
  const several = games.length > 1
  const their = several ? 'Their' : 'Its'

  return (
    <LibraryDialog title={several ? `Delete ${games.length} games?` : 'Delete game?'} closeLabel="Cancel" onClose={onCancel} initialFocus={keepRef}>
      <p>{several ? `${games.length} games` : games[0].name} will be deleted from your library. {eraseProgress
        ? `${their} saves, save states, and play time will be erased too.`
        : `${their} saves and play time are kept and come back if you load the same ROM again.`}</p>
      <label className="setting-row"><span><strong>Also delete saves and save states</strong><small>Erases all progress, including play time. This cannot be undone.</small></span><input type="checkbox" checked={eraseProgress} onChange={(event) => setEraseProgress(event.target.checked)} /></label>
      <div className="leave-actions">
        <button type="button" className="secondary-button" onClick={onCancel} ref={keepRef}>{several ? 'Keep them' : 'Keep it'}</button>
        <button type="button" className="primary-button danger-button" onClick={() => onDelete({ eraseProgress })}><Trash2 size={17} /> Delete</button>
      </div>
    </LibraryDialog>
  )
}

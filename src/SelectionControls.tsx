import { Tag, Trash2, X } from 'lucide-react'
import type { SeveralProgress } from './useLibrary'

/** What can be done with the games selected in My Library. While they are changed, it shows the progress instead. */
export function SelectionBar({ count, changing, onSelectAll, onSelectNone, onAddTag, onDelete }: { count: number; changing: SeveralProgress | null; onSelectAll: () => void; onSelectNone: () => void; onAddTag: () => void; onDelete: () => void }) {
  const busy = changing !== null && !changing.done
  return (
    <div className="selection-bar" role="group" aria-label="Selected games">
      <strong role="status">{busy ? `${changing.action === 'delete' ? 'Deleting' : 'Tagging'} ${Math.min(changing.results.length + 1, changing.total)} of ${changing.total}` : `${count} selected`}</strong>
      <button type="button" className="tag-option" disabled={busy} onClick={onSelectAll}>Select all</button>
      <button type="button" className="tag-option" disabled={busy} onClick={onSelectNone}>Select none</button>
      <div>
        <button type="button" className="secondary-button" disabled={busy || count === 0} onClick={onAddTag}><Tag size={16} /> Add tag</button>
        <button type="button" className="secondary-button" disabled={busy || count === 0} onClick={onDelete}><Trash2 size={16} /> Delete</button>
      </div>
    </div>
  )
}

/** Names the games that could not be changed, with the reasons. */
export function SelectionReport({ changing, onDismiss }: { changing: SeveralProgress | null; onDismiss: () => void }) {
  const problems = changing?.done ? changing.results.filter((result) => result.problem) : []
  // Always present, so that screen readers announce the report when it appears.
  return (
    <div role="alert">
      {changing && problems.length > 0 && <div className="add-report">
        <div>
          <strong>{problems.length === 1 ? '1 game' : `${problems.length} games`} could not be {changing.action === 'delete' ? 'deleted' : 'tagged'}</strong>
          <ul>{problems.map(({ id, name, problem }) => <li key={id}><b>{name}</b>: {problem}</li>)}</ul>
        </div>
        <button className="modal-close" onClick={onDismiss} aria-label="Dismiss"><X size={18} /></button>
      </div>}
    </div>
  )
}

import { Tag, Trash2 } from 'lucide-react'
import { describePosition, isBusy, problemsOf } from './bulkProgress'
import { BulkReport } from './BulkReport'
import type { BulkChangeProgress } from './useLibrary'

const ACTION_LABELS: Record<BulkChangeProgress['action'], { doing: string; done: string }> = {
  delete: { doing: 'Deleting', done: 'deleted' },
  tag: { doing: 'Tagging', done: 'tagged' },
}

/** What can be done with the games selected in My Library. While they are changed, it shows the progress instead. */
export function SelectionBar({ count, bulkChange, onSelectAll, onSelectNone, onAddTag, onDelete }: { count: number; bulkChange: BulkChangeProgress | null; onSelectAll: () => void; onSelectNone: () => void; onAddTag: () => void; onDelete: () => void }) {
  const busy = isBusy(bulkChange)
  return (
    <div className="selection-bar" role="group" aria-label="Selected games">
      <strong role="status">{bulkChange && busy ? `${ACTION_LABELS[bulkChange.action].doing} ${describePosition(bulkChange)}` : `${count} selected`}</strong>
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
export function SelectionReport({ bulkChange, onDismiss }: { bulkChange: BulkChangeProgress | null; onDismiss: () => void }) {
  const problems = problemsOf(bulkChange)
  const title = bulkChange?.done && problems.length > 0
    ? `${problems.length === 1 ? '1 game' : `${problems.length} games`} could not be ${ACTION_LABELS[bulkChange.action].done}`
    : null
  return <BulkReport role="alert" title={title} problems={problems} onDismiss={onDismiss} />
}

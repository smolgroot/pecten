import { X } from 'lucide-react'
import type { BulkResult } from './bulkProgress'

/** Tells how work on several items went, and names those that failed with the reasons. Shows nothing without a `title`. */
export function BulkReport({ role, title, problems, onDismiss }: { role: 'status' | 'alert'; title: string | null; problems: BulkResult[]; onDismiss: () => void }) {
  // Always present, so that screen readers announce the report when it appears.
  return (
    <div role={role}>
      {title !== null && <div className="add-report">
        <div>
          <strong>{title}</strong>
          {problems.length > 0 && <ul>{problems.map(({ name, problem }, index) => <li key={index}><b>{name}</b>: {problem}</li>)}</ul>}
        </div>
        <button className="modal-close" onClick={onDismiss} aria-label="Dismiss"><X size={18} /></button>
      </div>}
    </div>
  )
}

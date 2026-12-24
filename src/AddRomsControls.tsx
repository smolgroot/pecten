import { useRef } from 'react'
import { FilePlus, X } from 'lucide-react'
import type { AddRomsProgress } from './addRoms'

/** Picks ROM files to add to the library. Shows the progress while they are added. */
export function AddRomsButton({ adding, className, onChoose }: { adding: AddRomsProgress | null; className: string; onChoose: (files: File[]) => void }) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const busy = adding !== null && !adding.done
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={() => inputRef.current?.click()}><FilePlus size={17} /> {busy ? `Adding ${Math.min(adding.results.length + 1, adding.total)} of ${adding.total}` : 'Add ROMs'}</button>
      <input ref={inputRef} className="file-input" type="file" multiple accept=".gba,.bin,application/octet-stream" aria-label="ROM files to add" onChange={(event) => {
        // Copied first: clearing the input, so that the same files can be chosen again, empties its list.
        const files = [...event.currentTarget.files ?? []]
        event.currentTarget.value = ''
        if (files.length > 0) onChoose(files)
      }} />
    </>
  )
}

/** Tells how many ROMs were added, and why the other files were not. */
export function AddRomsReport({ adding, onDismiss }: { adding: AddRomsProgress | null; onDismiss: () => void }) {
  const problems = adding?.results.filter((result) => result.problem) ?? []
  const added = (adding?.results.length ?? 0) - problems.length
  // Always present, so that screen readers announce the report when it appears.
  return (
    <div role="status">
      {adding?.done && <div className="add-report">
        <div>
          <strong>{added === 0 ? 'No games added' : added === 1 ? '1 game added' : `${added} games added`}</strong>
          {problems.length > 0 && <ul>{problems.map(({ fileName, problem }, index) => <li key={index}><b>{fileName}</b>: {problem}</li>)}</ul>}
        </div>
        <button className="modal-close" onClick={onDismiss} aria-label="Dismiss"><X size={18} /></button>
      </div>}
    </div>
  )
}

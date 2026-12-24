import { useRef } from 'react'
import { FilePlus } from 'lucide-react'
import { describePosition, isBusy, problemsOf, type BulkProgress } from './bulkProgress'
import { BulkReport } from './BulkReport'

/** Picks ROM files to add to the library. Shows the progress while they are added. */
export function AddRomsButton({ adding, className, onChoose }: { adding: BulkProgress | null; className: string; onChoose: (files: File[]) => void }) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const busy = isBusy(adding)
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={() => inputRef.current?.click()}><FilePlus size={17} /> {adding && busy ? `Adding ${describePosition(adding)}` : 'Add ROMs'}</button>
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
export function AddRomsReport({ adding, onDismiss }: { adding: BulkProgress | null; onDismiss: () => void }) {
  const problems = problemsOf(adding)
  const added = (adding?.results.length ?? 0) - problems.length
  const title = added === 0 ? 'No games added' : added === 1 ? '1 game added' : `${added} games added`
  return <BulkReport role="status" title={adding?.done ? title : null} problems={problems} onDismiss={onDismiss} />
}

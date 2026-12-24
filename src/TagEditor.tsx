import { useEffect, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { describeError } from './describeError'
import type { SavedGame } from './savedGames'
import { findTag, tagsOnOffer } from './tags'
import type { Library } from './useLibrary'

/**
 * The tags to choose from, with `selected` ones pressed, and a field for a new one. A typed tag that is
 * already on offer is added in the spelling on offer. A change that rejects is shown here.
 */
export function TagEditor({ offered, selected, onAdd, onRemove }: { offered: string[]; selected: string[]; onAdd: (tag: string) => Promise<void>; onRemove: (tag: string) => Promise<void> }) {
  const [typed, setTyped] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const choices = useRef<HTMLDivElement>(null)

  // A custom tag that no game uses any more disappears together with its button, which had the focus.
  useEffect(() => {
    if (document.activeElement === document.body) choices.current?.focus()
  }, [offered.length])

  const change = async (update: Promise<void>) => {
    try {
      await update
      setProblem(null)
      return true
    } catch (error) {
      setProblem(`Could not update the tags: ${describeError(error).message}`)
      return false
    }
  }
  const addTyped = async () => {
    const tag = typed.trim()
    if (tag && await change(onAdd(findTag(offered, tag) ?? tag))) setTyped('')
  }

  return (
    <div className="tag-editor">
      <div ref={choices} className="tag-options" role="group" aria-label="Tags" tabIndex={-1}>
        {offered.map((tag) => {
          const active = findTag(selected, tag) !== undefined
          return <button key={tag} type="button" className={active ? 'tag-option active' : 'tag-option'} aria-pressed={active} onClick={() => void change(active ? onRemove(tag) : onAdd(tag))}>{tag}</button>
        })}
      </div>
      <form className="tag-form" onSubmit={(event) => { event.preventDefault(); void addTyped() }}>
        <input value={typed} onChange={(event) => setTyped(event.target.value)} maxLength={30} placeholder="Your own tag" aria-label="New tag" autoComplete="off" />
        <button type="submit" className="secondary-button" disabled={!typed.trim()}><Plus size={16} /> Add</button>
      </form>
      {problem && <p className="save-import-error" role="alert">{problem}</p>}
    </div>
  )
}

/** Changes the tags of one game. Every change is stored at once. */
export function EditTagsDialog({ game, library, onClose }: { game: SavedGame; library: Library; onClose: () => void }) {
  const dialog = useRef<HTMLElement>(null)
  const [opener] = useState(() => document.activeElement)
  useEffect(() => {
    dialog.current?.focus()
    return () => { if (opener instanceof HTMLElement) opener.focus() }
  }, [opener])

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section ref={dialog} className="settings-modal leave-modal" role="dialog" aria-modal="true" aria-labelledby="tags-title" tabIndex={-1} onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
        <div className="settings-modal-heading"><div><p className="eyebrow">MY LIBRARY</p><h2 id="tags-title">Edit tags</h2></div><button className="modal-close" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <p>Choose tags for {game.name}, or add your own.</p>
        <TagEditor offered={tagsOnOffer(library.games)} selected={game.tags ?? []} onAdd={(tag) => library.addTag(game.id, tag)} onRemove={(tag) => library.removeTag(game.id, tag)} />
        <div className="leave-actions"><button type="button" className="primary-button" onClick={onClose}>Done</button></div>
      </section>
    </div>
  )
}

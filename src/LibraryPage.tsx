import { useCallback, useEffect, useRef, useState } from 'react'
import { HardDrive, LayoutGrid, List, ListChecks, Search, Star } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AddRomsButton, AddRomsReport } from './AddRomsControls'
import { isBusy } from './bulkProgress'
import { DeleteGamesDialog } from './DeleteGamesDialog'
import { describeError } from './describeError'
import { GameCard } from './GameCard'
import { arrangeLibrary, type LibraryFilter, type LibrarySort } from './libraryView'
import { getAllPlayTimes } from './playStats'
import type { SavedGame } from './savedGames'
import { SelectionBar, SelectionReport } from './SelectionControls'
import { AddTagDialog, EditTagsDialog } from './TagEditor'
import { findTag, tagsInUse, tagsOnOffer } from './tags'
import type { GameResult, Library } from './useLibrary'

const LIBRARY_SORT_OPTIONS: { sort: LibrarySort; label: string }[] = [
  { sort: 'recent', label: 'Recently played' },
  { sort: 'name', label: 'Name' },
  { sort: 'playTime', label: 'Most played' },
]

type LibraryLayout = 'grid' | 'list'

const LAYOUT_STORAGE_KEY = 'pecten.libraryLayout'

function readLayout(): LibraryLayout {
  try {
    return localStorage.getItem(LAYOUT_STORAGE_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

/** `onError` reports a change that the browser refused. */
export function LibraryPage({ library, onPlay, onError }: { library: Library; onPlay: (game: SavedGame) => void; onError: (message: string) => void }) {
  const { games } = library
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<LibraryFilter>('all')
  const [tagFilter, setTagFilter] = useState<string[]>([])
  const [sort, setSort] = useState<LibrarySort>('recent')
  const [layout, setLayout] = useState(readLayout)
  const [pendingRemoval, setPendingRemoval] = useState<SavedGame | null>(null)
  const [editedId, setEditedId] = useState<string | null>(null)
  /** The ids of the selected games, or null outside Select mode. */
  const [selection, setSelection] = useState<string[] | null>(null)
  const [selectionDialog, setSelectionDialog] = useState<'delete' | 'tag' | null>(null)
  const selecting = selection !== null
  const busy = isBusy(library.bulkChange)
  // The selection must not change while its games do, and hiding a game would change it.
  const locked = selecting && busy
  const editedGame = editedId === null ? undefined : library.find(editedId)
  // Read on every render: merging duplicates moves play time while the page is open.
  const playTimes = getAllPlayTimes()
  const favoriteCount = games.filter((game) => game.favorite).length
  const usedTags = tagsInUse(games)
  // A tag that no game has any more cannot be switched off, so it stops filtering.
  if (tagFilter.some((tag) => findTag(usedTags, tag) === undefined)) setTagFilter(tagFilter.filter((tag) => findTag(usedTags, tag) !== undefined))
  const visible = arrangeLibrary(games, { query, filter, tags: tagFilter, sort }, playTimes)
  // Looked up, because merging duplicates may have given a game another id since it was selected.
  const selectedIds = new Set(selection?.map((id) => library.find(id)?.id))
  const selected = visible.filter((game) => selectedIds.has(game.id))
  // Hidden games leave the selection for good, so that showing them again does not bring them back.
  if (selecting && !busy && selected.length < selection.length) {
    setSelection(selected.map((game) => game.id))
    setSelectionDialog(null)
  }
  // The button that started a change is disabled meanwhile, so it loses the focus.
  const selectButton = useRef<HTMLButtonElement>(null)
  const wasLocked = useRef(false)
  useEffect(() => {
    if (wasLocked.current && !locked && document.activeElement === document.body) selectButton.current?.focus()
    wasLocked.current = locked
  }, [locked])
  const cancelSelectionDialog = useCallback(() => setSelectionDialog(null), [])
  const toggleSelected = ({ id }: SavedGame) => setSelection(selected.filter((game) => game.id !== id).map((game) => game.id).concat(selectedIds.has(id) ? [] : id))
  const toggleTagFilter = (tag: string) => setTagFilter((tags) => tags.includes(tag) ? tags.filter((other) => other !== tag) : [...tags, tag])
  const chooseLayout = (next: LibraryLayout) => {
    setLayout(next)
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next)
    } catch (error) {
      console.warn('Could not store the library layout', error)
    }
  }
  const toggleFavorite = (game: SavedGame) => {
    library.setFavorite(game, !game.favorite).catch((error: unknown) => onError(`Could not update favorites: ${describeError(error).message}`))
  }
  const cancelRemoval = useCallback(() => setPendingRemoval(null), [])
  const remove = (game: SavedGame, options: { eraseProgress: boolean }) => {
    library.remove(game, options).catch((error: unknown) => onError(`Could not delete the game: ${describeError(error).message}`))
  }
  /** Keeps the games selected that could not be changed. Without any, the player is done selecting. */
  const changeSelected = (change: Promise<GameResult[]>) => {
    setSelectionDialog(null)
    change.then((results) => {
      const failed = results.filter((result) => result.problem).map((result) => result.id)
      setSelection(failed.length > 0 ? failed : null)
    }, (error: unknown) => onError(`Could not show the games that were changed: ${describeError(error).message}`))
  }
  const addFiles = (files: File[]) => {
    library.addFiles(files).catch((error: unknown) => onError(`Could not show the games that were added: ${describeError(error).message}`))
  }
  const noFavorites = filter === 'favorites' && !query.trim() && tagFilter.length === 0
  const filtering = query.trim() !== '' || filter !== 'all' || tagFilter.length > 0

  return (
    <section className="saved-page">
      <div className="saved-heading"><div><p className="eyebrow">YOUR ROMS</p><h1>My Library</h1><p>Your games and their snapshots stay on this device.</p></div>{games.length > 0 && <AddRomsButton className="secondary-button" adding={library.adding} onChoose={addFiles} />}<span className="library-count">{String(games.length).padStart(2, '0')}<small>GAMES</small></span></div>
      <AddRomsReport adding={library.adding} onDismiss={library.dismissAdding} />
      {games.length > 0 && <div className="library-toolbar">
        <div className="library-tabs" role="group" aria-label="Show">
          <button type="button" className={filter === 'all' ? 'speed-option active' : 'speed-option'} aria-pressed={filter === 'all'} disabled={locked} onClick={() => setFilter('all')}>All <small>{games.length}</small></button>
          <button type="button" className={filter === 'favorites' ? 'speed-option active' : 'speed-option'} aria-pressed={filter === 'favorites'} disabled={locked} onClick={() => setFilter('favorites')}><Star size={13} /> Favorites <small>{favoriteCount}</small></button>
        </div>
        <label className="library-search"><Search size={15} aria-hidden="true" /><input type="search" value={query} disabled={locked} onChange={(event) => setQuery(event.target.value)} placeholder="Search games" aria-label="Search games" /></label>
        <label className="library-sort"><span>SORT</span><select value={sort} onChange={(event) => setSort(event.target.value as LibrarySort)}>{LIBRARY_SORT_OPTIONS.map(({ sort: value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
        <button type="button" className={selecting ? 'speed-option library-select active' : 'speed-option library-select'} ref={selectButton} aria-pressed={selecting} disabled={busy} onClick={() => setSelection(selecting ? null : [])}><ListChecks size={16} /> Select</button>
        <div className="library-layout" role="group" aria-label="Layout">
          <button type="button" className={layout === 'grid' ? 'speed-option active' : 'speed-option'} aria-pressed={layout === 'grid'} onClick={() => chooseLayout('grid')} aria-label="Grid" title="Grid"><LayoutGrid size={16} /></button>
          <button type="button" className={layout === 'list' ? 'speed-option active' : 'speed-option'} aria-pressed={layout === 'list'} onClick={() => chooseLayout('list')} aria-label="List" title="List"><List size={16} /></button>
        </div>
        {usedTags.length > 0 && <div className="library-tags" role="group" aria-label="Filter by tag">{usedTags.map((tag) => (
          <button key={tag} type="button" className={tagFilter.includes(tag) ? 'tag-option active' : 'tag-option'} aria-pressed={tagFilter.includes(tag)} disabled={locked} onClick={() => toggleTagFilter(tag)}>{tag}</button>
        ))}</div>}
      </div>}
      <SelectionReport bulkChange={library.bulkChange} onDismiss={library.dismissBulkChange} />
      {games.length > 0 && selecting && <SelectionBar count={selected.length} bulkChange={library.bulkChange} onSelectAll={() => setSelection(visible.map((game) => game.id))} onSelectNone={() => setSelection([])} onAddTag={() => setSelectionDialog('tag')} onDelete={() => setSelectionDialog('delete')} />}
      {games.length === 0 ? (
        <div className="empty-saved"><div className="empty-emulator-icon"><HardDrive size={27} /></div><h2>No games yet</h2>
          <p>Add your ROMs and they will appear here with their covers and play time. Adding does not start them.</p>
          <div className="empty-actions"><AddRomsButton className="primary-button" adding={library.adding} onChoose={addFiles} /><Link className="secondary-button" to="/">Go to home</Link></div>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-saved"><div className="empty-emulator-icon">{noFavorites ? <Star size={27} /> : <Search size={27} />}</div>
          <h2>{noFavorites ? 'No favorites yet' : 'No games match'}</h2>
          <p>{noFavorites ? 'Tap the star on a game to pin it to the top of your library.' : 'Try another search, or show all games.'}</p>
          {filtering && <button className="secondary-button" onClick={() => { setQuery(''); setFilter('all'); setTagFilter([]) }}>Show all games</button>}
        </div>
      ) : (
        <div className={layout === 'grid' ? 'game-grid' : 'game-list'}>{visible.map((game) => (
          <GameCard key={game.id} game={game} showLastPlayed={layout === 'list'} playTime={playTimes[game.name] ?? 0} selection={selecting ? { selected: selectedIds.has(game.id), disabled: busy, onToggle: () => toggleSelected(game) } : undefined} onPlay={() => onPlay(game)} onToggleFavorite={() => toggleFavorite(game)} onEditTags={() => setEditedId(game.id)} onDelete={() => setPendingRemoval(game)} />
        ))}</div>
      )}
      {editedGame && <EditTagsDialog game={editedGame} library={library} onClose={() => setEditedId(null)} />}
      {selectionDialog === 'tag' && selected.length > 0 && <AddTagDialog count={selected.length} offered={tagsOnOffer(games)} onAdd={(tag) => changeSelected(library.addTagToSeveral(selected, tag))} onClose={cancelSelectionDialog} />}
      {selectionDialog === 'delete' && selected.length > 0 && <DeleteGamesDialog games={selected} onCancel={cancelSelectionDialog} onDelete={(options) => changeSelected(library.removeSeveral(selected, options))} />}
      {pendingRemoval && <DeleteGamesDialog games={[pendingRemoval]} onCancel={cancelRemoval} onDelete={(options) => { setPendingRemoval(null); remove(pendingRemoval, options) }} />}
    </section>
  )
}

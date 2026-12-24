import { useState } from 'react'
import { HardDrive, LayoutGrid, List, Search, Star, Trash2, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AddRomsButton, AddRomsReport } from './AddRomsControls'
import { describeError } from './describeError'
import { GameCard } from './GameCard'
import { arrangeLibrary, type LibraryFilter, type LibrarySort } from './libraryView'
import { getAllPlayTimes } from './playStats'
import type { SavedGame } from './savedGames'
import type { Library } from './useLibrary'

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
  const [sort, setSort] = useState<LibrarySort>('recent')
  const [layout, setLayout] = useState(readLayout)
  const [pendingRemoval, setPendingRemoval] = useState<SavedGame | null>(null)
  // Read on every render: merging duplicates moves play time while the page is open.
  const playTimes = getAllPlayTimes()
  const favoriteCount = games.filter((game) => game.favorite).length
  const visible = arrangeLibrary(games, { query, filter, sort }, playTimes)
  const chooseLayout = (next: LibraryLayout) => {
    setLayout(next)
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next)
    } catch (error) {
      console.warn('Could not store the library layout', error)
    }
  }
  const toggleFavorite = (game: SavedGame) => {
    library.setFavorite(game.id, !game.favorite).catch((error: unknown) => onError(`Could not update favorites: ${describeError(error).message}`))
  }
  const remove = (id: string) => {
    library.remove(id).catch((error: unknown) => onError(`Could not delete the game: ${describeError(error).message}`))
  }
  const addFiles = (files: File[]) => {
    library.addFiles(files).catch((error: unknown) => onError(`Could not show the games that were added: ${describeError(error).message}`))
  }
  const filtering = query.trim() !== '' || filter !== 'all'

  return (
    <section className="saved-page">
      <div className="saved-heading"><div><p className="eyebrow">YOUR ROMS</p><h1>My Library</h1><p>Your games and their snapshots stay on this device.</p></div>{games.length > 0 && <AddRomsButton className="secondary-button" adding={library.adding} onChoose={addFiles} />}<span className="library-count">{String(games.length).padStart(2, '0')}<small>GAMES</small></span></div>
      <AddRomsReport adding={library.adding} onDismiss={library.dismissAdding} />
      {games.length > 0 && <div className="library-toolbar">
        <div className="library-tabs" role="group" aria-label="Show">
          <button type="button" className={filter === 'all' ? 'speed-option active' : 'speed-option'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All <small>{games.length}</small></button>
          <button type="button" className={filter === 'favorites' ? 'speed-option active' : 'speed-option'} aria-pressed={filter === 'favorites'} onClick={() => setFilter('favorites')}><Star size={13} /> Favorites <small>{favoriteCount}</small></button>
        </div>
        <label className="library-search"><Search size={15} aria-hidden="true" /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search games" aria-label="Search games" /></label>
        <label className="library-sort"><span>SORT</span><select value={sort} onChange={(event) => setSort(event.target.value as LibrarySort)}>{LIBRARY_SORT_OPTIONS.map(({ sort: value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
        <div className="library-layout" role="group" aria-label="Layout">
          <button type="button" className={layout === 'grid' ? 'speed-option active' : 'speed-option'} aria-pressed={layout === 'grid'} onClick={() => chooseLayout('grid')} aria-label="Grid" title="Grid"><LayoutGrid size={16} /></button>
          <button type="button" className={layout === 'list' ? 'speed-option active' : 'speed-option'} aria-pressed={layout === 'list'} onClick={() => chooseLayout('list')} aria-label="List" title="List"><List size={16} /></button>
        </div>
      </div>}
      {games.length === 0 ? (
        <div className="empty-saved"><div className="empty-emulator-icon"><HardDrive size={27} /></div><h2>No games yet</h2>
          <p>Add your ROMs and they will appear here with their covers and play time. Adding does not start them.</p>
          <div className="empty-actions"><AddRomsButton className="primary-button" adding={library.adding} onChoose={addFiles} /><Link className="secondary-button" to="/">Go to home</Link></div>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-saved"><div className="empty-emulator-icon">{filter === 'favorites' && !query.trim() ? <Star size={27} /> : <Search size={27} />}</div>
          <h2>{filter === 'favorites' && !query.trim() ? 'No favorites yet' : 'No games match'}</h2>
          <p>{filter === 'favorites' && !query.trim() ? 'Tap the star on a game to pin it to the top of your library.' : 'Try another search, or show all games.'}</p>
          {filtering && <button className="secondary-button" onClick={() => { setQuery(''); setFilter('all') }}>Show all games</button>}
        </div>
      ) : (
        <div className={layout === 'grid' ? 'game-grid' : 'game-list'}>{visible.map((game) => (
          <GameCard key={game.id} game={game} showLastPlayed={layout === 'list'} playTime={playTimes[game.name] ?? 0} onPlay={() => onPlay(game)} onToggleFavorite={() => toggleFavorite(game)} onDelete={() => setPendingRemoval(game)} />
        ))}</div>
      )}
      {pendingRemoval && <div className="settings-backdrop" role="presentation" onMouseDown={() => setPendingRemoval(null)}>
        <section className="settings-modal leave-modal" role="dialog" aria-modal="true" aria-labelledby="delete-title" onMouseDown={(event) => event.stopPropagation()}>
          <div className="settings-modal-heading"><div><p className="eyebrow">MY LIBRARY</p><h2 id="delete-title">Delete game?</h2></div><button className="modal-close" onClick={() => setPendingRemoval(null)} aria-label="Cancel"><X size={18} /></button></div>
          <p>{pendingRemoval.name} will be deleted from your library. Its saves and play time are kept and come back if you load the same ROM again.</p>
          <div className="leave-actions">
            <button type="button" className="secondary-button" onClick={() => setPendingRemoval(null)} autoFocus>Keep it</button>
            <button type="button" className="primary-button danger-button" onClick={() => { const { id } = pendingRemoval; setPendingRemoval(null); remove(id) }}><Trash2 size={17} /> Delete</button>
          </div>
        </section>
      </div>}
    </section>
  )
}

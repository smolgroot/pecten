import { useState } from 'react'
import { ArrowDownToLine, Gamepad2, HardDrive, Search, Star, Trash2, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { describeError } from './describeError'
import { formatSavedDate } from './formatSavedDate'
import { arrangeLibrary, type LibraryFilter, type LibrarySort } from './libraryView'
import { formatPlayTime, getAllPlayTimes } from './playStats'
import type { SavedGame } from './savedGames'
import type { Library } from './useLibrary'

const LIBRARY_SORT_OPTIONS: { sort: LibrarySort; label: string }[] = [
  { sort: 'recent', label: 'Recently played' },
  { sort: 'name', label: 'Name' },
  { sort: 'playTime', label: 'Most played' },
]

/** `onError` reports a change that the browser refused. */
export function LibraryPage({ library, onPlay, onError }: { library: Library; onPlay: (game: SavedGame) => void; onError: (message: string) => void }) {
  const { games } = library
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<LibraryFilter>('all')
  const [sort, setSort] = useState<LibrarySort>('recent')
  const [pendingRemoval, setPendingRemoval] = useState<SavedGame | null>(null)
  // Read on every render: merging duplicates moves play time while the page is open.
  const playTimes = getAllPlayTimes()
  const favoriteCount = games.filter((game) => game.favorite).length
  const visible = arrangeLibrary(games, { query, filter, sort }, playTimes)
  const toggleFavorite = (game: SavedGame) => {
    library.setFavorite(game.id, !game.favorite).catch((error: unknown) => onError(`Could not update favorites: ${describeError(error).message}`))
  }
  const remove = (id: string) => {
    library.remove(id).catch((error: unknown) => onError(`Could not remove the game: ${describeError(error).message}`))
  }
  const filtering = query.trim() !== '' || filter !== 'all'

  return (
    <section className="saved-page">
      <div className="saved-heading"><div><p className="eyebrow">LOCAL LIBRARY</p><h1>Saved games</h1><p>Your ROMs and play snapshots stay on this device.</p></div><span className="library-count">{String(games.length).padStart(2, '0')}<small>GAMES</small></span></div>
      {games.length > 0 && <div className="library-toolbar">
        <div className="library-tabs" role="group" aria-label="Show">
          <button type="button" className={filter === 'all' ? 'speed-option active' : 'speed-option'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All <small>{games.length}</small></button>
          <button type="button" className={filter === 'favorites' ? 'speed-option active' : 'speed-option'} aria-pressed={filter === 'favorites'} onClick={() => setFilter('favorites')}><Star size={13} /> Favorites <small>{favoriteCount}</small></button>
        </div>
        <label className="library-search"><Search size={15} aria-hidden="true" /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search games" aria-label="Search games" /></label>
        <label className="library-sort"><span>SORT</span><select value={sort} onChange={(event) => setSort(event.target.value as LibrarySort)}>{LIBRARY_SORT_OPTIONS.map(({ sort: value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
      </div>}
      {games.length === 0 ? (
        <div className="empty-saved"><div className="empty-emulator-icon"><HardDrive size={27} /></div><h2>No saved games yet</h2>
          <p>Load a ROM and it will appear here with a screenshot and play date.</p><Link className="primary-button" to="/"><ArrowDownToLine size={18} /> Go to home</Link>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-saved"><div className="empty-emulator-icon">{filter === 'favorites' && !query.trim() ? <Star size={27} /> : <Search size={27} />}</div>
          <h2>{filter === 'favorites' && !query.trim() ? 'No favorites yet' : 'No games match'}</h2>
          <p>{filter === 'favorites' && !query.trim() ? 'Tap the star on a game to pin it to the top of your library.' : 'Try another search, or show all games.'}</p>
          {filtering && <button className="secondary-button" onClick={() => { setQuery(''); setFilter('all') }}>Show all games</button>}
        </div>
      ) : (
        <div className="saved-list">{visible.map((game) => (
          <article className="saved-row" key={game.id}>
            <button className="saved-art" onClick={() => onPlay(game)} aria-label={`Play ${game.name}`}>
            <img src={game.screenshot || `${import.meta.env.BASE_URL}logo.png`} alt={game.screenshot ? `${game.name} screenshot` : `Preview unavailable for ${game.name}`} /><span><Gamepad2 size={15} /> PLAY</span>
            </button>
            <div className="saved-info"><h2>{game.name}</h2><p>Last played {formatSavedDate(game.playedAt)}</p></div>
            <div className="saved-date"><span>TIME PLAYED</span><time>{formatPlayTime(playTimes[game.name] ?? 0)}</time></div>
            <button className={game.favorite ? 'favorite-button active' : 'favorite-button'} onClick={() => toggleFavorite(game)} aria-pressed={Boolean(game.favorite)} aria-label={`${game.favorite ? 'Remove from favorites:' : 'Add to favorites:'} ${game.name}`} title={game.favorite ? 'Remove from favorites' : 'Add to favorites'}><Star size={18} fill={game.favorite ? 'currentColor' : 'none'} /></button>
            <button className="delete-button" onClick={() => setPendingRemoval(game)} aria-label={`Remove ${game.name}`} title="Remove game"><Trash2 size={18} /></button>
          </article>
        ))}</div>
      )}
      {pendingRemoval && <div className="settings-backdrop" role="presentation" onMouseDown={() => setPendingRemoval(null)}>
        <section className="settings-modal leave-modal" role="dialog" aria-modal="true" aria-labelledby="remove-title" onMouseDown={(event) => event.stopPropagation()}>
          <div className="settings-modal-heading"><div><p className="eyebrow">LIBRARY</p><h2 id="remove-title">Remove game?</h2></div><button className="modal-close" onClick={() => setPendingRemoval(null)} aria-label="Cancel"><X size={18} /></button></div>
          <p>{pendingRemoval.name} will be removed from your library. Its saves and play time are kept and come back if you load the same ROM again.</p>
          <div className="leave-actions">
            <button type="button" className="secondary-button" onClick={() => setPendingRemoval(null)} autoFocus>Keep it</button>
            <button type="button" className="primary-button danger-button" onClick={() => { const { id } = pendingRemoval; setPendingRemoval(null); remove(id) }}><Trash2 size={17} /> Remove</button>
          </div>
        </section>
      </div>}
    </section>
  )
}

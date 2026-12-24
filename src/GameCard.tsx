import { useRef, useState } from 'react'
import { Check, Clock, Ellipsis, Gamepad2, Star, Tag, Trash2 } from 'lucide-react'
import ListItemIcon from '@mui/material/ListItemIcon'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import { displayGameTitle } from './featuredGames'
import { formatSavedDate } from './formatSavedDate'
import { GameBoxArt } from './GameBoxArt'
import { formatPlayTime } from './playStats'
import type { SavedGame } from './savedGames'

/**
 * One game of My Library. The layout of the list around it decides whether it looks like a tile or a row.
 * With `selection`, a click anywhere on it selects the game or not, and nothing else can be done with it.
 */
export function GameCard({ game, playTime, showLastPlayed, selection, onPlay, onToggleFavorite, onEditTags, onDelete }: { game: SavedGame; playTime: number; showLastPlayed: boolean; selection?: { selected: boolean; disabled: boolean; onToggle: () => void }; onPlay: () => void; onToggleFavorite: () => void; onEditTags: () => void; onDelete: () => void }) {
  return (
    <article className={!selection ? 'game-card' : selection.selected ? 'game-card selecting selected' : 'game-card selecting'}>
      <button className="game-cover" onClick={selection ? selection.onToggle : onPlay} aria-pressed={selection?.selected} disabled={selection?.disabled} aria-label={`${selection ? 'Select' : 'Play'} ${game.name}`}>
        <GameBoxArt key={game.name} name={game.name} fallback={game.screenshot} alt="" placeholder={<strong>{displayGameTitle(game.name)}</strong>} />
        {!selection && <span><Gamepad2 size={15} /> PLAY</span>}
      </button>
      {selection ? <i className="game-check" aria-hidden="true">{selection.selected && <Check size={18} />}</i> : <button className={game.favorite ? 'game-action favorite-button active' : 'game-action favorite-button'} onClick={onToggleFavorite} aria-pressed={Boolean(game.favorite)} aria-label={`${game.favorite ? 'Remove from favorites:' : 'Add to favorites:'} ${game.name}`} title={game.favorite ? 'Remove from favorites' : 'Add to favorites'}><Star size={18} fill={game.favorite ? 'currentColor' : 'none'} /></button>}
      <h2 title={game.name}>{game.name}</h2>
      {!selection && <GameMenu name={game.name} onEditTags={onEditTags} onDelete={onDelete} />}
      {showLastPlayed && game.playedAt !== undefined && <p className="game-last-played">Last played {formatSavedDate(game.playedAt)}</p>}
      <p className="game-play-time"><Clock size={12} role="img" aria-label="Time played" aria-hidden={false} /> {formatPlayTime(playTime, game.playedAt !== undefined)}</p>
      {game.tags && game.tags.length > 0 && <ul className="game-tags" aria-label="Tags">{game.tags.map((tag) => <li key={tag}>{tag}</li>)}</ul>}
    </article>
  )
}

function GameMenu({ name, onEditTags, onDelete }: { name: string; onEditTags: () => void; onDelete: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  // Run once the menu has closed: it gives the focus back to its button, which a dialog then takes.
  const chosen = useRef<(() => void) | null>(null)
  const choose = (action: () => void) => {
    chosen.current = action
    setAnchor(null)
  }
  const runChosen = () => {
    chosen.current?.()
    chosen.current = null
  }
  return (
    <>
      <button className="game-action" onClick={(event) => setAnchor(event.currentTarget)} aria-haspopup="menu" aria-expanded={Boolean(anchor)} aria-label={`Options for ${name}`} title="Options"><Ellipsis size={18} /></button>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} transitionDuration={0} disableScrollLock slotProps={{ paper: { sx: { border: '1px solid', borderColor: 'divider', backgroundImage: 'none' } }, list: { 'aria-label': `Options for ${name}` }, transition: { onExited: runChosen } }}>
        <MenuItem dense onClick={() => choose(onEditTags)}><ListItemIcon><Tag size={16} /></ListItemIcon>Edit tags</MenuItem>
        <MenuItem dense onClick={() => choose(onDelete)}><ListItemIcon><Trash2 size={16} /></ListItemIcon>Delete</MenuItem>
      </Menu>
    </>
  )
}
